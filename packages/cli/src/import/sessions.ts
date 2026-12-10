import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { resolveRepository } from "@harnessforce/agent-core/vcs";
import type { SessionImport, SessionWorkLocation } from "@harnessforce/semconv";
import {
	CODEX_PARSER_VERSION,
	COMPRESSED_ROLLOUT,
	parseRollout,
	type RolloutSession,
} from "./rollout.js";
import {
	PARSER_VERSION,
	parseTranscript,
	type TranscriptSession,
} from "./transcript.js";
import { runtimeZstd, type ZstdRuntime } from "./zstd.js";

// correlation.md「session import」: 取り込まなかったsessionの理由別の件数。1つのsessionは最初に当たる1つで数える。
export type NotImported = {
	outOfRange: number;
	outsideGit: number;
	notConnected: number;
};

// repositoryを求められたsessionのうち、取り込まなかったものの件数。repositoryを求める前に外したsession（範囲の外、gitの外）は含めない。
export type RepositoryNotImported = {
	notConnected: number;
	// modelまたはtoken数を読めないsession（Codexだけ）。
	unextractable: number;
};

export type SessionScan = {
	sessions: SessionImport[];
	// 取り込むsessionのうち、開始時点と異なるbranchで作業したsessionの作業位置。順はsessionsと同じ。
	locations: SessionWorkLocation[];
	skippedLines: number;
	skippedFiles: number;
	notImported: NotImported;
	byRepository: ReadonlyMap<string, RepositoryNotImported>;
};

type Verdict =
	| { kind: "import"; repository: string }
	| { kind: "notConnected"; repository: string }
	| { kind: "outOfRange" | "outsideGit" };

function countFor(
	tally: Map<string, RepositoryNotImported>,
	repository: string,
	key: keyof RepositoryNotImported,
): void {
	const row = tally.get(repository) ?? { notConnected: 0, unextractable: 0 };
	tally.set(repository, { ...row, [key]: row[key] + 1 });
}

// 取り込まなかった理由を、全体の件数と、repositoryを求められたものはrepositoryごとの件数へ数える。
function countNotImported(
	verdict: Exclude<Verdict, { kind: "import" }>,
	notImported: NotImported,
	byRepository: Map<string, RepositoryNotImported>,
): void {
	notImported[verdict.kind] += 1;
	if (verdict.kind === "notConnected")
		countFor(byRepository, verdict.repository, "notConnected");
}

const noneNotImported = (): NotImported => ({
	outOfRange: 0,
	outsideGit: 0,
	notConnected: 0,
});

type ScanOptions = {
	// Claude Codeのconfigの基点の`projects`。
	projectsDir: string;
	// これより前に終わったsessionは取り込まない（session_import_days）。
	sinceMs: number;
	// Workspaceに接続済みのrepository（正規化した`<host>/<owner>/<name>`）。
	connected: ReadonlySet<string>;
	git: RunGit;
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

export function toSessionImport(
	session: TranscriptSession,
	repository: string,
): SessionImport {
	return {
		agent: "claude_code",
		source: "import",
		agent_session_id: session.sessionId,
		...(session.firstPromptId
			? { first_prompt_id: session.firstPromptId }
			: {}),
		repository,
		...(session.branch ? { branch: session.branch } : {}),
		started_at: session.startedAt,
		ended_at: session.endedAt,
		model: session.model,
		input_tokens: session.inputTokens,
		output_tokens: session.outputTokens,
		cache_read_tokens: session.cacheReadTokens,
		cache_write_tokens: session.cacheCreationTokens,
		tool_calls: session.toolCalls,
		parser_version: PARSER_VERSION,
	};
}

/**
 * correlation.md「sessionの作業位置」: transcriptの`user`と`assistant`の行のうち、`cwd`が開始時点の`cwd`の外へ出る前の行の
 * `gitBranch`（transcript.ts）を、sessionのrepositoryとの組にする。行の`cwd`からは
 * repositoryを求めない。取り込む時点ではworktreeを消していることがあり、求めた値が記録した時点の値と異なりうるためである。
 * 開始時点のbranch（登録が持つ値）だけで作業したsessionは、登録で結び付くため作業位置を作らない。
 */
function toWorkLocation(
	session: TranscriptSession,
	repository: string,
): SessionWorkLocation | undefined {
	if (session.branches.every((branch) => branch === session.branch))
		return undefined;
	return {
		agent: "claude_code",
		agent_session_id: session.sessionId,
		locations: session.branches.map((branch) => ({ repository, branch })),
	};
}

// 同じ入力からは同じ順で送り、途中で止まった後も同じsessionから続ける。
const sortedSessions = (sessions: ReadonlyMap<string, SessionImport>) =>
	[...sessions.values()].sort(
		(a, b) =>
			Date.parse(a.started_at) - Date.parse(b.started_at) ||
			(a.agent_session_id < b.agent_session_id
				? -1
				: a.agent_session_id > b.agent_session_id
					? 1
					: 0),
	);

export const cachedRepositoryOf = (git: RunGit) => {
	const repositories = new Map<string, Promise<string | undefined>>();
	return (cwd: string) => {
		const cached = repositories.get(cwd) ?? resolveRepository(cwd, git);
		repositories.set(cwd, cached);
		return cached;
	};
};

// 範囲、gitのrepository、接続済みの順に確かめ、最初に当たる理由で取り込まない。
async function judge(
	session: { endedAt: string; cwd?: string },
	options: { sinceMs: number; connected: ReadonlySet<string> },
	repositoryOf: (cwd: string) => Promise<string | undefined>,
): Promise<Verdict> {
	if (Date.parse(session.endedAt) < options.sinceMs)
		return { kind: "outOfRange" };
	const repository = session.cwd ? await repositoryOf(session.cwd) : undefined;
	if (repository === undefined) return { kind: "outsideGit" };
	return options.connected.has(repository)
		? { kind: "import", repository }
		: { kind: "notConnected", repository };
}

// correlation.md「session import」: 範囲内に終わり、cwdのrepositoryが接続済みのsessionだけを返す。
// gitのrepositoryの外のsessionと、一致しないsessionは返さない（端末から送らない）。
export async function scanSessions(options: ScanOptions): Promise<SessionScan> {
	const repositoryOf = cachedRepositoryOf(options.git);
	const sessions = new Map<string, SessionImport>();
	const locations = new Map<string, SessionWorkLocation>();
	const notImported = noneNotImported();
	const byRepository = new Map<string, RepositoryNotImported>();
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
		const verdict = await judge(session, options, repositoryOf);
		if (verdict.kind !== "import")
			countNotImported(verdict, notImported, byRepository);
		else if (!sessions.has(session.sessionId)) {
			sessions.set(
				session.sessionId,
				toSessionImport(session, verdict.repository),
			);
			const location = toWorkLocation(session, verdict.repository);
			if (location) locations.set(session.sessionId, location);
		}
	}
	const sorted = sortedSessions(sessions);
	return {
		sessions: sorted,
		locations: sorted.flatMap((s) => locations.get(s.agent_session_id) ?? []),
		skippedLines,
		skippedFiles,
		notImported,
		byRepository,
	};
}

