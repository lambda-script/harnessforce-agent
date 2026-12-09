import { isObject } from "@harnessforce/agent-core/object";
import {
	type DeviceSettingsWrite,
	readDeviceSettings,
	updateDeviceSettings,
} from "../config/device-settings.js";

// client-collection-control.md「repositoryの紐付け」の手順4: 端末の`config.json`の`links`と、そのProjectへの同意
// （`include_projects`）。`links`は正規化したrepositoryの名前ごとにWorkspaceとProjectを持ち、依頼の対応を待つ間だけ
// 送った割り当ての依頼のidを持つ。

export type LinkRecord = {
	workspaceId: string;
	projectId: string;
	assignmentRequestId?: string;
};

// `links`の鍵を書き換えられない（`config.json`が読めない、`links`か`include_projects`の形が違う）。
export type LinkWrite = DeviceSettingsWrite | "invalidLinks";

const serialize = (link: LinkRecord) => ({
	workspace_id: link.workspaceId,
	project_id: link.projectId,
	...(link.assignmentRequestId === undefined
		? {}
		: { assignment_request_id: link.assignmentRequestId }),
});

const linksOf = (
	value: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined =>
	value.links === undefined
		? {}
		: isObject(value.links)
			? value.links
			: undefined;

// Workspaceの同意へProjectを足す。`all`（この仕様より前の端末の既定）はそのまま残す。
function withConsent(
	value: Readonly<Record<string, unknown>>,
	workspaceId: string,
	projectId: string,
): Record<string, unknown> | undefined {
	const included = value.include_projects ?? {};
	if (!isObject(included)) return undefined;
	const current = included[workspaceId];
	if (current === "all") return included;
	if (current === undefined) return { ...included, [workspaceId]: [projectId] };
	// 形の違う同意は書き換えず、`links`と同じく理由を示して止める。
	if (
		!Array.isArray(current) ||
		!current.every((id): id is string => typeof id === "string")
	)
		return undefined;
	const ids = current;
	return {
		...included,
		[workspaceId]: ids.includes(projectId) ? ids : [...ids, projectId],
	};
}

/**
 * 紐付けと同意を記録する。同じrepositoryの紐付けは1つだけで、前の紐付けを置き換える。
 * 置き換えた紐付けのWorkspaceが違えば、そのidを`replacedWorkspaceId`で返す。
 */
export async function recordLink(
	homeDir: string,
	repository: string,
	link: LinkRecord,
	// 利用者が選んだProjectへの紐付けか。他人の依頼にまとめられたProjectへは同意しない。
	isConsented: boolean,
): Promise<{ write: LinkWrite; replacedWorkspaceId?: string }> {
	let replacedWorkspaceId: string | undefined;
	let isInvalid = false;
	const write = await updateDeviceSettings(homeDir, (current) => {
		const links = linksOf(current);
		const consent = isConsented
			? withConsent(current, link.workspaceId, link.projectId)
			: (current.include_projects ?? {});
		if (!links || !consent) {
			isInvalid = true;
			return undefined;
		}
		const previous = links[repository];
		if (
			isObject(previous) &&
			typeof previous.workspace_id === "string" &&
			previous.workspace_id !== link.workspaceId
		)
			replacedWorkspaceId = previous.workspace_id;
		return {
			...current,
			links: { ...links, [repository]: serialize(link) },
			include_projects: consent,
		};
	});
	return {
		write: isInvalid ? "invalidLinks" : write,
		...(replacedWorkspaceId === undefined ? {} : { replacedWorkspaceId }),
	};
}

/** `harnessforce link --remove`。同意は残す（`harnessforce config remove include-project`で変える）。 */
export async function removeLink(
	homeDir: string,
	repository: string,
): Promise<LinkWrite | "absent"> {
	let outcome: LinkWrite | "absent" = "ok";
	const write = await updateDeviceSettings(homeDir, (current) => {
		const links = linksOf(current);
		if (!links) {
			outcome = "invalidLinks";
			return undefined;
		}
		if (!Object.hasOwn(links, repository)) {
			outcome = "absent";
			return undefined;
		}
		const { [repository]: _, ...rest } = links;
		return { ...current, links: rest };
	});
	return outcome === "ok" ? write : outcome;
}

// 依頼のidを消す紐付けを選ぶ。消すものが無ければ書かない。
async function forgetRequests(
	homeDir: string,
	isAnswered: (repository: string, link: Record<string, unknown>) => boolean,
): Promise<void> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind !== "ok") return;
	const answered = (links: Record<string, unknown>) =>
		Object.entries(links).filter(
			([repository, link]) =>
				isObject(link) &&
				typeof link.assignment_request_id === "string" &&
				isAnswered(repository, link),
		);
	const links = linksOf(settings.value);
	if (!links || answered(links).length === 0) return;
	await updateDeviceSettings(homeDir, (current) => {
		const now = linksOf(current);
		if (!now) return undefined;
		const found = answered(now);
		if (found.length === 0) return undefined;
		const next = { ...now };
		for (const [repository, link] of found) {
			const { assignment_request_id: _, ...rest } = link as Record<
				string,
				unknown
			>;
			next[repository] = rest;
		}
		return { ...current, links: next };
	});
}

/**
 * 「serverのAPI」: 写しにrepositoryの割り当てが現れたら、写しを取得したCLIの実行が依頼のidを消す。
 * 紐付けのWorkspaceの写しだけを見る。
 */
export const forgetAssignedRequests = (
	homeDir: string,
	workspaceId: string,
	assigned: ReadonlySet<string>,
): Promise<void> =>
	forgetRequests(
		homeDir,
		(repository, link) =>
			link.workspace_id === workspaceId && assigned.has(repository),
	);

/** `harnessforce status`: 送った依頼がもう待たれていない。そのidの紐付けからだけ消す。 */
export const forgetRequest = (
	homeDir: string,
	repository: string,
	requestId: string,
): Promise<void> =>
	forgetRequests(
		homeDir,
		(name, link) =>
			name === repository && link.assignment_request_id === requestId,
	);
