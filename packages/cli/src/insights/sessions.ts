import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import {
	parseTranscriptEvents,
	parseTranscriptUsage,
	type TranscriptEvent,
	type TranscriptSession,
	type TranscriptUsage,
} from "@harnessforce/agent-core/transcript";
import type { RolloutSession } from "../import/rollout.js";
import {
	cachedRepositoryOf,
	listRollouts,
	listTranscripts,
} from "../import/sessions.js";
import { runtimeZstd, type ZstdRuntime } from "../import/zstd.js";
import { parseRolloutEvents, type RolloutUsage } from "./codex-rollout.js";
import { countToolStops } from "./tool-stops.js";
import {
	type ClaudeSessionUsage,
	type SessionUsage,
	summarizeCodexUsage,
	summarizeUsage,
} from "./usage.js";

type CommonSession = {
	// 記録のfile（Codexではrolloutのfile）の絶対path。
	transcriptPath: string;
	// 正規化した`<host>/<owner>/<name>`。gitのrepositoryの外やremoteの無いcwdはnull。
	repository: string | null;
	usage: SessionUsage;
	lines: number;
	skippedLines: number;
};

export type ClaudeInsightsSession = CommonSession & {
	agent: "claude_code";
	session: TranscriptSession;
	events: TranscriptEvent[];
	usage: ClaudeSessionUsage;
};

// subagentのthreadは分析せず、親のsessionのsubagent_modelsと送信の前の取り込みにだけ使う。
type CodexSubagentThread = {
	session: RolloutSession;
	repository: string | null;
};

export type CodexInsightsSession = CommonSession & {
	agent: "codex";
	session: RolloutSession;
	// `history_mode`が`paginated`でないrolloutはnull。
	events: TranscriptEvent[] | null;
	subagents: CodexSubagentThread[];
};

export type InsightsSession = ClaudeInsightsSession | CodexInsightsSession;

type ReadOptions = {
	projectsDir: string;
	// これより前に最後に書かれたfileは読まない（開始もそれより前にある）。undefinedならすべて読む。
	modifiedSinceMs: number | undefined;
	git: RunGit;
};

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// cwdの無いsessionと、gitのrepositoryの外やremoteの無いcwdはnull。
const repositoryResolver = (git: RunGit) => {
	const repositoryOf = cachedRepositoryOf(git);
	return async (cwd: string | undefined) =>
		cwd ? ((await repositoryOf(cwd)) ?? null) : null;
};

// 開始時刻の順。同時刻はsession IDの順。
export const byStart = (a: InsightsSession, b: InsightsSession) =>
	Date.parse(a.session.startedAt) - Date.parse(b.session.startedAt) ||
	byCodeUnit(a.session.sessionId, b.session.sessionId);

async function isModifiedBefore(
	file: string,
	sinceMs: number | undefined,
): Promise<boolean> {
	if (sinceMs === undefined) return false;
	const modifiedMs = (await stat(file).catch(() => undefined))?.mtimeMs;
	return modifiedMs !== undefined && modifiedMs < sinceMs;
}

// improvement-loop.md「端末だけの値」: subagentの記録は本体の`<session>.jsonl`の隣の`<session>/subagents/*.jsonl`。
// directoryが無ければsubagentは無い。directoryかfileを読めなければnull（0と区別する）。
async function readSubagentUsages(
	transcriptPath: string,
): Promise<TranscriptUsage[] | null> {
	const dir = join(
		dirname(transcriptPath),
		basename(transcriptPath, ".jsonl"),
		"subagents",
	);
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
	}
	const usages: TranscriptUsage[] = [];
	for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
		const usage = await parseTranscriptUsage(join(dir, name));
		if (usage === undefined) return null;
		usages.push(usage);
	}
	return usages;
}

