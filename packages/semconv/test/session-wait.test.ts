import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { SessionWaitSchema } from "../src/schemas/session-wait.js";
import { sessionWait as w } from "./support/fixtures.js";

const check = compileSchema(SessionWaitSchema);
const { tool_name: _, ...withoutTool } = w;
const wait = (overrides: Record<string, unknown>) =>
	JSON.parse(JSON.stringify({ ...withoutTool, ...overrides }));

describe("session wait", () => {
	it("accepts the example", () => expect(check(w)).toBe(true));

	it.each([
		["a permission start without tool_name", wait({})],
		["a permission end", wait({ edge: "end" })],
		["a turn start", wait({ kind: "turn" })],
		[
			"a turn end from codex",
			wait({ kind: "turn", edge: "end", agent: "codex" }),
		],
		[
			"an offset occurred_at",
			wait({ occurred_at: "2026-09-26T10:00:00+09:00" }),
		],
	])("accepts %s", (_, value) => expect(check(value)).toBe(true));

	it.each([
		["tool_name on a permission end", wait({ edge: "end", tool_name: "Bash" })],
		["tool_name on a turn start", wait({ kind: "turn", tool_name: "Bash" })],
		["an unknown kind", wait({ kind: "idle" })],
		["an unknown edge", wait({ edge: "pause" })],
		["a missing kind", wait({ kind: undefined })],
		["a missing edge", wait({ edge: undefined })],
		["a missing occurred_at", wait({ occurred_at: undefined })],
		["a missing agent_session_id", wait({ agent_session_id: undefined })],
		["an unknown agent", wait({ agent: "cursor" })],
		[
			"an offset-less occurred_at",
			wait({ occurred_at: "2026-09-26T01:00:00" }),
		],
		["a tool_name with white space", { ...w, tool_name: "my tool" }],
		["a prompt", wait({ prompt: "fix the build" })],
		["a command", { ...w, command: "rm -rf dist" }],
		["a path", wait({ path: "/home/ada/web" })],
		["the tool input", { ...w, tool_input: { command: "ls" } }],
	])("rejects %s", (_, value) => expect(check(value)).toBe(false));
});
