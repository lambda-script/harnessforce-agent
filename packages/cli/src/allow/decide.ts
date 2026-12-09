import {
	isPresetManagedOtherwise,
	type ManagedFile,
	pinnedWorkspaceOf,
} from "../config/managed-file.js";
import type { Agent, DeviceChoices, Link } from "./choices.js";
import {
	type AllowCopy,
	type AllowedRepository,
	isCopyExpired,
} from "./copy.js";

// client-collection-control.md「判定の結果」: 上から順に当てはめ、最初に当たった行を結果とする。
// 入力は許可の写しと端末の記録だけで、serverへ問い合わせない。hook、`otel-headers`、`run`、`import`、`insights`、`status`、
// `check`は、この関数の結果を使う。

export type DecisionResult =
	| "not_logged_in"
	| "client_unsupported"
	| "no_preset"
	| "agent_not_selected"
	| "unidentified"
	| "copy_stale"
	| "assignment_requested"
	| "fork_of_assigned"
	| "workspace_ambiguous"
	| "not_assigned"
	| "not_consented"
	| "excluded"
	| "not_linked"
	| "issue_not_found"
	| "issue_project_mismatch"
	| "send";

type DecidedProject = { id?: string; key?: string };

export type Decision = {
	result: DecisionResult;
	// 送るWorkspace。`send`と、Workspaceが決まった後の送らない結果が持つ。
	workspaceId: string | undefined;
	project: DecidedProject | undefined;
	repository: string | undefined;
	// `issue_project_mismatch`のときだけ持つ、IssueのProjectのkey。
	issueProjectKey?: string;
};

// login済みのWorkspaceと、その許可の写し。写しが無い、読めない、形式を知らない場合はundefined。
export type CandidateWorkspace = {
	workspaceId: string;
	copy: AllowCopy | undefined;
};

export type DecisionInput = {
	// 判定するagent。agentに依らない判定（`check`、`import`の全体）ではundefined。
	agent: Agent | undefined;
	isClientUnsupported: boolean;
	choices: DeviceChoices;
	// session registrationと同じ規則で決めたrepository（正規化した名前）。gitの外、remoteが無い、正規化できない場合はundefined。
	repository: string | undefined;
	// `upstream`のremoteのrepository。forkの判定にだけ使う。
	upstream: string | undefined;
	workspaces: readonly CandidateWorkspace[];
	// 組織が配った構成とWorkspace（`/etc/harnessforce/managed.json`）。
	managed: ManagedFile;
	nowMs: number;
};

// 「repositoryの同定」: serverの一覧はGitHub Appで接続したrepositoryだけを持つ。
const GITHUB_PREFIX = "github.com/";

const usable = (
	{ copy }: CandidateWorkspace,
	nowMs: number,
): AllowCopy | undefined =>
	copy && !isCopyExpired(copy, nowMs) ? copy : undefined;

const isAgentSelected = (
	agents: ReadonlySet<Agent>,
	agent: Agent | undefined,
) => (agent === undefined ? agents.size > 0 : agents.has(agent));

function isConsented(
	choices: DeviceChoices,
	workspaceId: string,
	entry: AllowedRepository,
): boolean {
	const included = choices.includedProjects(workspaceId);
	if (included === "all") return true;
	// Projectの欄を返さないserverの一覧では、Projectへの同意を確かめられない。
	return entry.projectId !== undefined && included.has(entry.projectId);
}

export function decide(input: DecisionInput): Decision {
	const { choices, repository, nowMs } = input;
	const none = (result: DecisionResult): Decision => ({
		result,
		workspaceId: undefined,
		project: undefined,
		repository,
	});
	if (input.workspaces.length === 0) return none("not_logged_in");
	if (input.isClientUnsupported) return none("client_unsupported");
	if (
		!choices.hasPreset ||
		isPresetManagedOtherwise(input.managed, choices.preset)
	)
		return none("no_preset");
	if (!isAgentSelected(choices.agents, input.agent))
		return none("agent_not_selected");
	if (repository === undefined || !repository.startsWith(GITHUB_PREFIX))
		return none("unidentified");
	// 読めない紐付けを無いものとして読むと、紐付けたのと別のWorkspaceへ送りうる。
	if (choices.links === "invalid") return none("not_linked");

	// 組織がownerにWorkspaceを配ったrepositoryは、そのWorkspaceだけで判定する。別のWorkspaceへの紐付けは使わない。
	// 配ったWorkspaceへloginしていなければ、どのWorkspaceにも無いrepositoryと同じに読む。
	const pinned = pinnedWorkspaceOf(input.managed, repository);
	if (pinned === "invalid") return none("no_preset");
	const workspaces =
		pinned === undefined
			? input.workspaces
			: input.workspaces.filter((w) => w.workspaceId === pinned);
	const recordedLink = choices.links.get(repository);
	const link =
		recordedLink &&
		(pinned === undefined || recordedLink.workspaceId === pinned)
			? recordedLink
			: undefined;
	const linked = link
		? workspaces.find((w) => w.workspaceId === link.workspaceId)
		: undefined;
	// 紐付けたWorkspaceからlogoutした端末は、次のloginの後に同じ紐付けで送る。
	if (link && !linked) return none("not_logged_in");
	// 紐付けが無ければ、login済みのどのWorkspaceが割り当てているかを、すべての写しで確かめる。1つでも使えない写しがあれば、
	// 割り当てているWorkspaceが1つだけかを決められない。
	const considered = linked ? [linked] : workspaces;
	const copies = considered.map((workspace) => usable(workspace, nowMs));
	if (copies.some((copy) => copy === undefined)) return none("copy_stale");
	const assigned = (copies as AllowCopy[]).flatMap((copy) => {
		const entry = copy.repositories.get(repository);
		return entry ? [{ workspaceId: copy.workspaceId, entry }] : [];
	});
	return assigned.length === 0
		? none(unassignedResult(input, link, copies as AllowCopy[]))
		: decideAssigned(input, repository, link, assigned);
}

// 割り当ての無いrepository。`check`とhookは`not_in_workspace`と`not_assigned`を区別しない（写しは割り当てのあるrepositoryだけを持つ）。
function unassignedResult(
	{ upstream }: DecisionInput,
	link: Link | undefined,
	copies: readonly AllowCopy[],
): DecisionResult {
	if (link?.assignmentRequestId !== undefined) return "assignment_requested";
	const isUpstreamAssigned =
		upstream !== undefined &&
		copies.some((copy) => copy.repositories.has(upstream));
	return isUpstreamAssigned ? "fork_of_assigned" : "not_assigned";
}

function decideAssigned(
	{ choices }: DecisionInput,
	repository: string,
	link: Link | undefined,
	assigned: readonly { workspaceId: string; entry: AllowedRepository }[],
): Decision {
	const [first] = assigned;
	// 2つ以上のWorkspaceが割り当てていて紐付けが無いrepositoryは、どこへも送らない。
	if (first === undefined || assigned.length > 1)
		return {
			result: "workspace_ambiguous",
			workspaceId: undefined,
			project: undefined,
			repository,
		};
	const { workspaceId, entry } = first;
	const decided = (result: DecisionResult): Decision => ({
		result,
		workspaceId,
		project: {
			...(entry.projectId === undefined ? {} : { id: entry.projectId }),
			...(entry.projectKey === undefined ? {} : { key: entry.projectKey }),
		},
		repository,
	});
	if (!isConsented(choices, workspaceId, entry))
		return decided("not_consented");
	if (choices.isExcluded(workspaceId, repository)) return decided("excluded");
	if (choices.requireLink && !link) return decided("not_linked");
	return decided("send");
}
