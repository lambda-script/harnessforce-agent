import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { zstdCompressSync } from "node:zlib";
import { type AnalysisReport, SCHEMAS } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { createImportGit } from "../../src/import/repository.js";
import { CODEX_PARSER_VERSION } from "../../src/import/rollout.js";
import {
	analyzeInsights,
	emptyProposalCounts,
} from "../../src/insights/analyze.js";
import { mcpConfigOf } from "../../src/insights/mcp-config.js";
import { readCodexInsightsSessions } from "../../src/insights/sessions.js";
import {
	codexRollout,
	type RolloutRow,
	writeRollout,
} from "./codex-rollout.js";

// improvement-loop.md「Codexのsession」: rolloutの行をClaude Codeの記録の要素に読み替え、同じ規則と語彙で分析する。
const T0 = Date.parse("2026-09-20T01:00:00Z");
const r = codexRollout(T0);
const SESSION = "01a22c94-0000-7000-8000-0000000000aa";
const git = createImportGit(process.platform, process.env, process.cwd());
const isValid = compileSchema(SCHEMAS["analysis-report"]);

// harnessforce importがsessionとして読むための行（session_meta、turn_context、token_count）に、rowsを加える。
const session = (rows: RolloutRow[], meta = r.meta(SESSION, "/work/web")) => [
	meta,
	r.turn(0),
	...rows,
	r.tokenCount(900),
];

async function read(rollouts: Record<string, RolloutRow[]>) {
	const codexDir = tempDir("hf-codex-");
	for (const [name, rows] of Object.entries(rollouts))
		writeRollout(codexDir, name, rows);
	return readCodexInsightsSessions({
		codexDir,
		modifiedSinceMs: undefined,
		git,
	});
}

async function analyze(rows: RolloutRow[], mcp = mcpConfigOf([])) {
	const [insights] = await read({ main: rows });
	if (!insights) throw new Error("no codex session");
	return analyzeInsights(insights, mcp, emptyProposalCounts());
}

type Counts = Record<string, Record<string, number | null | string>>;
const interventionsOf = (report: AnalysisReport) =>
	report.interventions as unknown as Counts;
const loopsOf = (report: AnalysisReport) => report.loops as unknown as Counts;