export type CodexScan = SessionScan & {
	// modelまたはtoken数を読めないsession（範囲とrepositoryの判定を通ったものだけ）。
	unextractable: number;
	// zstdを展開できない場合の、範囲内の圧縮されたrollout（`.jsonl.zst`）。中は読まない。
	compressed: number;
};

type CodexScanOptions = {
	// Codexの記録の基点（`~/.codex`）。この下の`sessions/YYYY/MM/DD`を読む。
	codexDir: string;
	sinceMs: number;
	connected: ReadonlySet<string>;
	git: RunGit;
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
): SessionImport {
	return {
		agent: "codex",
		source: "import",
		agent_session_id: session.sessionId,
		repository,
		...(session.branch ? { branch: session.branch } : {}),
		...(session.commit ? { commit: session.commit } : {}),
		started_at: session.startedAt,
		ended_at: session.endedAt,
		model: session.model,
		input_tokens: session.inputTokens,
		output_tokens: session.outputTokens,
		// rolloutはcache writeを記録しないため、cache_write_tokensは省略する。
		cache_read_tokens: session.cacheReadTokens,
		// rolloutには呼び出しの成否がすべての種類について保存されないため、failuresは省略する。
		tool_calls: session.toolCalls.map(({ tool, calls }) => ({ tool, calls })),
		parser_version: CODEX_PARSER_VERSION,
	};
}

// correlation.md「Codexのrollout」: 範囲内に終わり、cwdのrepositoryが接続済みのsessionだけを返す。
export async function scanCodexSessions(
	options: CodexScanOptions,
): Promise<CodexScan> {
	const repositoryOf = cachedRepositoryOf(options.git);
	const zstd = options.zstd ?? runtimeZstd;
	const { files, compressed } = await listRollouts(
		join(options.codexDir, "sessions"),
		localDayKey(options.sinceMs),
		zstd.decompress !== undefined,
	);
	const sessions = new Map<string, SessionImport>();
	const notImported = noneNotImported();
	const byRepository = new Map<string, RepositoryNotImported>();
	let skippedLines = 0;
	let skippedFiles = 0;
	let unextractable = 0;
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
			const verdict = await judge(result, options, repositoryOf);
			if (verdict.kind === "import") {
				unextractable += 1;
				countFor(byRepository, verdict.repository, "unextractable");
			} else countNotImported(verdict, notImported, byRepository);
			continue;
		}
		if (result.kind !== "session") continue;
		const { session } = result;
		const verdict = await judge(session, options, repositoryOf);
		if (verdict.kind !== "import")
			countNotImported(verdict, notImported, byRepository);
		else if (!sessions.has(session.sessionId))
			sessions.set(
				session.sessionId,
				toCodexSessionImport(session, verdict.repository),
			);
	}
	// correlation.md「sessionの作業位置」: rolloutはbranchをsessionの開始時点の1つだけ持つため、作業位置を作らない。
	return {
		sessions: sortedSessions(sessions),
		locations: [],
		skippedLines,
		skippedFiles,
		notImported,
		byRepository,
		unextractable,
		compressed,
	};
}
