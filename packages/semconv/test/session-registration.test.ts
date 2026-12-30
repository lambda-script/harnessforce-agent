import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { SessionRegistrationSchema } from "../src/schemas/session-registration.js";
import { sessionRegistration } from "./support/fixtures.js";

const check = compileSchema(SessionRegistrationSchema);

describe("session registration", () => {
	it("accepts the full example", () =>
		expect(check(sessionRegistration)).toBe(true));

	it("accepts the minimal hook registration (optional fields omitted)", () => {
		const {
			first_prompt_id,
			repository,
			branch,
			commit,
			issue_identifier,
			...minimal
		} = sessionRegistration;
		expect(check({ ...minimal, source: "hook" })).toBe(true);
	});

	// semantic-conventions.md「session registration」: 空白を含まない1〜300文字。
	it("accepts a 300-character issue identifier", () =>
		expect(
			check({ ...sessionRegistration, issue_identifier: "x".repeat(300) }),
		).toBe(true));

	// agent-coverage.md「Antigravity」: OTLPを送らないagentのSessionは、登録でmodelを知らせる。
	it.each(["gemini-3.6-flash-medium", "x".repeat(128)])(
		"accepts the model %s",
		(model) => expect(check({ ...sessionRegistration, model })).toBe(true),
	);

	it.each([
		["an empty model", ""],
		["a 129-character model", "x".repeat(129)],
		["a model with spaces", "Gemini 3 Flash"],
		["a model that is not a string", 3],
		["a null model", null],
	])("rejects %s", (_, model) =>
		expect(check({ ...sessionRegistration, model })).toBe(false),
	);

	// client-collection-control.md「metadataだけの構成」: 送信の構成。
	const sendConfiguration = {
		otlp: { logs: true, traces: true, metrics: true },
		content: { prompts: false, model_and_tools: false },
		config_and_usage: true,
	};

	it("accepts a registration with the send configuration", () =>
		expect(
			check({ ...sessionRegistration, send_configuration: sendConfiguration }),
		).toBe(true));

	// infrastructure.md「有効にする」: hostの計測の状態。省略は持たない版のclient。
	it.each(["on", "off", "windows", "container"])(
		"accepts the host metrics state %s",
		(host_metrics) =>
			expect(
				check({
					...sessionRegistration,
					send_configuration: { ...sendConfiguration, host_metrics },
				}),
			).toBe(true),
	);

	it.each([
		["an unknown host metrics state", { host_metrics: "wsl" }],
		["a boolean host metrics state", { host_metrics: true }],
		["a missing signal", { otlp: { logs: true, traces: true } }],
		["a missing content category", { content: { prompts: false } }],
		["a missing config_and_usage", { config_and_usage: undefined }],
		["a non-boolean value", { config_and_usage: "off" }],
		["an unknown key", { session_context: "minimal" }],
	])("rejects a send configuration with %s", (_, patch) =>
		expect(
			check({
				...sessionRegistration,
				send_configuration: JSON.parse(
					JSON.stringify({ ...sendConfiguration, ...patch }),
				),
			}),
		).toBe(false),
	);

	// agent-coverage.md「他の仕様への影響」: Antigravity、opencode、Grok Buildのsessionを区別して送る。
	it.each(["claude_code", "codex", "antigravity", "opencode", "grok_build"])(
		"accepts the agent %s",
		(agent) => expect(check({ ...sessionRegistration, agent })).toBe(true),
	);

	it.each([
		["a 301-character issue identifier", { issue_identifier: "x".repeat(301) }],
		["an issue identifier with spaces", { issue_identifier: "ENG 42" }],
		["offset-less started_at", { started_at: "2026-09-26T09:00:00" }],
		["unknown source", { source: "webhook" }],
		["the import-only source cloud", { source: "cloud" }],
		["unknown agent", { agent: "cursor" }],
		["an agent spelled with a hyphen", { agent: "grok-build" }],
		["repository without host", { repository: "acme/web" }],
		["unknown field", { prompt: "please fix login" }],
	])("rejects %s", (_, patch) =>
		expect(check({ ...sessionRegistration, ...patch })).toBe(false),
	);
});
