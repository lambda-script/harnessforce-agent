import { printable } from "../shared/terminal.js";
import { isHoldReason } from "./attribution.js";
import type { Decision, DecisionResult } from "./decide.js";

// client-collection-control.md「判定の結果」の「利用者に示すこと」。理由の文と、次に打つcommandを結果ごとに1つ持つ。
// 文にkey、path、hostを含めない。

const UPDATE_COMMAND = "npm install -g @harnessforce/cli@latest";

type Explanation = { reason: string; nextCommand: string | undefined };

const EXPLANATIONS: Record<
	Exclude<DecisionResult, "send" | "excluded">,
	Explanation
> = {
	not_logged_in: {
		reason: "this machine is not logged in to Harnessforce",
		nextCommand: "harnessforce login",
	},
	client_unsupported: {
		reason: "this version of the Harnessforce CLI is no longer supported",
		nextCommand: UPDATE_COMMAND,
	},
	no_preset: {
		reason: "no collection preset has been chosen on this machine",
		nextCommand: "harnessforce login",
	},
	agent_not_selected: {
		reason: "this agent is not selected on this machine",
		nextCommand: "harnessforce config",
	},
	unidentified: {
		reason:
			"this directory is not a Git repository with a GitHub remote, so it cannot be matched to a Project",
		nextCommand: undefined,
	},
	copy_stale: {
		reason:
			"the list of repositories assigned to Projects is missing or older than 7 days",
		nextCommand: "harnessforce login",
	},
	assignment_requested: {
		reason:
			"the request to assign this repository to a Project is waiting for an Owner or Admin",
		nextCommand: undefined,
	},
	fork_of_assigned: {
		reason:
			"this repository is a fork that is not assigned to a Project (its upstream is assigned)",
		nextCommand: "harnessforce link",
	},
	workspace_ambiguous: {
		reason:
			"more than one Workspace has assigned this repository and none is linked on this machine",
		nextCommand: "harnessforce link",
	},
	not_assigned: {
		reason: "this repository is not assigned to a Project",
		nextCommand: "harnessforce link",
	},
	not_consented: {
		reason:
			"this machine has not agreed to send the Project this repository is assigned to",
		nextCommand: "harnessforce link",
	},
	not_linked: {
		reason:
			"this machine sends linked repositories only (require-link is on) and this repository is not linked",
		nextCommand: "harnessforce link",
	},
	issue_not_found: {
		reason: "the Issue was not found in the Workspace this repository sends to",
		nextCommand: undefined,
	},
	issue_project_mismatch: {
		reason:
			"the Issue belongs to a different Project than this repository; choose an Issue of the repository's Project",
		nextCommand: undefined,
	},
};

// `<host>/<owner>/<name>`の`<owner>/<name>`。
const shortName = (repository: string) =>
	repository.split("/").slice(1).join("/");

export function explain(decision: Decision): Explanation {
	if (decision.result === "send")
		return {
			reason: decision.project?.key
				? `sending to Project ${printable(decision.project.key)}`
				: "sending",
			nextCommand: undefined,
		};
	if (decision.result === "excluded")
		return {
			reason: "this repository is excluded on this machine",
			nextCommand: decision.repository
				? `harnessforce config remove exclude-repository ${shortName(decision.repository)}`
				: undefined,
		};
	if (
		decision.result === "issue_project_mismatch" &&
		decision.issueProjectKey !== undefined &&
		decision.project?.key !== undefined
	) {
		const issue = printable(decision.issueProjectKey);
		const repository = printable(decision.project.key);
		return {
			reason: `the Issue belongs to Project ${issue}, but this repository is assigned to Project ${repository}; choose an Issue of Project ${repository}`,
			nextCommand: undefined,
		};
	}
	return EXPLANATIONS[decision.result];
}

// SessionStartと`harnessforce status`が示す、送らない理由の1行。
export function notSendingLine(decision: Decision): string {
	const { reason, nextCommand } = explain(decision);
	const next = nextCommand ? `. Run \`${nextCommand}\`` : "";
	return `Harnessforce is not sending this session: ${reason}${next}`;
}

/**
 * SessionStartの、送らない理由の1行（client-collection-control.md「hookの送信」）。判定が後から`send`になりうるsessionは、
 * 端末で保留していることを示す（session-scope.md「端末での保留」）。
 */
export function sessionStartLine(decision: Decision): string {
	const { reason, nextCommand } = explain(decision);
	const next = nextCommand ? `. Run \`${nextCommand}\`` : "";
	if (isHoldReason(decision.result))
		return `Harnessforce is not sending this session yet: ${reason}. This machine holds the session for 7 days and sends it once this repository can be sent${next}`;
	if (decision.result === "unidentified")
		return `Harnessforce is not sending this session yet: ${reason}. This machine holds the start of the session for 7 days and sends it once the session works in a repository that is sent`;
	return notSendingLine(decision);
}

/**
 * client-collection-control.md「session contextの量」: `minimal`が注入する送信の状態の1行。何も示さない結果
 * （選ばれていないagent、login済みのWorkspaceが無い）ではundefined。本文を送るかは`send_content`が`true`の場合だけ「送る」と読む。
 */
export function contextStatusLine(
	decision: Decision,
	sendContent: boolean | "unreadable",
): string | undefined {
	if (
		decision.result === "agent_not_selected" ||
		decision.result === "not_logged_in"
	)
		return undefined;
	if (decision.result !== "send") return notSendingLine(decision);
	const project = decision.project?.key ?? decision.project?.id;
	const to = project === undefined ? "" : ` to Project ${printable(project)}`;
	return `harnessforce: sending this session${to} ${sendContent === true ? "with" : "without"} content.`;
}

// `harnessforce check --json`の形。
export function decisionJson(decision: Decision) {
	const { reason, nextCommand } = explain(decision);
	return {
		result: decision.result,
		workspace: decision.workspaceId ?? null,
		project: decision.project?.key ?? decision.project?.id ?? null,
		repository: decision.repository ?? null,
		reason,
		next_command: nextCommand ?? null,
	};
}

// `harnessforce run --issue`が、agentを起動しない理由を示す1行（client-collection-control.md「Issueを指した送信」）。
export function notStartedLine(decision: Decision): string {
	const { reason, nextCommand } = explain(decision);
	const next = nextCommand ? `. Run \`${nextCommand}\`` : "";
	return `The agent was not started: ${reason}${next}`;
}

// `harnessforce import`が、repositoryに依らず何も取り込まない理由を示す1行。
export function notImportedLine(decision: Decision): string {
	const { reason, nextCommand } = explain(decision);
	const next = nextCommand ? `. Run \`${nextCommand}\`` : "";
	return `Nothing was imported: ${reason}${next}`;
}
