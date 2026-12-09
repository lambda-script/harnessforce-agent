import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { AGENTS, type Agent } from "../allow/choices.js";
import {
	type AllowCommandDeps,
	checkIssue,
	EXIT_NOT_ALLOWED,
	ISSUE_MESSAGES,
} from "../allow/command.js";
import type { Decision } from "../allow/decide.js";
import { decideHere } from "../allow/engine.js";
import { explain } from "../allow/messages.js";
import { readBaseOf } from "../allow/refresh.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { IssueCandidate } from "../run/issues.js";
import { printable } from "../shared/terminal.js";
import {
	completeSession,
	registerSession,
	type SearchOutcome,
	searchIssues,
	type WriteOutcome,
} from "./read-api.js";
import { readSessionRecord, updateSessionRecord } from "./records.js";

// client-collection-control.md「Issueへの紐付け」「CLIで記録する」: record-sessionのskillと、session contextの道案内が
// 起動するcommand。MCP serverの無い端末でも、MCP serverのある端末と同じ登録と完了を記録する。

export type SessionArgs =
	| {
			kind: "start";
			issue: string;
			agent: Agent;
			agentSessionId: string;
			json: boolean;
	  }
	| {
			kind: "candidates";
			agentSessionId: string;
			words: string[];
			json: boolean;
	  }
	| { kind: "complete"; sessionId: string; json: boolean };

export type SessionDeps = AllowCommandDeps & { managedDir: string };

// 候補を探す語の数と、合わせて示す候補の数の上限。
const MAX_WORDS = 3;
const MAX_CANDIDATES = 5;
// session registrationの`agent_session_id`と`issue_identifier`の形（空白を含まない、それぞれ256字と300字まで）。
const AGENT_SESSION_ID = /^\S{1,256}$/;
const ISSUE_IDENTIFIER = /^\S{1,300}$/;
// 語は`q`の自由な語として渡す。`key:value`や除外の`-`として読まれる形は受け付けない。
const WORD = /^[^\s:-][^\s:]{0,99}$/;
const SESSION_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type ArgError = { error: string };

// `--name value`の組と、残りの位置の引数に分ける。同じflagを2回渡した引数は誤りとする。
function splitArgs(
	args: readonly string[],
	names: readonly string[],
):
	| { values: Record<string, string>; words: string[]; json: boolean }
	| ArgError {
	const values: Record<string, string> = {};
	const words: string[] = [];
	let json = false;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--json") {
			if (json) return { error: `"${arg}" was given more than once` };
			json = true;
			continue;
		}
		if (!arg.startsWith("--")) {
			words.push(arg);
			continue;
		}
		if (!names.includes(arg)) return { error: `unknown option "${arg}"` };
		if (values[arg] !== undefined)
			return { error: `"${arg}" was given more than once` };
		const value = args[i + 1];
		if (value === undefined || value.startsWith("--"))
			return { error: `"${arg}" needs a value` };
		values[arg] = value;
		i += 1;
	}
	return { values, words, json };
}

const isAgent = (value: string | undefined): value is Agent =>
	(AGENTS as readonly string[]).includes(value ?? "");

export function parseSessionArgs(
	args: readonly string[],
): SessionArgs | ArgError {
	const [action, ...rest] = args;
	if (action === "start") {
		const split = splitArgs(rest, ["--issue", "--agent", "--agent-session-id"]);
		if ("error" in split) return split;
		const { values, words, json } = split;
		const [extra] = words;
		if (extra !== undefined) return { error: `unexpected argument "${extra}"` };
		const issue = values["--issue"];
		const agent = values["--agent"];
		const agentSessionId = values["--agent-session-id"];
		if (!issue || !ISSUE_IDENTIFIER.test(issue))
			return { error: 'missing or invalid "--issue <identifier>"' };
		if (!isAgent(agent)) return { error: 'missing or unknown "--agent"' };
		if (!agentSessionId || !AGENT_SESSION_ID.test(agentSessionId))
			return { error: 'missing or invalid "--agent-session-id"' };
		return { kind: "start", issue, agent, agentSessionId, json };
	}
	if (action === "candidates") {
		const split = splitArgs(rest, ["--agent-session-id"]);
		if ("error" in split) return split;
		const { values, words, json } = split;
		const agentSessionId = values["--agent-session-id"];
		if (!agentSessionId || !AGENT_SESSION_ID.test(agentSessionId))
			return { error: 'missing or invalid "--agent-session-id"' };
		if (words.length === 0 || words.length > MAX_WORDS)
			return { error: `give 1 to ${MAX_WORDS} words to search for` };
		const invalid = words.find((word) => !WORD.test(word));
		if (invalid !== undefined)
			return {
				error: `"${invalid}" is not a word to search for (no spaces, ":" or leading "-")`,
			};
		return { kind: "candidates", agentSessionId, words, json };
	}
	if (action === "complete") {
		const split = splitArgs(rest, ["--session-id"]);
		if ("error" in split) return split;
		const { values, words, json } = split;
		const [extra] = words;
		if (extra !== undefined) return { error: `unexpected argument "${extra}"` };
		const sessionId = values["--session-id"];
		if (!sessionId || !SESSION_ID.test(sessionId))
			return { error: 'missing or invalid "--session-id"' };
		return { kind: "complete", sessionId, json };
	}
	return {
		error:
			action === undefined
				? "missing the action: start, candidates, or complete"
				: `unknown action "${action}"`,
	};
}

