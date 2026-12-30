import { describe, expect, it } from "vitest";
import { runCli } from "../support/cli.js";

// 2026-12-18に実際に打たれたcommand。
const COUNTING =
	"gh pr list -R lambda-script/harnessforce --state merged --limit 1500 --json createdAt,mergedAt,author";

const preToolUse = (
	command: unknown,
	env: Record<string, string> = {},
	raw?: string,
) =>
	runCli(["hook", "pre-tool-use"], {
		env,
		readStdin: async () =>
			Buffer.from(
				raw ??
					JSON.stringify({
						session_id: "s-1",
						cwd: "/work/web",
						hook_event_name: "PreToolUse",
						tool_name: "Bash",
						tool_input: { command },
					}),
			),
	});

describe("harnessforce hook pre-tool-use", () => {
	it("denies a command that counts past work and names the tools and the Codex login", async () => {
		const result = await preToolUse(COUNTING);
		expect(result.code).toBe(0);
		const { hookSpecificOutput } = JSON.parse(result.out);
		expect(hookSpecificOutput.permissionDecision).toBe("deny");
		for (const word of [
			"aggregate_sessions",
			"list_sessions",
			"search_logs",
			"list_evaluations",
			"search_artifacts",
			"get_metric_catalog",
			"get_metric_series",
			"codex mcp login harnessforce",
		])
			expect(hookSpecificOutput.permissionDecisionReason).toContain(word);
	});

	it.each([
		["a narrow command", "gh pr view 12 --json mergedAt"],
		["a non-string command", ["gh"]],
	])("prints nothing for %s", async (_name, command) => {
		const result = await preToolUse(command);
		expect(result).toMatchObject({ code: 0, out: "" });
	});

	it("prints nothing for input it cannot read", async () => {
		expect(await preToolUse(undefined, {}, "not json")).toMatchObject({
			code: 0,
			out: "",
		});
	});

	it("prints nothing when HARNESSFORCE_SELF_COUNT_GUARD is off", async () => {
		const result = await preToolUse(COUNTING, {
			HARNESSFORCE_SELF_COUNT_GUARD: "off",
		});
		expect(result).toMatchObject({ code: 0, out: "" });
	});
});
