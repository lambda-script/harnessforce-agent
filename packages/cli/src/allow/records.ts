import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { ensureDir, readJsonFile, writeJsonFile } from "../insights/store.js";
import type { AgentProcess } from "./agent-process.js";
import type { SessionAgent } from "./choices.js";
import { allowDir } from "./copy.js";
import type { Decision, DecisionResult } from "./decide.js";

// client-collection-control.md「hookの送信」「Claude Code」: 最初の判定の記録。sessionごとの記録は後のhookが読み、
// agentのprocessごとの記録は再実行された`harnessforce otel-headers`が読む。sessionの途中から送り始めたり止まったりしないためである。

const RECORD_FORMAT_VERSION = 1;
// 終わったsessionとprocessの記録を残す期間。Claude Codeのsessionは再開でき、同じsession IDで後のhookが動く。
const RECORD_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const RESULTS: ReadonlySet<string> = new Set<DecisionResult>([
	"not_logged_in",
	"client_unsupported",
	"no_preset",
	"agent_not_selected",
	"unidentified",
	"copy_stale",
	"assignment_requested",
	"fork_of_assigned",
	"workspace_ambiguous",
	"not_assigned",
	"not_consented",
	"excluded",
	"not_linked",
	"issue_not_found",
	"issue_project_mismatch",
	"send",
]);

const sessionsDir = (homeDir: string) => join(allowDir(homeDir), "sessions");
const processesDir = (homeDir: string) => join(allowDir(homeDir), "processes");
// Codexのagentのprocessごとの、そのprocessで記録したsessionの一覧（client-collection-control.md「sessionへの振り分け」の3段目）。
const processSessionsDir = (homeDir: string) =>
	join(allowDir(homeDir), "process-sessions");

// session IDと開始の時刻は外から来る値のため、fileの名前にはhashを使う。
const nameOf = (...parts: readonly string[]) =>
	`${createHash("sha256").update(parts.join("\n")).digest("hex")}.json`;

const sessionPath = (homeDir: string, agent: SessionAgent, sessionId: string) =>
	join(sessionsDir(homeDir), nameOf(agent, sessionId));
const processPath = (homeDir: string, process: AgentProcess) =>
	join(processesDir(homeDir), nameOf(String(process.pid), process.startedAt));

const optionalString = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

// 形の違う記録、形の版を知らない記録はundefined。呼び出し側は記録が無いものとして扱う。
function parseDecision(value: unknown): Decision | undefined {
	if (!isObject(value) || value.format_version !== RECORD_FORMAT_VERSION)
		return undefined;
	const { result } = value;
	if (typeof result !== "string" || !RESULTS.has(result)) return undefined;
	const projectId = optionalString(value.project_id);
	const projectKey = optionalString(value.project_key);
	return {
		result: result as DecisionResult,
		workspaceId: optionalString(value.workspace_id),
		repository: optionalString(value.repository),
		project:
			projectId === undefined && projectKey === undefined
				? undefined
				: {
						...(projectId === undefined ? {} : { id: projectId }),
						...(projectKey === undefined ? {} : { key: projectKey }),
					},
	};
}

// Codexのsessionの記録が、判定に加えて持つもの。転送口がrecordをsessionへ振り分けるのに使う。
export type SessionLink = {
	// hookの祖先のagentのprocess。
	agentProcess?: AgentProcess;
	// subagentの親のsession。
	parentSessionId?: string;
	// hookが動いたCodexの`CODEX_HOME`（絶対path）。転送口は、このdirectoryの`config.toml`から本文の区分を読む。
	codexHome?: string;
};

function parseLink(value: unknown): SessionLink {
	if (!isObject(value)) return {};
	const { agent_process: process } = value;
	const parentSessionId = optionalString(value.parent_session_id);
	const codexHome = optionalString(value.codex_home);
	const agentProcess =
		isObject(process) &&
		typeof process.pid === "number" &&
		typeof process.started_at === "string"
			? { pid: process.pid, startedAt: process.started_at }
			: undefined;
	return {
		...(agentProcess === undefined ? {} : { agentProcess }),
		...(parentSessionId === undefined ? {} : { parentSessionId }),
		...(codexHome === undefined || !isAbsolute(codexHome) ? {} : { codexHome }),
	};
}

const serializeLink = ({
	agentProcess,
	parentSessionId,
	codexHome,
}: SessionLink) => ({
	...(agentProcess === undefined
		? {}
		: {
				agent_process: {
					pid: agentProcess.pid,
					started_at: agentProcess.startedAt,
				},
			}),
	...(parentSessionId === undefined
		? {}
		: { parent_session_id: parentSessionId }),
	...(codexHome === undefined ? {} : { codex_home: codexHome }),
});

