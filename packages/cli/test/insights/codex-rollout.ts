import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Codexのrollout（codex-rollout.md「rust-v0.172.0の照合と実機」）の最小の行。本文は持たず、判定に要る値だけを書く。
export type RolloutRow = Record<string, unknown>;

export function codexRollout(startedAtMs: number) {
	const at = (seconds: number) => startedAtMs + seconds * 1000;
	const iso = (seconds: number) => new Date(at(seconds)).toISOString();
	const item = (
		seconds: number,
		value: Record<string, unknown>,
		endSeconds = seconds,
		turnId = "turn-1",
	): RolloutRow => ({
		timestamp: iso(endSeconds),
		type: "event_msg",
		payload: {
			type: "item_completed",
			turn_id: turnId,
			started_at_ms: at(seconds),
			completed_at_ms: at(endSeconds),
			item: value,
		},
	});
	return {
		meta: (
			id: string,
			cwd: string,
			extra: Record<string, unknown> = { history_mode: "paginated" },
		): RolloutRow => ({
			timestamp: iso(0),
			type: "session_meta",
			payload: { id, cwd, source: "exec", ...extra },
		}),
		turn: (
			seconds: number,
			turnId = "turn-1",
			model = "gpt-a",
		): RolloutRow => ({
			timestamp: iso(seconds),
			type: "turn_context",
			payload: { turn_id: turnId, model },
		}),
		// harnessforce importがsessionとして取り込むために要る、累計のtoken数。
		tokenCount: (seconds: number): RolloutRow => ({
			timestamp: iso(seconds),
			type: "event_msg",
			payload: {
				type: "token_count",
				info: {
					total_token_usage: { input_tokens: 10, output_tokens: 2 },
				},
			},
		}),
		userMessage: (seconds: number, text: string) =>
			item(seconds, {
				type: "UserMessage",
				content: [{ type: "text", text, text_elements: [] }],
			}),
		agentMessage: (seconds: number, endSeconds = seconds) =>
			item(
				seconds,
				{
					type: "AgentMessage",
					content: [{ type: "Text", text: "ok" }],
					phase: "final_answer",
				},
				endSeconds,
			),
		command: (
			seconds: number,
			script: string,
			status: string,
			exitCode?: number,
		) =>
			item(
				seconds,
				{
					type: "CommandExecution",
					command: ["/bin/bash", "-lc", script],
					status,
					...(exitCode === undefined ? {} : { exit_code: exitCode }),
					aggregated_output: "",
				},
				seconds + 1,
			),
		fileChange: (seconds: number, status = "completed") =>
			item(seconds, { type: "FileChange", changes: {}, status }),
		mcpCall: (seconds: number, server: string, tool: string, status: string) =>
			item(seconds, { type: "McpToolCall", server, tool, status }, seconds + 1),
		usageRecord: (
			seconds: number,
			responseId: string,
			usage: Record<string, number>,
			turnId = "turn-1",
		): RolloutRow => ({
			timestamp: iso(seconds),
			type: "token_usage_record",
			payload: { turn_id: turnId, response_id: responseId, usage },
		}),
		compacted: (seconds: number, responseId: string): RolloutRow => ({
			timestamp: iso(seconds),
			type: "compacted",
			payload: { compaction_response_id: responseId },
		}),
	};
}

// `<codexDir>/sessions/YYYY/MM/DD/rollout-<name>.jsonl`に書く。
export function writeRollout(
	codexDir: string,
	name: string,
	rows: readonly RolloutRow[],
): string {
	const dir = join(codexDir, "sessions", "2026", "09", "20");
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `rollout-${name}.jsonl`);
	writeFileSync(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
	return path;
}