// 記録しなかった結果。判定の結果（`issue_not_found`、`issue_project_mismatch`を含む）と、このcommandが足す4つ。
type Refusal =
	| { kind: "decision"; decision: Decision }
	| { kind: "forbidden" }
	| { kind: "conflict" }
	| { kind: "already_asked" }
	| { kind: "organization_managed" };

type Outcome =
	| { kind: "started"; sessionId: string; issue: string }
	| { kind: "completed"; sessionId: string; completedAt: string }
	| { kind: "candidates"; candidates: IssueCandidate[] }
	| Refusal
	// 判定の結果ではない失敗（login していない、期限切れ、通信の失敗）。
	| { kind: "failed"; message: string };

const REFUSALS = {
	forbidden: {
		reason:
			"your role in this Workspace cannot record Sessions; ask an owner or admin for a role that can",
		next: undefined,
	},
	conflict: {
		reason:
			"this session is recorded by another user, so it cannot be linked to an Issue; do not try again in this session",
		next: undefined,
	},
	already_asked: {
		reason:
			"the user was already asked about an Issue in this session; do not ask again",
		next: undefined,
	},
	organization_managed: {
		reason:
			"this machine sends with a Workspace key your organization distributed, so the CLI does not record Sessions; record with the Harnessforce MCP tools (get_issue, start_session, complete_session, list_issues) instead",
		next: undefined,
	},
} as const;

const FAILURES = {
	searchFailed:
		"Could not search the Issues. Check the connection and try again",
	recordFailed:
		"Could not record the Session. Check the connection and try again",
	notRegistered:
		"Harnessforce has no registration of this Session. Record it with `harnessforce session start` first",
	unknownProject:
		"The list of repositories does not show the Project of this repository. Run `harnessforce login` to refresh it",
} as const;

// Workspace用のkeyはmanaged settingsのfileからだけ読む（hookと同じ。processの環境変数はrepositoryのsettingsが書ける）。
async function isOrganizationManaged(managedDir: string): Promise<boolean> {
	const managed = await readManagedEnv(managedDir, ["HARNESSFORCE_INGEST_KEY"]);
	return Boolean(managed.HARNESSFORCE_INGEST_KEY);
}

type Session = {
	withToken: <T>(
		request: (base: URL, accessToken: string) => Promise<T>,
		isUnauthorized: (result: T) => boolean,
	) => Promise<T | { failed: string }>;
};

// 送るWorkspaceの`harnessforce login`のApiTokenで呼ぶ。tokenの更新は他のcommandと同じとする。
async function apiTokenSession(
	workspaceId: string,
	deps: SessionDeps,
): Promise<Session | { failed: string }> {
	const readBase = await readBaseOf(workspaceId, deps).catch(() => undefined);
	if (!readBase) return { failed: ISSUE_MESSAGES.notLoggedIn };
	const session = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId,
		readBase,
		fetch: deps.fetch,
		now: deps.now,
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	});
	return {
		withToken: async (request, isUnauthorized) => {
			const outcome = await session.withToken(
				(accessToken) => request(readBase, accessToken),
				isUnauthorized,
			);
			if (outcome.kind === "missing")
				return { failed: ISSUE_MESSAGES.notLoggedIn };
			if (outcome.kind === "expired") return { failed: ISSUE_MESSAGES.expired };
			return outcome.value;
		},
	};
}

