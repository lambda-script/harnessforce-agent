import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import {
	PARSER_VERSION,
	parseTranscript,
	type TranscriptSession,
} from "@harnessforce/agent-core/transcript";
import type { EvidenceRow } from "@harnessforce/agent-core/transcript-evidence";
import { resolveRepository } from "@harnessforce/agent-core/vcs";
import {
	MAX_IMPORT_MODELS,
	type ModelTokens,
	type SessionImport,
} from "@harnessforce/semconv";
import type { Agent } from "../allow/choices.js";
import type { Decision } from "../allow/decide.js";
import type { Identified } from "../allow/state.js";
import {
	type Attribution,
	attributeSession,
	type Locator,
	type WorkspaceEvidence,
} from "./attribution.js";
import {
	CODEX_PARSER_VERSION,
	COMPRESSED_ROLLOUT,
	parseRollout,
	type RolloutSession,
} from "./rollout.js";
import { runtimeZstd, type ZstdRuntime } from "./zstd.js";

// correlation.md「session import」: 取り込まなかったsessionの理由別の件数。1つのsessionは最初に当たる1つで数える。
// notSentは、repositoryを求められたが、帰属先を決められなかったsession（同意済みのrepositoryで作業の証拠を持たない）。
type NotImported = {
	outOfRange: number;
	outsideGit: number;
	notSent: number;
};

/** 範囲とgitの判定を通ったsessionの、帰属先と作業の証拠。 */
export type PlannedSession = {
	agent: Agent;
	sessionId: string;
	startedAt: string;
	endedAt: string;
	attribution: Attribution | undefined;
	// 帰属先へ送るsession importの要素。帰属先が無ければ無い。
	item: SessionImport | undefined;
	evidence: Map<string, WorkspaceEvidence>;
	touched: Map<string, Decision>;
};

// modelまたはtoken数を読めないCodexのsessionの、開始時のrepositoryとその判定。
export type Unextractable = { repository: string; decision: Decision };

export type SessionScan = {
	sessions: PlannedSession[];
	skippedLines: number;
	skippedFiles: number;
	notImported: NotImported;
};

const noneNotImported = (): NotImported => ({
	outOfRange: 0,
	outsideGit: 0,
	notSent: 0,
});

type ScanOptions = {
	// Claude Codeのconfigの基点の`projects`。
	projectsDir: string;
	// これより前に終わったsessionは取り込まない（session_import_days）。
	sinceMs: number;
	locator: Locator;
	// hookと同じ判定の関数。agentごとに決める。
	decide: (located: Identified) => Decision;
};

const readDir = (dir: string): Promise<Dirent[]> =>
	readdir(dir, { withFileTypes: true }).catch(() => []);

// claude-code.mdに記載された`<project>/<session>.jsonl`だけを読む。subagentなどの他の階層は読まない。
export async function listTranscripts(projectsDir: string): Promise<string[]> {
	const projects = (await readDir(projectsDir)).filter((entry) =>
		entry.isDirectory(),
	);
	const files = await Promise.all(
		projects.map(async (project) => {
			const dir = join(projectsDir, project.name);
			return (await readDir(dir))
				.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
				.map((entry) => join(dir, entry.name));
		}),
	);
	return files.flat();
}

const claudeModels = (session: TranscriptSession): ModelTokens[] | undefined =>
	session.models.length > 0 && session.models.length <= MAX_IMPORT_MODELS
		? session.models.map((m) => ({
				model: m.model,
				input_tokens: m.inputTokens,
				output_tokens: m.outputTokens,
				cache_read_tokens: m.cacheReadTokens,
				cache_write_tokens: m.cacheCreationTokens,
			}))
		: undefined;

/** 開始時のrepositoryのsession importの要素。帰属先が別のrepositoryなら、`attribution`でrepositoryとbranchを置き換える。 */
export function toSessionImport(
	session: TranscriptSession,
	repository: string,
	attribution?: Attribution,
): SessionImport {
	const branch =
		attribution && !attribution.isStart ? attribution.branch : session.branch;
	const models = claudeModels(session);
	return {
		agent: "claude_code",
		source: "import",
		agent_session_id: session.sessionId,
		...(session.firstPromptId
			? { first_prompt_id: session.firstPromptId }
			: {}),
		repository,
		...(branch ? { branch } : {}),
		started_at: session.startedAt,
		ended_at: session.endedAt,
		model: session.model,
		input_tokens: session.inputTokens,
		output_tokens: session.outputTokens,
		cache_read_tokens: session.cacheReadTokens,
		cache_write_tokens: session.cacheCreationTokens,
		...(models ? { models } : {}),
		tool_calls: session.toolCalls,
		parser_version: PARSER_VERSION,
	};
}