// improvement-loop.md「読むもの」: harnessforce importと同じ場所と読み込み処理でsessionを読む。
// 同じsession IDのfileが複数あれば、path順で最初のfileを使う。
export async function readInsightsSessions(
	options: ReadOptions,
): Promise<ClaudeInsightsSession[]> {
	const repositoryOf = repositoryResolver(options.git);
	const sessions = new Map<string, ClaudeInsightsSession>();
	const files = (await listTranscripts(options.projectsDir)).sort(byCodeUnit);
	for (const file of files) {
		if (await isModifiedBefore(file, options.modifiedSinceMs)) continue;
		const result = await parseTranscriptEvents(file);
		if (result.kind !== "session") continue;
		const { session } = result;
		if (sessions.has(session.sessionId)) continue;
		sessions.set(session.sessionId, {
			agent: "claude_code",
			session,
			events: result.events,
			transcriptPath: file,
			repository: await repositoryOf(session.cwd),
			usage: summarizeUsage(
				result.usage,
				await readSubagentUsages(file),
				countToolStops(result.events),
			),
			lines: result.lines,
			skippedLines: result.skippedLines,
		});
	}
	return [...sessions.values()].sort(byStart);
}

type CodexReadOptions = {
	// Codexの記録の基点（`~/.codex`）。
	codexDir: string;
	modifiedSinceMs: number | undefined;
	git: RunGit;
	// testがzstdを展開できないNode.jsを再現するためのもの。省けば実行中のNode.jsを使う。
	zstd?: ZstdRuntime;
};

type ReadRollout = Awaited<ReturnType<typeof parseRolloutEvents>> & {
	path: string;
};

// improvement-loop.md「Codexのsession」: harnessforce importと同じfileを同じ読み込みで読む。
// subagentのthread（session_metaのsourceがsubagent）は分析せず、親のsessionに付ける。
// 同じsession IDのfileが複数あれば、path順で最初のfileを使う。
export async function readCodexInsightsSessions(
	options: CodexReadOptions,
): Promise<CodexInsightsSession[]> {
	const repositoryOf = repositoryResolver(options.git);
	const zstd = options.zstd ?? runtimeZstd;
	const { files } = await listRollouts(
		join(options.codexDir, "sessions"),
		0,
		zstd.decompress !== undefined,
	);
	const mains = new Map<string, ReadRollout & { session: RolloutSession }>();
	// 親のthread IDごとの、subagentのthreadのusageと、取り込めるthread。
	const subagents = new Map<
		string,
		{ usages: RolloutUsage[]; threads: CodexSubagentThread[] }
	>();
	for (const path of files.sort(byCodeUnit)) {
		if (await isModifiedBefore(path, options.modifiedSinceMs)) continue;
		const read = { ...(await parseRolloutEvents(path, zstd)), path };
		const { result, parentThreadId } = read;
		if (parentThreadId !== undefined) {
			if (result.kind === "unreadable") continue;
			const known = subagents.get(parentThreadId) ?? {
				usages: [],
				threads: [],
			};
			subagents.set(parentThreadId, {
				usages: [...known.usages, read.usage],
				threads:
					result.kind === "session"
						? [
								...known.threads,
								{
									session: result.session,
									repository: await repositoryOf(result.session.cwd),
								},
							]
						: known.threads,
			});
			continue;
		}
		if (result.kind !== "session" || mains.has(result.session.sessionId))
			continue;
		mains.set(result.session.sessionId, { ...read, session: result.session });
	}
	const sessions: CodexInsightsSession[] = [];
	for (const [id, main] of mains)
		sessions.push({
			agent: "codex",
			session: main.session,
			events: main.events,
			subagents: subagents.get(id)?.threads ?? [],
			transcriptPath: main.path,
			repository: await repositoryOf(main.session.cwd),
			usage: summarizeCodexUsage(
				main.usage,
				subagents.get(id)?.usages ?? [],
				main.toolFailures,
			),
			lines: main.lines,
			skippedLines: main.result.skippedLines,
		});
	return sessions.sort(byStart);
}
