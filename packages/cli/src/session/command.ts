import { readManagedEnv } from "@harnessforce/agent-core/managed";
import {
	type Attribution,
	attributionOf,
	recordAttribution,
	recordRegisteredWorkspace,
} from "../allow/attribution.js";
import { SESSION_AGENTS, type SessionAgent } from "../allow/choices.js";
import {
	type AllowCommandDeps,
	checkIssue,
	EXIT_NOT_ALLOWED,
	ISSUE_MESSAGES,
} from "../allow/command.js";
import type { Decision } from "../allow/decide.js";
import { decideHere, readAttribution } from "../allow/engine.js";
import { explain } from "../allow/messages.js";
import { readBaseOf } from "../allow/refresh.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { IssueCandidate } from "../run/issues.js";
import { printable } from "../shared/terminal.js";
import {
	completeSession,
	type FoundIssue,
	registerSession,
	type SearchOutcome,
	searchIssues,
	type WriteOutcome,
} from "./read-api.js";
import {
	pruneSessionRecords,
	readSessionRecord,
	readStartedWorkspace,
	recordStartedWorkspace,
	updateSessionRecord,
} from "./records.js";

// client-collection-control.md「Issueへの紐付け」「CLIで記録する」: record-sessionのskillと、session contextの道案内が
// 起動するcommand。MCP serverの無い端末でも、MCP serverのある端末と同じ登録と完了を記録する。