const isFailed = (value: unknown): value is { failed: string } =>
	typeof value === "object" && value !== null && "failed" in value;

const isUnauthorizedWrite = (outcome: WriteOutcome<unknown>) =>
	outcome.kind === "unauthorized";

async function start(
	args: Extract<SessionArgs, { kind: "start" }>,
	deps: SessionDeps,
): Promise<Outcome> {
	if (await isOrganizationManaged(deps.managedDir))
		return { kind: "organization_managed" };
	const record = await readSessionRecord(deps.homeDir, args.agentSessionId);
	if (record.refusedStart !== undefined) return { kind: record.refusedStart };
	const here = await decideHere(deps, deps.cwd, args.agent);
	const checked = await checkIssue(deps, here, args.issue);
	if (checked.kind === "unresolved")
		return { kind: "failed", message: checked.message };
	const { decision } = checked;
	if (decision.result !== "send" || decision.workspaceId === undefined)
		return { kind: "decision", decision };
	const session = await apiTokenSession(decision.workspaceId, deps);
	if (isFailed(session)) return { kind: "failed", message: session.failed };
	const written = await session.withToken(
		(base, accessToken) =>
			registerSession(
				base,
				{
					issue_identifier: args.issue,
					agent: args.agent,
					agent_session_id: args.agentSessionId,
				},
				accessToken,
				deps.fetch,
			),
		isUnauthorizedWrite,
	);
	if (isFailed(written)) return { kind: "failed", message: written.failed };
	if (written.kind === "ok")
		return {
			kind: "started",
			sessionId: written.value.sessionId,
			issue: args.issue,
		};
	if (written.kind === "forbidden" || written.kind === "conflict") {
		await updateSessionRecord(deps.homeDir, args.agentSessionId, {
			refusedStart: written.kind,
		}).catch(() => undefined);
		return { kind: written.kind };
	}
	if (written.kind === "not_found")
		return {
			kind: "decision",
			decision: { ...decision, result: "issue_not_found" },
		};
	return { kind: "failed", message: FAILURES.recordFailed };
}

// 語ごとに探し、見つかった順に重複を除いて上限まで合わせる。
function mergeCandidates(lists: IssueCandidate[][]): IssueCandidate[] {
	const merged = new Map<string, IssueCandidate>();
	for (const list of lists)
		for (const candidate of list)
			if (!merged.has(candidate.identifier))
				merged.set(candidate.identifier, candidate);
	return [...merged.values()].slice(0, MAX_CANDIDATES);
}

async function candidates(
	args: Extract<SessionArgs, { kind: "candidates" }>,
	deps: SessionDeps,
): Promise<Outcome> {
	if (await isOrganizationManaged(deps.managedDir))
		return { kind: "organization_managed" };
	const record = await readSessionRecord(deps.homeDir, args.agentSessionId);
	if (record.isAsked) return { kind: "already_asked" };
	const decision = await decideHere(deps, deps.cwd);
	if (decision.result !== "send" || decision.workspaceId === undefined)
		return { kind: "decision", decision };
	const projectKey = decision.project?.key;
	if (projectKey === undefined)
		return { kind: "failed", message: FAILURES.unknownProject };
	const session = await apiTokenSession(decision.workspaceId, deps);
	if (isFailed(session)) return { kind: "failed", message: session.failed };
	const lists: IssueCandidate[][] = [];
	for (const word of args.words) {
		const found = await session.withToken<SearchOutcome>(
			(base, accessToken) =>
				searchIssues(base, projectKey, word, accessToken, deps.fetch),
			(outcome) => outcome.kind === "unauthorized",
		);
		if (isFailed(found)) return { kind: "failed", message: found.failed };
		if (found.kind !== "ok")
			return { kind: "failed", message: FAILURES.searchFailed };
		lists.push(found.candidates);
	}
	await updateSessionRecord(deps.homeDir, args.agentSessionId, {
		isAsked: true,
	}).catch(() => undefined);
	return { kind: "candidates", candidates: mergeCandidates(lists) };
}

