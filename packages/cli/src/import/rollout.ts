import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline, type Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isObject } from "@harnessforce/agent-core/object";
import {
	commitSummaries,
	type EvidenceRow,
	EvidenceRows,
} from "@harnessforce/agent-core/transcript-evidence";
import {
	isToken,
	MAX_MODEL,
	MAX_TOOL_NAME,
	toInstantMs,
	tokens,
} from "../top/session.js";
import { runtimeZstd, type ZstdRuntime } from "./zstd.js";

export const COMPRESSED_ROLLOUT = ".jsonl.zst";

// correlation.md「Codexのrollout」の取り出し方を変えたらこのversionを上げ、送るsessionにparser_versionとして付ける。
export const CODEX_PARSER_VERSION = "1.1.0";

const DETACHED = "HEAD";
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// local_shell_callは名前の項目を持たないため、この規則が定める名前を使う。
const SHELL = "shell";
const NAMED_CALLS = new Set(["function_call", "custom_tool_call"]);

// 1つのmodelの応答のtoken数の合計。rolloutはcache writeを記録しないため持たない。
type RolloutModelUsage = {
	model: string;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
};

// 取り出すのは送る項目の元になる値だけで、指示、応答、toolの入力と出力の本文は読んでも持たない。
// shellの実行の出力からは`git commit`の要約の行だけを読む。
export type RolloutSession = {
	sessionId: string;
	cwd?: string;
	branch?: string;
	commit?: string;
	startedAt: string;
	endedAt: string;
	model: string;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	// modelごとのtoken数。応答ごとのtoken数のmodelを決められないsessionでは無い。
	models?: RolloutModelUsage[];
	// 行の順の作業の証拠（開始のcwdとbranch、shellの実行のcwdと`git commit`の要約の行）。
	evidence: EvidenceRow[];
	toolCalls: { tool: string; calls: number }[];
};

export type RolloutResult =
	| { kind: "session"; session: RolloutSession; skippedLines: number }
	// token_countもturn_contextも持たない（応答の前に終わった）session。表示しない。
	| { kind: "incomplete"; skippedLines: number }
	// modelまたはtotal_token_usageを取り出せないsession。件数を表示する。
	// 範囲とrepositoryの判定に使うため、終了の時刻とcwdを持つ。
	| {
			kind: "unextractable";
			skippedLines: number;
			endedAt: string;
			cwd?: string;
	  }
	| { kind: "unreadable"; skippedLines: number };

export type Row = Record<string, unknown>;

// codex-rollout.md「shellの実行の結果と`git commit`の要約の行」: CommandExecutionのcwdは`file:///<path>`のURLで書かれる。
// pathで書かれたものはそのまま使い、pathにできないURLの行は読まない。
function commandCwd(value: string): string | undefined {
	if (!value.startsWith("file:")) return value;
	try {
		return fileURLToPath(value);
	} catch {
		return undefined;
	}
}

class Accumulator {
	sessionId: string | undefined;
	private cwd: string | undefined;
	private branch: string | undefined;
	private commit: string | undefined;
	private firstMs = Number.POSITIVE_INFINITY;
	private lastMs = Number.NEGATIVE_INFINITY;
	private input: number | undefined;
	private output: number | undefined;
	private cacheRead = 0;
	private sawResponse = false;
	// modelごとの数と、最後に現れた順（同数なら最後に現れたmodelを選ぶ）。
	private readonly models = new Map<string, { count: number; last: number }>();
	private turnIndex = 0;
	private readonly tools = new Map<string, number>();
	private readonly evidence = new EvidenceRows();
	// turnごとのmodelと、応答ごとのtoken数（turn）。
	private readonly turnModels = new Map<string, string>();
	private readonly responses: { turnId: string | undefined; usage: Row }[] = [];

