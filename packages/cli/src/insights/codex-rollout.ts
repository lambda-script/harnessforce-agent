import { isObject } from "@harnessforce/agent-core/object";
import {
	MAX_OUTPUT_LENGTH,
	type TranscriptEvent,
} from "@harnessforce/agent-core/transcript";
import {
	parseRollout,
	type RolloutResult,
	type Row,
} from "../import/rollout.js";
import type { ZstdRuntime } from "../import/zstd.js";
import { type ToolFailure, toToolFailures } from "./tool-stops.js";

// improvement-loop.md「Codexのsession」: rolloutの行をClaude Codeの記録の要素に読み替える。
// 読み替えた要素には、分析の規則（analyze.ts、vocabulary.ts）が読むClaude Codeのtool名を付ける。
// これらの名前はanalyzer_versionの一部である。
const COMMAND_TOOL = "Bash";
const FILE_CHANGE_TOOL = "Edit";
// improvement-loop.md「止められた操作と失敗」: fileの変更の失敗は、Codexの種類の名前で数える。
const FILE_CHANGE = "FileChange";
// commandが動く前に終わったことを示す終了コード。
const COULD_NOT_RUN: ReadonlySet<unknown> = new Set([126, 127]);

// 応答ごとのtoken数（`token_usage_record`）。読めない値はundefinedとし、0と区別する。
export type RolloutResponse = {
	responseId: string | undefined;
	turnId: string | undefined;
	inputTokens: number | undefined;
	cachedInputTokens: number | undefined;
	cacheWriteInputTokens: number | undefined;
	outputTokens: number | undefined;
};

export type RolloutUsage = {
	compactions: number;
	// 圧縮の要求の応答の`response_id`。作業の応答に数えない。
	compactionResponseIds: ReadonlySet<string>;
	responses: readonly RolloutResponse[];
	// `turn_context`の`turn_id`ごとのmodel。
	turnModels: ReadonlyMap<string, string>;
};

export type RolloutEvents = {
	result: RolloutResult;
	// subagentのthreadなら、親のthread ID。
	parentThreadId: string | undefined;
	// 最初の`session_meta`の`history_mode`が`paginated`でなければnull（`item_completed`の行を持たない形式でありうる）。
	events: TranscriptEvent[] | null;
	// `events`と同じ理由で数えられなければnull。
	toolFailures: ToolFailure[] | null;
	usage: RolloutUsage;
	lines: number;
};

// token数とepochのmillisecondに使う。満たさない値はundefinedとし、0と区別する。
const nonNegativeInteger = (value: unknown) =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: undefined;
const stringOf = (value: unknown) =>
	typeof value === "string" ? value : undefined;

function promptText(content: unknown): string | undefined {
	if (!Array.isArray(content)) return undefined;
	const texts = content
		.map((part) => (isObject(part) ? part.text : undefined))
		.filter((text): text is string => typeof text === "string");
	return texts.length > 0 ? texts.join("\n") : undefined;
}

const commandText = (command: unknown) =>
	Array.isArray(command) && command.every((part) => typeof part === "string")
		? command.join(" ")
		: undefined;

class Collector {
	rows = 0;
	private sawMeta = false;
	isPaginated = false;
	parentThreadId: string | undefined;
	readonly events: TranscriptEvent[] = [];
	compactions = 0;
	readonly compactionResponseIds = new Set<string>();
	readonly responses: RolloutResponse[] = [];
	readonly turnModels = new Map<string, string>();
	readonly toolFailures = new Map<string, number>();
	private callCount = 0;

	add(row: Row): void {
		this.rows += 1;
		const payload = isObject(row.payload) ? row.payload : undefined;
		if (!payload) return;
		switch (row.type) {
			case "session_meta":
				this.addMeta(payload);
				break;
			case "turn_context": {
				const turnId = stringOf(payload.turn_id);
				const model = stringOf(payload.model);
				if (turnId !== undefined && model !== undefined)
					this.turnModels.set(turnId, model);
				break;
			}
			case "token_usage_record":
				this.addResponse(payload);
				break;
			case "compacted": {
				this.compactions += 1;
				const id = stringOf(payload.compaction_response_id);
				if (id !== undefined) this.compactionResponseIds.add(id);
				break;
			}
			case "event_msg":
				if (payload.type === "item_completed") this.addItem(payload);
				break;
		}
	}

	private addMeta(payload: Row): void {
		if (this.sawMeta) return;
		this.sawMeta = true;
		this.isPaginated = payload.history_mode === "paginated";
		const source = isObject(payload.source) ? payload.source : undefined;
		const subagent = isObject(source?.subagent) ? source.subagent : undefined;
		const spawn = isObject(subagent?.thread_spawn)
			? subagent.thread_spawn
			: undefined;
		this.parentThreadId = stringOf(spawn?.parent_thread_id);
	}