describe("harnessforce insights for Codex rollouts", () => {
	it("counts a bare continue 30 seconds after the agent message, but not the first instruction", async () => {
		const report = await analyze(
			session([
				r.userMessage(1, "fix the login"),
				r.agentMessage(2, 10),
				r.userMessage(40, "続けて"),
			]),
		);
		expect(isValid(report)).toBe(true);
		expect(report).toMatchObject({
			agent: "codex",
			agent_session_id: SESSION,
			started_at: new Date(T0).toISOString(),
			parser_version: CODEX_PARSER_VERSION,
		});
		expect(report).not.toHaveProperty("first_prompt_id");
		expect(interventionsOf(report).continue).toEqual({
			measurement: "measured",
			count: 1,
			wait_seconds_median: 30,
		});
		expect(interventionsOf(report).other?.count).toBe(0);
		for (const kind of ["approval", "answer"])
			expect(interventionsOf(report)[kind]?.measurement).toBe("not_measured");
	});

	it("counts a test fix loop from a failed command, but not from a declined one", async () => {
		const loop = (firstStatus: string) =>
			session([
				r.userMessage(1, "make the tests pass"),
				r.command(2, "pnpm test", firstStatus),
				r.fileChange(5),
				r.command(8, "pnpm test", "completed"),
			]);
		expect(loopsOf(await analyze(loop("failed"))).test_fix?.occurrences).toBe(
			1,
		);
		expect(loopsOf(await analyze(loop("declined"))).test_fix?.occurrences).toBe(
			0,
		);
	});

	it("counts MCP calls by the server name and their failures by the status", async () => {
		const report = await analyze(
			session([
				r.userMessage(1, "look it up"),
				r.mcpCall(2, "github", "get_issue", "completed"),
				r.mcpCall(4, "github", "search", "failed"),
				r.mcpCall(6, "playwright", "click", "completed"),
			]),
			mcpConfigOf(["github"]),
		);
		expect(report.mcp_servers).toEqual([
			{
				server: "github",
				configured: true,
				measurement: "measured",
				calls: 2,
				failures_measurement: "measured",
				failures: 1,
			},
			{
				server: "unlisted",
				configured: false,
				measurement: "measured",
				calls: 1,
				failures_measurement: "measured",
				failures: 0,
			},
		]);
	});

	it("counts compactions, responses and cache reuse from the usage records", async () => {
		const responses = Array.from({ length: 20 }, (_, i) =>
			r.usageRecord(10 + i, `resp-${i}`, {
				input_tokens: 50,
				cached_input_tokens: 15,
				cache_write_input_tokens: 0,
				output_tokens: 3,
			}),
		);
		const compactionResponse = (id: string) =>
			r.usageRecord(100, id, {
				input_tokens: 500,
				cached_input_tokens: 0,
				cache_write_input_tokens: 0,
				output_tokens: 99,
			});
		const [insights] = await read({
			main: session([
				...responses,
				compactionResponse("resp-c1"),
				r.compacted(101, "resp-c1"),
				compactionResponse("resp-c2"),
				r.compacted(102, "resp-c2"),
			]),
		});
		expect(insights?.usage).toEqual({
			compactions_auto: null,
			compactions_manual: null,
			compactions: 2,
			responses: 20,
			cache_reuse_ratio: 0.3,
			models: [{ model: "gpt-a", responses: 20, output_tokens: 60 }],
			subagent_models: [],
			kinds: ["frequent_compaction", "low_cache_reuse"],
			hook_blocks: null,
			tool_failures: [],
		});
	});

	// improvement-loop.md「止められた操作と失敗」: `declined`は何が止めたかを区別できず、hookの停止は測れない。
	it("counts commands that could not run and failed file changes, and never measures hook stops", async () => {
		const [insights] = await read({
			main: session([
				r.command(1, "foo", "failed", 127),
				r.command(3, "bar", "failed", 127),
				r.command(5, "pnpm test", "failed", 1),
				...[7, 9, 11].map((at) => r.command(at, "rm x", "declined")),
				r.mcpCall(13, "github", "search", "failed"),
			]),
		});
		expect(insights?.usage).toMatchObject({
			hook_blocks: null,
			tool_failures: [{ tool: "Bash", count: 2 }],
		});
		const [others] = await read({
			main: session([
				r.command(1, "./x", "failed", 126),
				r.fileChange(3, "failed"),
				r.fileChange(5, "declined"),
				r.fileChange(7),
			]),
		});
		expect(others?.usage.tool_failures).toEqual([
			{ tool: "Bash", count: 1 },
			{ tool: "FileChange", count: 1 },
		]);
	});

	it("counts the responses of a subagent thread as subagent_models and does not analyze the thread", async () => {
		const usage = {
			input_tokens: 10,
			cached_input_tokens: 0,
			output_tokens: 7,
		};
		const sessions = await read({
			main: session([
				r.turn(1, "turn-2", "gpt-b"),
				r.usageRecord(2, "resp-1", usage, "turn-1"),
				r.usageRecord(3, "resp-2", usage, "turn-2"),
			]),
			sub: session(
				[r.usageRecord(4, "resp-3", usage, "turn-1")],
				r.meta("01a22c95-0000-7000-8000-0000000000bb", "/work/web", {
					history_mode: "paginated",
					source: {
						subagent: { thread_spawn: { parent_thread_id: SESSION } },
					},
				}),
			),
		});
		expect(sessions.map((s) => s.session.sessionId)).toEqual([SESSION]);
		expect(sessions[0]?.usage).toMatchObject({
			models: [
				{ model: "gpt-a", responses: 1, output_tokens: 7 },
				{ model: "gpt-b", responses: 1, output_tokens: 7 },
			],
			subagent_models: [{ model: "gpt-a", responses: 1, output_tokens: 7 }],
		});
	});

	it("reads compressed rollouts of the session and its subagent thread", async () => {
		const usage = {
			input_tokens: 10,
			cached_input_tokens: 0,
			output_tokens: 7,
		};
		const codexDir = tempDir("hf-codex-");
		const compress = (path: string) => {
			writeFileSync(`${path}.zst`, zstdCompressSync(readFileSync(path)));
			rmSync(path);
		};
		compress(
			writeRollout(
				codexDir,
				"main",
				session([r.usageRecord(2, "resp-1", usage, "turn-1")]),
			),
		);
		compress(
			writeRollout(
				codexDir,
				"sub",
				session(
					[r.usageRecord(4, "resp-3", usage, "turn-1")],
					r.meta("01a22c95-0000-7000-8000-0000000000bb", "/work/web", {
						history_mode: "paginated",
						source: {
							subagent: { thread_spawn: { parent_thread_id: SESSION } },
						},
					}),
				),
			),
		);
		const sessions = await readCodexInsightsSessions({
			codexDir,
			modifiedSinceMs: undefined,
			git,
		});
		expect(sessions.map((s) => s.session.sessionId)).toEqual([SESSION]);
		expect(sessions[0]?.usage).toMatchObject({
			models: [{ model: "gpt-a", responses: 1, output_tokens: 7 }],
			subagent_models: [{ model: "gpt-a", responses: 1, output_tokens: 7 }],
		});
		const withoutZstd = await readCodexInsightsSessions({
			codexDir,
			modifiedSinceMs: undefined,
			git,
			zstd: { decompress: undefined, version: "v18.20.8" },
		});
		expect(withoutZstd).toEqual([]);
	});

	it("reports every intervention, loop and MCP server as not measured for a rollout that is not paginated", async () => {
		const [insights] = await read({
			main: session(
				[
					r.userMessage(1, "fix"),
					r.agentMessage(2),
					r.userMessage(40, "continue"),
					r.usageRecord(3, "resp-1", {
						input_tokens: 10,
						cached_input_tokens: 0,
						output_tokens: 1,
					}),
				],
				r.meta(SESSION, "/work/web", {}),
			),
		});
		if (!insights) throw new Error("no codex session");
		const report = analyzeInsights(
			insights,
			mcpConfigOf(["github"]),
			emptyProposalCounts(),
		);
		expect(isValid(report)).toBe(true);
		for (const value of [
			...Object.values(interventionsOf(report)),
			...Object.values(loopsOf(report)),
		])
			expect(value.measurement).toBe("not_measured");
		expect(report.mcp_servers).toEqual([
			{
				server: "github",
				configured: true,
				measurement: "not_measured",
				calls: null,
				failures_measurement: "not_measured",
				failures: null,
			},
		]);
		expect(insights.usage.responses).toBe(1);
		expect(insights.usage).toMatchObject({
			hook_blocks: null,
			tool_failures: null,
		});
	});
});
