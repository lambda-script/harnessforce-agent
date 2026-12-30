import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { SessionImportSchema } from "../src/schemas/session-import.js";
import { sessionImport } from "./support/fixtures.js";

const check = compileSchema(SessionImportSchema);

describe("session import", () => {
	it("accepts the example", () => expect(check(sessionImport)).toBe(true));

	// agent-coverage.md「Codexのcloud」: cloudから取り込んだsessionは、端末で読んだsessionと区別して送る。
	it("accepts a session imported from the cloud", () =>
		expect(check({ ...sessionImport, source: "cloud" })).toBe(true));

	it.each(["antigravity", "opencode", "grok_build"])(
		"accepts a session of %s",
		(agent) => expect(check({ ...sessionImport, agent })).toBe(true),
	);

	it.each([
		["offset-less ended_at", { ended_at: "2026-09-26T01:30:00" }],
		["a source other than import and cloud", { source: "hook" }],
		["an unknown source", { source: "web" }],
		["negative tokens", { input_tokens: -1 }],
		["prompt body", { first_prompt: "fix the login" }],
		[
			"free-text tool name",
			{ tool_calls: [{ tool: "rm -rf /", calls: 1, failures: 0 }] },
		],
		[
			"tool output",
			{ tool_calls: [{ tool: "Bash", calls: 1, failures: 0, output: "..." }] },
		],
	])("rejects %s", (_, patch) =>
		expect(check({ ...sessionImport, ...patch })).toBe(false),
	);

	// control-plane.md「外部連携と関係」: 端末の登録（hook、cli、import）が送信の構成を送る。
	it("accepts the send configuration of the machine", () =>
		expect(
			check({
				...sessionImport,
				send_configuration: {
					otlp: { logs: true, traces: true, metrics: true },
					content: { prompts: false, model_and_tools: false },
					config_and_usage: true,
				},
			}),
		).toBe(true));

	it("accepts a codex tool call without failures", () =>
		expect(
			check({
				...sessionImport,
				agent: "codex",
				tool_calls: [{ tool: "apply_patch", calls: 2 }],
			}),
		).toBe(true));

	it("accepts the tokens of each model", () =>
		expect(
			check({
				...sessionImport,
				models: [
					{
						model: "claude-opus-4-1",
						input_tokens: 100000,
						output_tokens: 7000,
						cache_read_tokens: 5,
						cache_write_tokens: 6,
					},
					{
						model: "gateway/unknown",
						input_tokens: 20000,
						output_tokens: 1000,
					},
				],
			}),
		).toBe(true));

	it.each([
		["an empty list", []],
		["a model without tokens", [{ model: "claude-opus-4-1" }]],
		[
			"a body",
			[
				{
					model: "claude-opus-4-1",
					input_tokens: 1,
					output_tokens: 1,
					prompt: "fix",
				},
			],
		],
		[
			"thirty-three models",
			Array.from({ length: 33 }, (_, i) => ({
				model: `m${i}`,
				input_tokens: 1,
				output_tokens: 1,
			})),
		],
	])("rejects models with %s", (_, models) =>
		expect(check({ ...sessionImport, models })).toBe(false),
	);

	// 登録の`model`は任意だが、importはtoken数と組で送るため必須。
	it("requires model", () => {
		const { model, ...rest } = sessionImport;
		expect(check(rest)).toBe(false);
	});

	it("requires parser_version", () => {
		const { parser_version, ...rest } = sessionImport;
		expect(check(rest)).toBe(false);
	});
});