	private addResponse(payload: Row): void {
		const usage = isObject(payload.usage) ? payload.usage : {};
		this.responses.push({
			responseId: stringOf(payload.response_id),
			turnId: stringOf(payload.turn_id),
			inputTokens: nonNegativeInteger(usage.input_tokens),
			cachedInputTokens: nonNegativeInteger(usage.cached_input_tokens),
			// Codexの`TokenUsage`は既定0で持つ（codex-rollout.md）。
			cacheWriteInputTokens:
				usage.cache_write_input_tokens === undefined
					? 0
					: nonNegativeInteger(usage.cache_write_input_tokens),
			outputTokens: nonNegativeInteger(usage.output_tokens),
		});
	}

	private nextCallId(): string {
		this.callCount += 1;
		return `codex-call-${this.callCount}`;
	}

	private addFailure(tool: string): void {
		this.toolFailures.set(tool, (this.toolFailures.get(tool) ?? 0) + 1);
	}

	private addItem(payload: Row): void {
		const item = isObject(payload.item) ? payload.item : undefined;
		const startedMs = nonNegativeInteger(payload.started_at_ms);
		const completedMs = nonNegativeInteger(payload.completed_at_ms);
		if (!item) return;
		const failed = item.status === "failed";
		switch (item.type) {
			case "UserMessage": {
				const text = promptText(item.content)?.trim();
				if (startedMs !== undefined && text)
					this.events.push({ type: "prompt", ms: startedMs, text });
				return;
			}
			case "AgentMessage":
				if (completedMs !== undefined)
					this.events.push({ type: "response", ms: completedMs });
				return;
			case "CommandExecution": {
				if (failed && COULD_NOT_RUN.has(item.exit_code))
					this.addFailure(COMMAND_TOOL);
				if (startedMs === undefined || completedMs === undefined) return;
				const id = this.nextCallId();
				const command = commandText(item.command);
				this.events.push(
					{
						type: "tool_use",
						ms: startedMs,
						id,
						name: COMMAND_TOOL,
						...(command !== undefined ? { command } : {}),
					},
					{
						type: "tool_result",
						ms: completedMs,
						toolUseId: id,
						isError: failed,
						// `declined`は実行されなかった呼び出しであり、Claude Codeの拒否と同じく失敗に数えない。
						isDenied: item.status === "declined",
						output: (stringOf(item.aggregated_output) ?? "").slice(
							0,
							MAX_OUTPUT_LENGTH,
						),
					},
				);
				return;
			}
			case FILE_CHANGE:
				if (failed) this.addFailure(FILE_CHANGE);
				if (startedMs !== undefined)
					this.events.push({
						type: "tool_use",
						ms: startedMs,
						id: this.nextCallId(),
						name: FILE_CHANGE_TOOL,
					});
				return;
			case "McpToolCall": {
				const server = stringOf(item.server);
				const tool = stringOf(item.tool);
				if (startedMs === undefined || server === undefined || !tool) return;
				const id = this.nextCallId();
				this.events.push({
					type: "tool_use",
					ms: startedMs,
					id,
					// Issueを取得するtool（vocabulary.tsのISSUE_TOOL）の判定に使う。
					name: `mcp__${server}__${tool}`,
					mcpServer: server,
				});
				// 終わりの時刻の無い呼び出しは、結果を読めないものとして失敗に数えない。
				if (completedMs !== undefined)
					this.events.push({
						type: "tool_result",
						ms: completedMs,
						toolUseId: id,
						isError: failed,
						isDenied: false,
						output: "",
					});
				return;
			}
		}
	}
}

// harnessforce importと同じ読み込み（parseRollout）で読み、分析に使う行を加える。
export async function parseRolloutEvents(
	path: string,
	zstd?: ZstdRuntime,
): Promise<RolloutEvents> {
	const collector = new Collector();
	const result = await parseRollout(path, (row) => collector.add(row), zstd);
	return {
		result,
		parentThreadId: collector.parentThreadId,
		events: collector.isPaginated ? collector.events : null,
		toolFailures: collector.isPaginated
			? toToolFailures(collector.toolFailures)
			: null,
		usage: {
			compactions: collector.compactions,
			compactionResponseIds: collector.compactionResponseIds,
			responses: collector.responses,
			turnModels: collector.turnModels,
		},
		lines: collector.rows + result.skippedLines,
	};
}