	add(row: Row): void {
		const ms = toInstantMs(row.timestamp);
		if (ms !== undefined) {
			this.firstMs = Math.min(this.firstMs, ms);
			this.lastMs = Math.max(this.lastMs, ms);
		}
		const payload = isObject(row.payload) ? row.payload : undefined;
		if (!payload) return;
		switch (row.type) {
			case "session_meta":
				this.addMeta(payload, ms);
				break;
			case "turn_context":
				this.addTurn(payload);
				break;
			case "response_item":
				this.addCall(payload);
				break;
			case "event_msg":
				if (payload.type === "token_count") this.addTokenCount(payload);
				if (payload.type === "item_completed" && ms !== undefined)
					this.addCommandCommits(payload, ms);
				break;
			case "token_usage_record":
				if (isObject(payload.usage))
					this.responses.push({
						turnId:
							typeof payload.turn_id === "string" ? payload.turn_id : undefined,
						usage: payload.usage,
					});
				break;
		}
	}

	private addMeta(payload: Row, ms: number | undefined): void {
		if (this.sessionId !== undefined || !isToken(payload.id, 256)) return;
		this.sessionId = payload.id;
		if (typeof payload.cwd === "string") this.cwd = payload.cwd;
		const git = isObject(payload.git) ? payload.git : {};
		if (isToken(git.branch, 256) && git.branch !== DETACHED)
			this.branch = git.branch;
		if (typeof git.commit_hash === "string" && COMMIT_SHA.test(git.commit_hash))
			this.commit = git.commit_hash;
		// rolloutはbranchを開始時点の値として1回だけ持つ（codex-rollout.md「branchの記録」）。
		if (this.cwd !== undefined && ms !== undefined)
			this.evidence.addLocation(this.cwd, ms, this.branch);
	}

	// session-scope.md「commit」のimport: shellの実行の出力から`git commit`の要約の行だけを読む。拒否された実行は読まない。
	private addCommandCommits(payload: Row, ms: number): void {
		const item = isObject(payload.item) ? payload.item : undefined;
		if (
			item?.type !== "CommandExecution" ||
			item.status === "declined" ||
			typeof item.cwd !== "string" ||
			typeof item.aggregated_output !== "string"
		)
			return;
		const cwd = commandCwd(item.cwd);
		if (cwd === undefined) return;
		for (const commit of commitSummaries(item.aggregated_output))
			this.evidence.addCommit(cwd, ms, commit);
	}

	private addTurn(payload: Row): void {
		this.sawResponse = true;
		if (!isToken(payload.model, MAX_MODEL)) return;
		if (typeof payload.turn_id === "string")
			this.turnModels.set(payload.turn_id, payload.model);
		this.turnIndex += 1;
		const known = this.models.get(payload.model);
		this.models.set(payload.model, {
			count: (known?.count ?? 0) + 1,
			last: this.turnIndex,
		});
	}

	private addCall(payload: Row): void {
		const name =
			payload.type === "local_shell_call"
				? SHELL
				: NAMED_CALLS.has(String(payload.type)) &&
						isToken(payload.name, MAX_TOOL_NAME)
					? payload.name
					: undefined;
		if (name !== undefined)
			this.tools.set(name, (this.tools.get(name) ?? 0) + 1);
	}

	private addTokenCount(payload: Row): void {
		this.sawResponse = true;
		if (!isObject(payload.info) || !isObject(payload.info.total_token_usage))
			return;
		const total = payload.info.total_token_usage;
		const input = tokens(total.input_tokens);
		const output = tokens(total.output_tokens);
		if (input === undefined || output === undefined) return;
		// 入力はcache readを含むため引く。cache writeは含まれないものとして引かず、reasoningは足さない。
		this.cacheRead = tokens(total.cached_input_tokens) ?? 0;
		this.input = Math.max(0, input - this.cacheRead);
		this.output = output;
	}

