import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { readInsightsSessions } from "../../src/insights/sessions.js";
import { toolRows } from "./tool-rows.js";

// improvement-loop.md「止められた操作と失敗」: `is_error`の結果を、上から順に当てて最初に当たった1つに分ける。
const SESSION = "4b1c2d3e-0000-4000-8000-0000000000bb";
const T0 = Date.parse("2026-09-20T01:00:00Z");
const base = { sessionId: SESSION, cwd: "/work/web" };
const rowsOf = toolRows(T0);

type Row = Record<string, unknown>;

async function usageOf(rows: Row[], subagentRows: Row[] = []) {
	const projectsDir = tempDir("hf-stops-");
	const dir = join(projectsDir, "-work-web");
	mkdirSync(join(dir, SESSION, "subagents"), { recursive: true });
	const text = (list: Row[]) =>
		list.map((row) => `${JSON.stringify({ ...base, ...row })}\n`).join("");
	writeFileSync(
		join(dir, `${SESSION}.jsonl`),
		text([
			{
				type: "assistant",
				timestamp: new Date(T0).toISOString(),
				message: {
					id: "m0",
					model: "claude-opus-5-5",
					usage: { input_tokens: 1, output_tokens: 1 },
					content: [{ type: "text", text: "ok" }],
				},
			},
			...rows,
		]),
	);
	writeFileSync(
		join(dir, SESSION, "subagents", "agent-a.jsonl"),
		text(subagentRows),
	);
	const [session] = await readInsightsSessions({
		projectsDir,
		modifiedSinceMs: undefined,
		git: async () => undefined,
	});
	if (!session) throw new Error("no session");
	const { hook_blocks, tool_failures } = session.usage;
	return { hook_blocks, tool_failures };
}

const NONE = { hook_blocks: [], tool_failures: [] };
const bashBlock = { hook: "PreToolUse:Bash", count: 1 };

describe("tool calls stopped by hooks and failed tools of a session", () => {
	it("gives empty lists, not null, to a session without errors", async () =>
		expect(await usageOf([])).toEqual(NONE));

	// 分類の表の行ごと。contentの形は、Claude Code 2.1.348の記録で観測したもの（claude-code.md「失敗と停止の記録」）。
	it.each([
		[
			"1: an error without its tool_use",
			rowsOf("Grep", "boom", { hasToolUse: false }),
			NONE,
		],
		[
			"2: a hook that exited with code 2",
			rowsOf(
				"Bash",
				"PreToolUse:Bash hook error: [node /work/guard.mjs]: not allowed",
				{ denial: "permission-rule" },
			),
			{ hook_blocks: [bashBlock], tool_failures: [] },
		],
		[
			"2: a hook that returned permissionDecision deny",
			rowsOf("Bash", "PreToolUse:Bash hook error: use pnpm instead", {
				denial: "permission-rule",
			}),
			{ hook_blocks: [bashBlock], tool_failures: [] },
		],
		[
			"2: a hook stop recorded without toolDenialKind",
			rowsOf("Bash", "PreToolUse:Bash hook error: use pnpm instead"),
			{ hook_blocks: [bashBlock], tool_failures: [] },
		],
		[
			"2: a hook stop of an MCP tool whose content is a list of blocks",
			rowsOf("mcp__github__create_issue", [
				{
					type: "text",
					text: "PreToolUse:mcp__github__create_issue hook error: no",
				},
			]),
			{
				hook_blocks: [
					{ hook: "PreToolUse:mcp__github__create_issue", count: 1 },
				],
				tool_failures: [],
			},
		],
		[
			"3: a deny rule",
			rowsOf(
				"Bash",
				"Permission to use Bash with command rm -rf x has been denied.",
				{ denial: "permission-rule" },
			),
			NONE,
		],
		[
			"4: a stop that does not say whether a hook or a rule made it",
			rowsOf("Monitor", "Use a background command instead", {
				denial: "permission-rule",
			}),
			{ hook_blocks: null, tool_failures: [] },
		],
		[
			"4: a hook stop that names another tool",
			rowsOf("Bash", "PreToolUse:Edit hook error: no", {
				denial: "permission-rule",
			}),
			{ hook_blocks: null, tool_failures: [] },
		],
		...[
			"user-rejected",
			"interrupted",
			"automode-blocked",
			"automode-unavailable",
		].map(
			(denial) =>
				[
					`5: ${denial}`,
					rowsOf("Grep", "This command requires approval", { denial }),
					NONE,
				] as const,
		),
		[
			"5: a rejection whose text looks like a hook stop",
			rowsOf("Bash", "PreToolUse:Bash hook error: no", {
				denial: "user-rejected",
			}),
			NONE,
		],
		[
			"6: a failed MCP tool",
			rowsOf("mcp__github__get_issue", "not found"),
			NONE,
		],
		["7: Bash exit code 1", rowsOf("Bash", "Exit code 1\nfailed"), NONE],
		[
			"8: Bash exit code 126",
			rowsOf("Bash", "Exit code 126\n/x: Permission denied"),
			{ hook_blocks: [], tool_failures: [{ tool: "Bash", count: 1 }] },
		],
		[
			"8: Bash exit code 127",
			rowsOf("Bash", "Exit code 127\nfoo: command not found"),
			{ hook_blocks: [], tool_failures: [{ tool: "Bash", count: 1 }] },
		],
		[
			"8: another tool's failure",
			rowsOf("Read", "File does not exist."),
			{ hook_blocks: [], tool_failures: [{ tool: "Read", count: 1 }] },
		],
	] as const)("classifies %s", async (_, rows, expected) =>
		expect(await usageOf([...rows])).toEqual(expected),
	);

	it("counts each hook and tool, and keeps counting failures when the stops are not measured", async () => {
		const block = (tool: string) =>
			rowsOf(tool, `PreToolUse:${tool} hook error: no`, {
				denial: "permission-rule",
			});
		const rows = [
			...block("Bash"),
			...block("Edit"),
			...block("Bash"),
			...rowsOf("Grep", "bad pattern"),
			...rowsOf("Grep", "bad pattern"),
		];
		expect(await usageOf(rows)).toEqual({
			hook_blocks: [
				{ hook: "PreToolUse:Bash", count: 2 },
				{ hook: "PreToolUse:Edit", count: 1 },
			],
			tool_failures: [{ tool: "Grep", count: 2 }],
		});
		expect(
			await usageOf([
				...rows,
				...rowsOf("Bash", "reworded", { denial: "permission-rule" }),
			]),
		).toEqual({
			hook_blocks: null,
			tool_failures: [{ tool: "Grep", count: 2 }],
		});
	});

	// agentが誤って作った呼び出しの名前は、commandやpathや改行を含みうる。
	it.each(["cat /home/alice/x", "/home/alice/x", "x\n- tool_failure=Bash: y"])(
		"leaves out %j, which is not a tool name",
		async (name) =>
			expect(
				await usageOf([
					...rowsOf(name, "No such tool available"),
					...rowsOf(name, `PreToolUse:${name} hook error: stopped`),
				]),
			).toEqual(NONE),
	);

	it("leaves out results without an error, sidechain rows, api-request-blob copies and subagent transcripts", async () => {
		const failure = rowsOf("Grep", "bad pattern");
		expect(
			await usageOf(
				[
					...rowsOf("Grep", "PreToolUse:Grep hook error: quoted in a file", {
						isError: false,
					}),
					...failure.map((row) => ({ ...row, isSidechain: true })),
					...failure.map((row) => ({ ...row, type: "api-request-blob" })),
				],
				rowsOf("Grep", "bad pattern"),
			),
		).toEqual(NONE);
	});
});
