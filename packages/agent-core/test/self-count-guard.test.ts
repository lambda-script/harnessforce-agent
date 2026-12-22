import { describe, expect, it } from "vitest";
import {
	isClaudeMcpNotReady,
	isCodexMcpNotReady,
	isSelfCountGuardOff,
	mcpNotReadyLine,
	preToolUseDeny,
	selfCountDenial,
	selfCountReason,
} from "../src/self-count-guard.js";

// 2026-12-18に実際に打たれたcommand（lambda-harness#419の本文）と、その近くの形。
const BLOCKED = [
	"gh pr list -R lambda-script/harnessforce --state merged --limit 1500 --json createdAt,mergedAt,author",
	"gh pr list --state merged --limit 100 --json mergedAt",
	"gh pr list --state=merged -L 500 --json closedAt",
	"gh pr list -s merged -L500 --json createdAt",
	"gh pr list --state all --limit 300 --json number,createdAt",
	'gh pr list --search "is:merged" --limit 200 --json mergedAt',
	"gh pr list --merged --limit 200 --json mergedAt",
	"gh search prs --merged --limit 1000 --json createdAt,closedAt",
	"gh search prs --repo o/r --limit 300 --json closedAt",
	'gh search prs "is:merged repo:o/r" --limit 300 --json createdAt',
	"GH_TOKEN=x gh pr list --state merged --limit 1500 --json mergedAt",
	"cd /w && gh pr list --state merged --limit 1500 --json mergedAt | python3 -c 'import sys'",
	'python3 -c "import glob; print(len(glob.glob(\\"/home/u/.claude/projects/*/*.jsonl\\")))"',
	"cat ~/.claude/projects/*/*.jsonl | jq -s length",
	'find ~/.codex/sessions -name "*.jsonl" | wc -l',
	'grep -rc tool_use ~/.claude/projects | awk -F: "{n++} END {print n}"',
];

const ALLOWED = [
	"gh pr list --state merged --limit 99 --json mergedAt",
	"gh pr list --state merged --json mergedAt",
	"gh pr list --state merged --limit 1500 --json number,title",
	"gh pr list --state open --limit 1500 --json createdAt",
	"gh pr list --limit 500 --json createdAt,number",
	"gh pr list --state closed --limit 500 --json closedAt",
	"gh pr list --head feature/x --state all --limit 1 --json number",
	"gh pr view 12 --json mergedAt,createdAt",
	"gh search prs --state open --limit 300 --json createdAt",
	"gh search prs --merged --limit 20 --json createdAt",
	"gh api repos/o/r/pulls",
	"jq . ~/.claude/projects/p/abc.jsonl",
	"tail -n 50 ~/.claude/projects/p/abc.jsonl",
	"ls ~/.claude/projects/p/",
	'find . -name "*.sh" | wc -l',
	"git log --oneline | wc -l",
	'echo "gh pr list --state merged --limit 1500 --json mergedAt" > /dev/null',
];

describe("selfCountReason", () => {
	it.each(BLOCKED)("blocks %s", (command) =>
		expect(selfCountReason(command)).toBeTypeOf("string"),
	);

	it.each(ALLOWED)("lets %s through", (command) =>
		expect(selfCountReason(command)).toBeUndefined(),
	);

	it("reads a command with a quoted separator as one command", () =>
		expect(
			selfCountReason(
				"gh pr list --state merged --limit 1500 --json 'mergedAt;x'",
			),
		).toBeUndefined());
});

describe("the denial", () => {
	it.each([
		["claude_code", "/mcp"],
		["codex", "codex mcp login harnessforce"],
	] as const)("names the tools and the connection of %s", (agent, connect) => {
		const text = selfCountDenial(agent, "reason");
		for (const word of [
			"aggregate_sessions",
			"list_sessions",
			"search_logs",
			"list_evaluations",
			"search_artifacts",
			"get_metric_catalog",
			"get_metric_series",
			connect,
			"report that the value is not there",
		])
			expect(text).toContain(word);
	});

	it("is a PreToolUse deny", () =>
		expect(JSON.parse(preToolUseDeny("why"))).toEqual({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason: "why",
			},
		}));
});

describe("HARNESSFORCE_SELF_COUNT_GUARD", () => {
	it.each([
		["off", true],
		[" OFF ", true],
		["on", false],
		["0", false],
		["", false],
		[undefined, false],
	])("%j turns the guard off: %s", (value, off) =>
		expect(isSelfCountGuardOff({ HARNESSFORCE_SELF_COUNT_GUARD: value })).toBe(
			off,
		),
	);
});

describe("MCP server state", () => {
	it.each([
		["  Status: ! Needs authentication", true],
		["  Status: ✗ Failed to connect", true],
		["  Status: ✔ Connected", false],
		["", false],
	])("reads %j from claude mcp get as %s", (output, notReady) =>
		expect(isClaudeMcpNotReady(`x:\n  Scope: User\n${output}\n`)).toBe(
			notReady,
		),
	);

	const list = (name: string, auth: string) =>
		JSON.stringify([{ name, enabled: true, auth_status: auth }]);

	it.each([
		[list("harnessforce", "not_logged_in"), true],
		[list("harnessforce", "o_auth"), false],
		[list("harnessforce", "bearer_token"), false],
		[list("other", "not_logged_in"), false],
		["[]", false],
		["not json", false],
		["", false],
	])("reads %s from codex mcp list as %s", (output, notReady) =>
		expect(isCodexMcpNotReady(output)).toBe(notReady),
	);

	it("tells each agent how to connect", () => {
		expect(mcpNotReadyLine("claude_code")).toContain("/mcp");
		expect(mcpNotReadyLine("codex")).toContain("codex mcp login harnessforce");
	});
});