async function complete(
	args: Extract<SessionArgs, { kind: "complete" }>,
	deps: SessionDeps,
): Promise<Outcome> {
	if (await isOrganizationManaged(deps.managedDir))
		return { kind: "organization_managed" };
	const decision = await decideHere(deps, deps.cwd);
	if (decision.result !== "send" || decision.workspaceId === undefined)
		return { kind: "decision", decision };
	const session = await apiTokenSession(decision.workspaceId, deps);
	if (isFailed(session)) return { kind: "failed", message: session.failed };
	const written = await session.withToken(
		(base, accessToken) =>
			completeSession(base, args.sessionId, accessToken, deps.fetch),
		isUnauthorizedWrite,
	);
	if (isFailed(written)) return { kind: "failed", message: written.failed };
	if (written.kind === "ok") return { kind: "completed", ...written.value };
	if (written.kind === "forbidden" || written.kind === "conflict")
		return { kind: written.kind };
	return {
		kind: "failed",
		message:
			written.kind === "not_found"
				? FAILURES.notRegistered
				: FAILURES.recordFailed,
	};
}

const AGENT_PLACEHOLDER = "<claude_code|codex>";

function explainRefusal(refusal: Refusal): {
	result: string;
	reason: string;
	nextCommand: string | undefined;
} {
	if (refusal.kind !== "decision") {
		const { reason, next } = REFUSALS[refusal.kind];
		return { result: refusal.kind, reason, nextCommand: next };
	}
	const { reason, nextCommand } = explain(refusal.decision);
	return { result: refusal.decision.result, reason, nextCommand };
}

function toJson(outcome: Exclude<Outcome, { kind: "failed" }>) {
	switch (outcome.kind) {
		case "started":
			return {
				result: "started",
				session_id: outcome.sessionId,
				issue: outcome.issue,
			};
		case "completed":
			return {
				result: "completed",
				session_id: outcome.sessionId,
				completed_at: outcome.completedAt,
			};
		case "candidates":
			return { result: "candidates", candidates: outcome.candidates };
		default: {
			const { result, reason, nextCommand } = explainRefusal(outcome);
			return { result, reason, next_command: nextCommand ?? null };
		}
	}
}

function toText(
	outcome: Exclude<Outcome, { kind: "failed" }>,
	args: SessionArgs,
): string {
	switch (outcome.kind) {
		case "started":
			return [
				`Linked this session to Issue ${printable(outcome.issue)} (Session ${outcome.sessionId}).`,
				`When the work ends, run \`harnessforce session complete --session-id ${outcome.sessionId}\``,
			].join("\n");
		case "completed":
			return `Recorded the completion of Session ${outcome.sessionId}`;
		case "candidates": {
			const agentSessionId =
				args.kind === "candidates" ? printable(args.agentSessionId) : "<ID>";
			const command = `harnessforce session start --issue <identifier> --agent ${AGENT_PLACEHOLDER} --agent-session-id ${agentSessionId}`;
			const lines = outcome.candidates.map(
				(c) => `  ${printable(c.identifier)}  ${printable(c.title)}`,
			);
			return [
				lines.length > 0
					? "Open Issues that may match this work:"
					: "No open Issue matched these words.",
				...lines,
				`Ask the user once in this session whether to link the work to an existing Issue. If they choose one, run \`${command}\``,
			].join("\n");
		}
		default: {
			const { result, reason, nextCommand } = explainRefusal(outcome);
			const next = nextCommand ? `. Run \`${nextCommand}\`` : "";
			return `Not recorded (${result}): ${reason}${next}`;
		}
	}
}

const isRecorded = (outcome: Outcome) =>
	outcome.kind === "started" ||
	outcome.kind === "completed" ||
	outcome.kind === "candidates";

/**
 * `harnessforce session start|candidates|complete`。記録した（候補を示した）なら0、記録しなかった結果は`check`と同じ6、
 * 判定の結果でない失敗は1で終わる。
 */
export async function sessionCommand(
	args: SessionArgs,
	deps: SessionDeps,
): Promise<number> {
	const outcome =
		args.kind === "start"
			? await start(args, deps)
			: args.kind === "candidates"
				? await candidates(args, deps)
				: await complete(args, deps);
	if (outcome.kind === "failed") {
		deps.stderr(`${outcome.message}\n`);
		return 1;
	}
	deps.stdout(
		args.json
			? `${JSON.stringify(toJson(outcome))}\n`
			: `${toText(outcome, args)}\n`,
	);
	return isRecorded(outcome) ? 0 : EXIT_NOT_ALLOWED;
}