export type SessionArgs =
	| {
			kind: "start";
			issue: string;
			agent: SessionAgent;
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
// 語は`q`の自由な語として渡す。`key:value`、除外の`-`、引用、`OR`として読まれる形は受け付けない。
const WORD = /^[^\s:"-][^\s:"]{0,99}$/;
const isWord = (word: string) => WORD.test(word) && word !== "OR";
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

const isAgent = (value: string | undefined): value is SessionAgent =>
	(SESSION_AGENTS as readonly string[]).includes(value ?? "");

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
		const invalid = words.find((word) => !isWord(word));
		if (invalid !== undefined)
			return {
				error: `"${invalid}" is not a word to search for (no spaces, ":", quotes, leading "-", or OR)`,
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
	| { kind: "organization_managed" }
	| { kind: "outside_session_scope" };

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
			"this Workspace does not let you record Sessions: your role cannot, or the Workspace is view-only until its billing is resolved; ask an owner or admin",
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
	outside_session_scope: {
		reason:
			"this repository belongs to another Project of the Workspace this session is counted in, so the session is not linked to its Issue; the session reaches that Issue through the pull request it works on",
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

// Projectのidが両方にあればidで、無ければkeyで比べる。どちらでも比べられなければ、別のProjectとみなす。
// 同じWorkspaceの登録は`session_id`ごとに1行で、誤って登録すると帰属先のIssueへの紐付けを上書きするためである。
function isSameProject(
	a: Attribution["project"],
	b: Attribution["project"],
): boolean {
	if (a.id !== undefined && b.id !== undefined) return a.id === b.id;
	if (a.key !== undefined && b.key !== undefined) return a.key === b.key;
	return false;
}

/**
 * session-scope.md「Issueを名指す入口」: sessionの帰属先と同じWorkspaceの、別のProjectのrepositoryでは名指さない。
 * そのWorkspaceでは`session_id`ごとに登録が1行で、後の登録がIssueを上書きするためである。別のWorkspaceでは止めない。
 */
const isOutsideSessionScope = (
	attribution: Attribution | undefined,
	decision: Decision,
) =>
	attribution !== undefined &&
	decision.workspaceId === attribution.workspaceId &&
	!isSameProject(decision.project ?? {}, attribution.project);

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
	const attribution = await readAttribution(
		deps,
		args.agent,
		args.agentSessionId,
	);
	if (isOutsideSessionScope(attribution, decision))
		return { kind: "outside_session_scope" };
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
	if (written.kind === "ok") {
		// 帰属先の無いsession（保留の間、記録の消えた端末）は、名指したrepositoryが帰属先になる。
		const decided = attributionOf(decision);
		if (attribution === undefined && decided)
			await recordAttribution(
				deps.homeDir,
				{ agent: args.agent, sessionId: args.agentSessionId },
				decided,
				deps.now(),
			).catch(() => undefined);
		// 名指しの登録を、hookの登録で上書きしない（session-scope.md「Issueを名指す入口」）。
		await recordRegisteredWorkspace(
			deps.homeDir,
			{ agent: args.agent, sessionId: args.agentSessionId },
			decision.workspaceId,
			deps.now(),
		).catch(() => undefined);
		await recordStartedWorkspace(
			deps.homeDir,
			written.value.sessionId,
			decision.workspaceId,
		).catch(() => undefined);
		return {
			kind: "started",
			sessionId: written.value.sessionId,
			issue: args.issue,
		};
	}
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

// 語ごとの結果を合わせて重複を除き、更新の新しい順に上限まで示す。
function mergeCandidates(lists: FoundIssue[][]): IssueCandidate[] {
	const merged = new Map<string, FoundIssue>();
	for (const list of lists)
		for (const issue of list)
			if (!merged.has(issue.identifier)) merged.set(issue.identifier, issue);
	return [...merged.values()]
		.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
		.slice(0, MAX_CANDIDATES)
		.map(({ identifier, title }) => ({ identifier, title }));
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
	if (
		isOutsideSessionScope(
			await readAttribution(deps, undefined, args.agentSessionId),
			decision,
		)
	)
		return { kind: "outside_session_scope" };
	const projectKey = decision.project?.key;
	if (projectKey === undefined)
		return { kind: "failed", message: FAILURES.unknownProject };
	const session = await apiTokenSession(decision.workspaceId, deps);
	if (isFailed(session)) return { kind: "failed", message: session.failed };
	const lists: FoundIssue[][] = [];
	for (const word of args.words) {
		const found = await session.withToken<SearchOutcome>(
			(base, accessToken) =>
				searchIssues(base, projectKey, word, accessToken, deps.fetch),
			(outcome) => outcome.kind === "unauthorized",
		);
		if (isFailed(found)) return { kind: "failed", message: found.failed };
		if (found.kind !== "ok")
			return { kind: "failed", message: FAILURES.searchFailed };
		lists.push(found.issues);
	}
	const merged = mergeCandidates(lists);
	// 記録するのは候補を示したことだけである。0件なら利用者に聞く対象が無く、別の語で探し直せる。
	if (merged.length > 0)
		await updateSessionRecord(deps.homeDir, args.agentSessionId, {
			isAsked: true,
		}).catch(() => undefined);
	return { kind: "candidates", candidates: merged };
}

// 完了は登録を送ったWorkspaceへ送る。作業の途中でcwdが変わっても、別のWorkspaceのtokenで送らないためである。
// この端末で登録を記録していない（記録が消えた、別の端末で登録した）ときだけ、cwdの判定で決める。
async function workspaceToComplete(
	sessionId: string,
	deps: SessionDeps,
): Promise<string | Decision> {
	const started = await readStartedWorkspace(deps.homeDir, sessionId);
	if (started !== undefined) return started;
	const decision = await decideHere(deps, deps.cwd);
	if (decision.result !== "send" || decision.workspaceId === undefined)
		return decision;
	return decision.workspaceId;
}

async function complete(
	args: Extract<SessionArgs, { kind: "complete" }>,
	deps: SessionDeps,
): Promise<Outcome> {
	if (await isOrganizationManaged(deps.managedDir))
		return { kind: "organization_managed" };
	const workspaceId = await workspaceToComplete(args.sessionId, deps);
	if (typeof workspaceId !== "string")
		return { kind: "decision", decision: workspaceId };
	const session = await apiTokenSession(workspaceId, deps);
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
			if (lines.length === 0)
				return "No open Issue matched these words. Continue the work without linking it, or search again with other words.";
			return [
				"Open Issues that may match this work:",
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
	await pruneSessionRecords(deps.homeDir, deps.now()).catch(() => undefined);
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