// 同じ入力からは同じ順で送り、途中で止まった後も同じsessionから続ける。
const sortedSessions = (sessions: ReadonlyMap<string, PlannedSession>) =>
	[...sessions.values()].sort(
		(a, b) =>
			Date.parse(a.startedAt) - Date.parse(b.startedAt) ||
			(a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
	);

export const cachedRepositoryOf = (git: RunGit) => {
	const repositories = new Map<string, Promise<string | undefined>>();
	return (cwd: string) => {
		const cached = repositories.get(cwd) ?? resolveRepository(cwd, git);
		repositories.set(cwd, cached);
		return cached;
	};
};

type Planned =
	{ kind: "planned"; session: PlannedSession } | { kind: "outsideGit" };

// session-scope.md「import」: 記録の行の順に作業の証拠を辿り、帰属先と、Workspaceごとの作業の証拠を決める。
async function plan(
	agent: Agent,
	session: {
		sessionId: string;
		startedAt: string;
		endedAt: string;
		cwd?: string;
		evidence: readonly EvidenceRow[];
	},
	options: { locator: Locator; decide: (located: Identified) => Decision },
	toItem: (attribution: Attribution) => SessionImport,
): Promise<Planned> {
	const attributed = await attributeSession({
		startCwd: session.cwd ?? session.evidence[0]?.cwd,
		evidence: session.evidence,
		locator: options.locator,
		decide: options.decide,
	});
	if (!attributed.isInRepository) return { kind: "outsideGit" };
	const { attribution } = attributed;
	return {
		kind: "planned",
		session: {
			agent,
			sessionId: session.sessionId,
			startedAt: session.startedAt,
			endedAt: session.endedAt,
			attribution,
			item: attribution ? toItem(attribution) : undefined,
			evidence: attributed.evidence,
			touched: attributed.touched,
		},
	};
}

// correlation.md「session import」: 範囲内に終わったsessionを、帰属先と作業の証拠とともに返す。
// gitのrepositoryを1つも求められないsessionは返さない（端末から送らない）。
export async function scanSessions(options: ScanOptions): Promise<SessionScan> {
	const sessions = new Map<string, PlannedSession>();
	const notImported = noneNotImported();
	let skippedLines = 0;
	let skippedFiles = 0;
	for (const file of await listTranscripts(options.projectsDir)) {
		// 最後に書かれた時刻が範囲より前なら、最後の記録も範囲より前にある。
		const modifiedMs = (await stat(file).catch(() => undefined))?.mtimeMs;
		if (modifiedMs !== undefined && modifiedMs < options.sinceMs) {
			notImported.outOfRange += 1;
			continue;
		}
		const result = await parseTranscript(file);
		skippedLines += result.skippedLines;
		if (result.kind === "unreadable") skippedFiles += 1;
		if (result.kind !== "session") continue;
		const { session } = result;
		if (sessions.has(session.sessionId)) continue;
		if (Date.parse(session.endedAt) < options.sinceMs) {
			notImported.outOfRange += 1;
			continue;
		}
		const planned = await plan("claude_code", session, options, (a) =>
			toSessionImport(session, a.repository, a),
		);
		if (planned.kind === "outsideGit") notImported.outsideGit += 1;
		else {
			if (!planned.session.attribution) notImported.notSent += 1;
			sessions.set(session.sessionId, planned.session);
		}
	}
	return {
		sessions: sortedSessions(sessions),
		skippedLines,
		skippedFiles,
		notImported,
	};
}

export type CodexScan = SessionScan & {
	// modelまたはtoken数を読めないsession（範囲の判定を通り、開始時のrepositoryを求められたもの）。
	unextractable: Unextractable[];
	// zstdを展開できない場合の、範囲内の圧縮されたrollout（`.jsonl.zst`）。中は読まない。
	compressed: number;
};

type CodexScanOptions = Omit<ScanOptions, "projectsDir"> & {
	// Codexの記録の基点（`~/.codex`）。この下の`sessions/YYYY/MM/DD`を読む。
	codexDir: string;
	zstd?: ZstdRuntime;
};

const numericName = (name: string, length: number) =>
	name.length === length && /^\d+$/.test(name) ? Number(name) : undefined;

const subdirectories = async (dir: string) =>
	(await readDir(dir)).filter((entry) => entry.isDirectory());

// correlation.md「Codexのrollout」: `sessions/YYYY/MM/DD/rollout-*.jsonl`と、zstdを展開できれば`.jsonl.zst`を読む。
// 展開できなければ`.jsonl.zst`は数えるだけにする。同じ名前の`.jsonl`がある`.jsonl.zst`は、Codexと同じく読まず数えない。
export async function listRollouts(
	sessionsDir: string,
	sinceDay: number,
	readCompressed = runtimeZstd.decompress !== undefined,
) {
	const files: string[] = [];
	let compressed = 0;
	for (const year of await subdirectories(sessionsDir)) {
		for (const month of await subdirectories(join(sessionsDir, year.name))) {
			for (const day of await subdirectories(
				join(sessionsDir, year.name, month.name),
			)) {
				const dir = join(sessionsDir, year.name, month.name, day.name);
				const y = numericName(year.name, 4);
				const m = numericName(month.name, 2);
				const d = numericName(day.name, 2);
				const dayKey =
					y === undefined || m === undefined || d === undefined
						? undefined
						: y * 10_000 + m * 100 + d;
				const rollouts = (await readDir(dir)).filter(
					(entry) => entry.isFile() && entry.name.startsWith("rollout-"),
				);
				const plainNames = new Set(
					rollouts
						.map((entry) => entry.name)
						.filter((name) => name.endsWith(".jsonl")),
				);
				for (const { name } of rollouts) {
					if (plainNames.has(name)) {
						files.push(join(dir, name));
						continue;
					}
					if (!name.endsWith(COMPRESSED_ROLLOUT)) continue;
					if (plainNames.has(name.slice(0, -".zst".length))) continue;
					if (readCompressed) files.push(join(dir, name));
					else if (dayKey !== undefined && dayKey >= sinceDay) compressed += 1;
				}
			}
		}
	}
	return { files, compressed };
}

// 端末のtimezoneの暦日をYYYYMMDDの整数にする。
const localDayKey = (ms: number) => {
	const date = new Date(ms);
	return (
		date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate()
	);
};

export function toCodexSessionImport(
	session: RolloutSession,
	repository: string,
	attribution?: Attribution,
): SessionImport {
	const isStart = !attribution || attribution.isStart;
	const branch = isStart ? session.branch : attribution.branch;
	const models =
		session.models &&
		session.models.length > 0 &&
		session.models.length <= MAX_IMPORT_MODELS
			? session.models.map((m) => ({
					model: m.model,
					input_tokens: m.inputTokens,
					output_tokens: m.outputTokens,
					cache_read_tokens: m.cacheReadTokens,
				}))
			: undefined;
	return {
		agent: "codex",
		source: "import",
		agent_session_id: session.sessionId,
		repository,
		...(branch ? { branch } : {}),
		// 開始時点のcommitは、開始時のrepositoryが帰属先の場合だけ登録の値になる。
		...(isStart && session.commit ? { commit: session.commit } : {}),
		started_at: session.startedAt,
		ended_at: session.endedAt,
		model: session.model,
		input_tokens: session.inputTokens,
		output_tokens: session.outputTokens,
		// rolloutはcache writeを記録しないため、cache_write_tokensは省略する。
		cache_read_tokens: session.cacheReadTokens,
		...(models ? { models } : {}),
		// rolloutには呼び出しの成否がすべての種類について保存されないため、failuresは省略する。
		tool_calls: session.toolCalls.map(({ tool, calls }) => ({ tool, calls })),
		parser_version: CODEX_PARSER_VERSION,
	};
}

// correlation.md「Codexのrollout」: 範囲内に終わったsessionを、帰属先と作業の証拠とともに返す。
export async function scanCodexSessions(
	options: CodexScanOptions,
): Promise<CodexScan> {
	const zstd = options.zstd ?? runtimeZstd;
	const { files, compressed } = await listRollouts(
		join(options.codexDir, "sessions"),
		localDayKey(options.sinceMs),
		zstd.decompress !== undefined,
	);
	const sessions = new Map<string, PlannedSession>();
	const notImported = noneNotImported();
	const unextractable: Unextractable[] = [];
	let skippedLines = 0;
	let skippedFiles = 0;
	for (const file of files) {
		const modifiedMs = (await stat(file).catch(() => undefined))?.mtimeMs;
		if (modifiedMs !== undefined && modifiedMs < options.sinceMs) {
			notImported.outOfRange += 1;
			continue;
		}
		const result = await parseRollout(file, undefined, zstd);
		skippedLines += result.skippedLines;
		if (result.kind === "unreadable") skippedFiles += 1;
		if (result.kind === "unextractable") {
			if (Date.parse(result.endedAt) < options.sinceMs) {
				notImported.outOfRange += 1;
				continue;
			}
			// 費用を数えられないため、開始時のrepositoryだけで数える。
			const located =
				result.cwd === undefined
					? undefined
					: await options.locator.locate(result.cwd);
			if (!located) {
				notImported.outsideGit += 1;
				continue;
			}
			const decision = options.decide(located);
			if (decision.result !== "send") notImported.notSent += 1;
			unextractable.push({ repository: located.repository, decision });
			continue;
		}
		if (result.kind !== "session") continue;
		const { session } = result;
		if (sessions.has(session.sessionId)) continue;
		if (Date.parse(session.endedAt) < options.sinceMs) {
			notImported.outOfRange += 1;
			continue;
		}
		const planned = await plan("codex", session, options, (a) =>
			toCodexSessionImport(session, a.repository, a),
		);
		if (planned.kind === "outsideGit") notImported.outsideGit += 1;
		else {
			if (!planned.session.attribution) notImported.notSent += 1;
			sessions.set(session.sessionId, planned.session);
		}
	}
	return {
		sessions: sortedSessions(sessions),
		skippedLines,
		skippedFiles,
		notImported,
		unextractable,
		compressed,
	};
}