const serialize = (decision: Decision, decidedAtMs: number) => ({
	format_version: RECORD_FORMAT_VERSION,
	decided_at: new Date(decidedAtMs).toISOString(),
	result: decision.result,
	...(decision.workspaceId === undefined
		? {}
		: { workspace_id: decision.workspaceId }),
	...(decision.repository === undefined
		? {}
		: { repository: decision.repository }),
	...(decision.project?.id === undefined
		? {}
		: { project_id: decision.project.id }),
	...(decision.project?.key === undefined
		? {}
		: { project_key: decision.project.key }),
});

async function write(dir: string, path: string, value: unknown): Promise<void> {
	await ensureDir(join(dir, ".."));
	await ensureDir(dir);
	await writeJsonFile(path, value);
}

export const readSessionDecision = async (
	homeDir: string,
	agent: SessionAgent,
	sessionId: string,
): Promise<Decision | undefined> =>
	parseDecision(await readJsonFile(sessionPath(homeDir, agent, sessionId)));

export const writeSessionDecision = (
	homeDir: string,
	agent: SessionAgent,
	sessionId: string,
	decision: Decision,
	nowMs: number,
	link: SessionLink = {},
): Promise<void> =>
	write(sessionsDir(homeDir), sessionPath(homeDir, agent, sessionId), {
		...serialize(decision, nowMs),
		...serializeLink(link),
	});

export type SessionRecord = { decision: Decision; link: SessionLink };

/** 判定と、振り分けのための結び付き。記録が無い、または形が違えばundefined。 */
export async function readSessionRecord(
	homeDir: string,
	agent: SessionAgent,
	sessionId: string,
): Promise<SessionRecord | undefined> {
	const value = await readJsonFile(sessionPath(homeDir, agent, sessionId));
	const decision = parseDecision(value);
	return decision ? { decision, link: parseLink(value) } : undefined;
}

const processSessionsPath = (homeDir: string, process: AgentProcess) =>
	join(
		processSessionsDir(homeDir),
		nameOf(String(process.pid), process.startedAt),
	);

/** agentのprocessが記録したsessionの一覧。記録が無ければ空。 */
export async function readProcessSessions(
	homeDir: string,
	process: AgentProcess,
): Promise<string[]> {
	const value = await readJsonFile(processSessionsPath(homeDir, process));
	if (!isObject(value) || value.format_version !== RECORD_FORMAT_VERSION)
		return [];
	return Array.isArray(value.sessions)
		? value.sessions.filter((id): id is string => typeof id === "string")
		: [];
}

/** agentのprocessの一覧にsessionを足す。既にあれば書かない。 */
export async function addProcessSession(
	homeDir: string,
	process: AgentProcess,
	sessionId: string,
): Promise<void> {
	const sessions = await readProcessSessions(homeDir, process);
	if (sessions.includes(sessionId)) return;
	await write(
		processSessionsDir(homeDir),
		processSessionsPath(homeDir, process),
		{
			format_version: RECORD_FORMAT_VERSION,
			sessions: [...sessions, sessionId],
		},
	);
}

export const readProcessDecision = async (
	homeDir: string,
	process: AgentProcess,
): Promise<Decision | undefined> =>
	parseDecision(await readJsonFile(processPath(homeDir, process)));

export const writeProcessDecision = (
	homeDir: string,
	process: AgentProcess,
	decision: Decision,
	nowMs: number,
): Promise<void> =>
	write(
		processesDir(homeDir),
		processPath(homeDir, process),
		serialize(decision, nowMs),
	);

/**
 * Codexのhookがsessionの記録に残した`CODEX_HOME`の一覧（improvement-loop.md「Codexのsession」）。記録の残る間に動いたCodexの
 * 記録の基点である。重なりを除き、並びは決まった順にする。
 */
export async function recordedCodexHomes(homeDir: string): Promise<string[]> {
	const dir = sessionsDir(homeDir);
	const names = await readdir(dir).catch(() => []);
	const homes = await Promise.all(
		names.map(
			async (name) => parseLink(await readJsonFile(join(dir, name))).codexHome,
		),
	);
	return [
		...new Set(homes.filter((home): home is string => home !== undefined)),
	].sort();
}

// 古い記録を消す。失敗しても判定を変えないため、呼び出し側は結果を待たなくてよい。
export async function pruneRecords(
	homeDir: string,
	nowMs: number,
): Promise<void> {
	for (const dir of [
		sessionsDir(homeDir),
		processesDir(homeDir),
		processSessionsDir(homeDir),
	]) {
		const names = await readdir(dir).catch(() => []);
		await Promise.all(
			names.map(async (name) => {
				const path = join(dir, name);
				const info = await stat(path).catch(() => undefined);
				if (info && nowMs - info.mtimeMs > RECORD_KEEP_MS)
					await rm(path, { force: true }).catch(() => undefined);
			}),
		);
	}
}
