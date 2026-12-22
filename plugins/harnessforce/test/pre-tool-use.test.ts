import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import { harness, REPO } from "./support.js";

// 2026-12-18に実際に打たれたcommand。
const COUNTING =
	"gh pr list -R lambda-script/harnessforce --state merged --limit 1500 --json createdAt,mergedAt,author";

const preToolUse = (h: ReturnType<typeof harness>, command: unknown) =>
	runHook(
		"pre-tool-use",
		JSON.stringify({
			session_id: "s-1",
			cwd: REPO.cwd,
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: { command },
		}),
		h.deps,
	);

describe("PreToolUse hook", () => {
	it("denies a command that counts past work and names the MCP tools", async () => {
		const h = harness();
		await preToolUse(h, COUNTING);
		const { hookSpecificOutput } = JSON.parse(h.out());
		expect(hookSpecificOutput).toMatchObject({
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
		});
		for (const word of [
			"aggregate_sessions",
			"list_sessions",
			"search_logs",
			"list_evaluations",
			"search_artifacts",
			"get_metric_catalog",
			"get_metric_series",
			"/mcp",
		])
			expect(hookSpecificOutput.permissionDecisionReason).toContain(word);
		expect(h.requests).toEqual([]);
	});

	it.each([
		"gh pr view 12 --json mergedAt,createdAt",
		"gh pr list --state merged --limit 20 --json mergedAt",
		"git log --oneline",
	])("says nothing about %s", async (command) => {
		const h = harness();
		await preToolUse(h, command);
		expect(h.out()).toBe("");
	});

	it("says nothing when the command is not a string", async () => {
		const h = harness();
		await preToolUse(h, ["gh"]);
		expect(h.out()).toBe("");
	});

	it("says nothing when HARNESSFORCE_SELF_COUNT_GUARD is off", async () => {
		const h = harness();
		await preToolUse(
			{
				...h,
				deps: { ...h.deps, env: { HARNESSFORCE_SELF_COUNT_GUARD: "off" } },
			},
			COUNTING,
		);
		expect(h.out()).toBe("");
	});
});
