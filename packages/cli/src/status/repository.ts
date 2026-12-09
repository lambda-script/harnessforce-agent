import { parseDeviceChoices } from "../allow/choices.js";
import type { AllowDeps } from "../allow/engine.js";
import { identifyRepository, loggedInWorkspaceIds } from "../allow/state.js";
import { readDeviceSettings } from "../config/device-settings.js";
import { pinnedWorkspaceOf, readManagedFile } from "../config/managed-file.js";
import { workspaceCall } from "../link/api-session.js";
import {
	type RepositoryStatus,
	readRepositoryStatus,
} from "../link/read-api.js";
import { forgetRequest } from "../link/records.js";
import { printable } from "../shared/terminal.js";

// client-collection-control.md「判定の結果」「serverのAPI」: `harnessforce status`は、`check`とhookが区別しない
// `not_in_workspace`と`not_assigned`を、serverの状態（`GET /api/v1/cli/repository-status`）で区別して示す。
// 待っている依頼と、断られた依頼（`declined_request`）も示し、もう待たれていない送った依頼を端末の記録から消す。

type ServerState = "not_in_workspace" | "not_assigned" | "assigned";

export type RepositoryServerStatus = {
	repository: string;
	workspace: string;
	// 問い合わせたWorkspace。紐付けも組織の指定も無ければ、login済みのすべて。
	workspaces_checked: string[];
	state: ServerState;
	project: string | null;
	pending_request: { project: string; requested_at: string } | null;
	declined_request: {
		project: string;
		requested_at: string;
		declined_at: string;
	} | null;
	// 端末の記録から消した、もう待たれていない送った依頼。
	forgotten_request: boolean;
};

const stateOf = (status: RepositoryStatus): ServerState => {
	if (!status.isImported) return "not_in_workspace";
	return status.project === undefined ? "not_assigned" : "assigned";
};

/**
 * 実行したdirectoryのrepositoryのserverの状態を読む。問い合わせるWorkspaceは、紐付けのWorkspace、組織が配ったWorkspace、
 * 無ければloginしたWorkspaceの順に決める。repositoryを同定できない、読めない場合はundefined（statusの他の行は示す）。
 */
export async function readRepositoryServerStatus(
	deps: AllowDeps & { cwd: string },
	loggedInWorkspaceId: string,
): Promise<RepositoryServerStatus | undefined> {
	const { repository } = await identifyRepository(deps.cwd, deps.git);
	if (repository === undefined || !repository.startsWith("github.com/"))
		return undefined;
	const choices = parseDeviceChoices(await readDeviceSettings(deps.homeDir));
	const link =
		choices.links === "invalid" ? undefined : choices.links.get(repository);
	const fixed =
		link?.workspaceId ??
		pinnedWorkspaceOf(await readManagedFile(deps.managedFile), repository);
	// `not_in_workspace`は、login済みのどのWorkspaceにも無いことである。紐付けも組織の指定も無ければ、すべてに問い合わせる。
	const checked =
		fixed !== undefined
			? [fixed]
			: [
					loggedInWorkspaceId,
					...(await loggedInWorkspaceIds(deps.env, deps.homeDir)).filter(
						(id) => id !== loggedInWorkspaceId,
					),
				];
	const reads: { workspace: string; status: RepositoryStatus }[] = [];
	for (const workspace of checked) {
		const call = await workspaceCall(workspace, deps);
		const read = await call?.((base, accessToken) =>
			readRepositoryStatus(
				base,
				repository.split("/").slice(1).join("/"),
				accessToken,
				deps.fetch,
			),
		);
		// 1つでも読めなければ、無いとは言えない。
		if (read?.kind !== "ok") return undefined;
		reads.push({ workspace, status: read.value });
	}
	const chosen =
		reads.find((r) => r.status.project !== undefined) ??
		reads.find((r) => r.status.isImported) ??
		reads[0];
	if (chosen === undefined) return undefined;
	const { workspace, status } = chosen;
	const sentRequest =
		link?.workspaceId === workspace ? link.assignmentRequestId : undefined;
	// 送った依頼が待っている依頼として返らず、repositoryがどのProjectにも割り当てられていない。断られた、依頼したProjectが
	// 削除された、割り当てられた後に解除された。serverは理由を返さないため区別しない。
	const isForgotten =
		sentRequest !== undefined &&
		status.pendingRequest?.id !== sentRequest &&
		status.project === undefined;
	if (isForgotten)
		await forgetRequest(deps.homeDir, repository, sentRequest).catch(
			() => undefined,
		);
	return {
		repository,
		workspace,
		workspaces_checked: checked,
		state: stateOf(status),
		project: status.project?.key ?? null,
		pending_request: status.pendingRequest
			? {
					project: status.pendingRequest.project.key,
					requested_at: status.pendingRequest.requestedAt,
				}
			: null,
		declined_request: status.declinedRequest
			? {
					project: status.declinedRequest.project.key,
					requested_at: status.declinedRequest.requestedAt,
					declined_at: status.declinedRequest.declinedAt,
				}
			: null,
		forgotten_request: isForgotten,
	};
}

const shortName = (repository: string) =>
	repository.split("/").slice(1).join("/");

/** `harnessforce status`の、このrepositoryのserverの状態の行。 */
export function repositoryServerLines(
	status: RepositoryServerStatus,
): string[] {
	const name = shortName(status.repository);
	const workspace = printable(status.workspace);
	const where =
		status.workspaces_checked.length > 1
			? `any Workspace you are logged in to (${status.workspaces_checked.map(printable).join(", ")})`
			: `Workspace ${workspace}`;
	const stateLine =
		status.state === "not_in_workspace"
			? `This repository (${name}) is not in ${where}: the Harnessforce GitHub App has not imported it (not_in_workspace). Run \`harnessforce link\``
			: status.state === "not_assigned"
				? `This repository (${name}) is in Workspace ${workspace} but not assigned to a Project (not_assigned)`
				: `This repository (${name}) is assigned to Project ${printable(status.project ?? "")} in Workspace ${workspace}`;
	const pending = status.pending_request
		? [
				`A request to add it to Project ${printable(status.pending_request.project)} is waiting for an Owner or Admin (requested ${status.pending_request.requested_at})`,
			]
		: [];
	const declined = status.declined_request
		? [
				`Your request to add it to Project ${printable(status.declined_request.project)} was declined at ${status.declined_request.declined_at}. Run \`harnessforce link\` to ask again, or ask an Owner or Admin`,
			]
		: status.forgotten_request
			? [
					"The request this machine sent for it is no longer waiting (its Project was deleted, or the assignment was removed). Run `harnessforce link`",
				]
			: [];
	const next =
		status.state === "not_assigned" &&
		!status.pending_request &&
		!status.declined_request &&
		!status.forgotten_request
			? ["Run `harnessforce link` to assign it, or to ask for it"]
			: [];
	return [stateLine, ...pending, ...declined, ...next];
}