	/**
	 * 応答ごとのtoken数（`token_usage_record`）を、同じturnの`turn_context`のmodelごとに足す。応答の記録が無い版のrolloutでは、
	 * modelが1つだけならsessionの合計をそのmodelのものとし、2つ以上ならmodelごとに分けられないため返さない。
	 */
	private modelUsages(
		model: string,
		total: { input: number; output: number },
	): RolloutModelUsage[] | undefined {
		if (this.responses.length === 0)
			return this.models.size === 1
				? [
						{
							model,
							inputTokens: total.input,
							outputTokens: total.output,
							cacheReadTokens: this.cacheRead,
						},
					]
				: undefined;
		const byModel = new Map<string, RolloutModelUsage>();
		for (const { turnId, usage } of this.responses) {
			const turnModel =
				turnId === undefined ? undefined : this.turnModels.get(turnId);
			const input = tokens(usage.input_tokens);
			const output = tokens(usage.output_tokens);
			if (
				turnModel === undefined ||
				input === undefined ||
				output === undefined
			)
				return undefined;
			const cached = tokens(usage.cached_input_tokens) ?? 0;
			const known = byModel.get(turnModel);
			byModel.set(turnModel, {
				model: turnModel,
				inputTokens: (known?.inputTokens ?? 0) + Math.max(0, input - cached),
				outputTokens: (known?.outputTokens ?? 0) + output,
				cacheReadTokens: (known?.cacheReadTokens ?? 0) + cached,
			});
		}
		return [...byModel.values()];
	}

	result(skippedLines: number): RolloutResult {
		if (this.sessionId === undefined || !Number.isFinite(this.firstMs))
			return { kind: "unreadable", skippedLines };
		if (!this.sawResponse) return { kind: "incomplete", skippedLines };
		const [model] = [...this.models].sort(
			([, a], [, b]) => b.count - a.count || b.last - a.last,
		)[0] ?? [undefined];
		if (
			model === undefined ||
			this.input === undefined ||
			this.output === undefined
		)
			return {
				kind: "unextractable",
				skippedLines,
				endedAt: new Date(this.lastMs).toISOString(),
				...(this.cwd ? { cwd: this.cwd } : {}),
			};
		const models = this.modelUsages(model, {
			input: this.input,
			output: this.output,
		});
		return {
			kind: "session",
			skippedLines,
			session: {
				sessionId: this.sessionId,
				...(this.cwd ? { cwd: this.cwd } : {}),
				...(this.branch ? { branch: this.branch } : {}),
				...(this.commit ? { commit: this.commit } : {}),
				startedAt: new Date(this.firstMs).toISOString(),
				endedAt: new Date(this.lastMs).toISOString(),
				model,
				inputTokens: this.input,
				outputTokens: this.output,
				cacheReadTokens: this.cacheRead,
				...(models ? { models } : {}),
				evidence: this.evidence.rows,
				toolCalls: [...this.tools]
					.map(([tool, calls]) => ({ tool, calls }))
					.sort((a, b) => (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0)),
			},
		};
	}
}

function openRollout(path: string, zstd: ZstdRuntime): Readable {
	if (!path.endsWith(COMPRESSED_ROLLOUT)) {
		return createReadStream(path, { encoding: "utf8" });
	}
	if (!zstd.decompress) throw new Error("zstd is not available");
	// pipelineは読み込みと展開のどちらの失敗も、readlineが読む側のstreamへ伝える。
	const decompressed = pipeline(
		createReadStream(path),
		zstd.decompress(),
		() => {},
	);
	return decompressed.setEncoding("utf8");
}

// JSONのobjectでない行は読み飛ばして数える。知らない`type`の行は数えない。
// `observe`は読めた行を順に受け取る（harnessforce insightsが同じ読み込みで分析に使う行を集める）。
// `.jsonl.zst`はzstdを展開して同じ規則で読み、展開できなければ開けないfileとする。
export async function parseRollout(
	path: string,
	observe?: (row: Row) => void,
	zstd: ZstdRuntime = runtimeZstd,
): Promise<RolloutResult> {
	const accumulator = new Accumulator();
	let skippedLines = 0;
	try {
		const lines = createInterface({
			input: openRollout(path, zstd),
			crlfDelay: Number.POSITIVE_INFINITY,
		});
		for await (const text of lines) {
			if (text.trim() === "") continue;
			let value: unknown;
			try {
				value = JSON.parse(text);
			} catch {
				skippedLines += 1;
				continue;
			}
			if (!isObject(value)) skippedLines += 1;
			else {
				accumulator.add(value);
				observe?.(value);
			}
		}
	} catch {
		return { kind: "unreadable", skippedLines };
	}
	return accumulator.result(skippedLines);
}
