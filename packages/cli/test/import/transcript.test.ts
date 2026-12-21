import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	PARSER_VERSION,
	parseTranscript,
	parseTranscriptEvents,
} from "@harnessforce/agent-core/transcript";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";

const FIXTURE = join(import.meta.dirname, "fixtures", "session.jsonl");
const SESSION = "4b1c2d3e-0000-4000-8000-000000000001";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const response = (
	id: string,
	model: string,
	timestamp: string,
	usage = { input_tokens: 1, output_tokens: 1 },
) =>
	line({
		type: "assistant",
		sessionId: SESSION,
		cwd: "/work/acme-web",
		timestamp,
		message: { id, model, content: [{ type: "text", text: "x" }], usage },
	});

function transcript(content: string): string {
	const file = join(tempDir("hf-transcript-"), `${SESSION}.jsonl`);
	writeFileSync(file, content);
	return file;
}

// R1で記録した、Claude Code 2.1.345の`git commit`のBashの結果の行の形（claude-code.md）。
const COMMIT_FIXTURE = join(
	import.meta.dirname,
	"fixtures",
	"claude-commit.jsonl",
);

describe("parseTranscript evidence", () => {
	const onBranch = (
		gitBranch: string,
		minute: number,
		cwd = "/work/acme-web",
		type = "user",
	) =>
		line({
			type,
			sessionId: SESSION,
			cwd,
			gitBranch,
			timestamp: `2026-09-20T01:${String(minute).padStart(2, "0")}:00Z`,
			message: { role: "user", content: "x" },
		});
	const evidenceOf = async (content: string) => {
		const result = await parseTranscript(
			transcript(content + response("m1", "claude-a", "2026-09-20T02:00:00Z")),
		);
		return result.kind === "session"
			? result.session.evidence.map(({ ms, ...row }) => row)
			: undefined;
	};

	it("keeps the cwd and branch of each row in order, without detached HEAD, merging repeats", async () => {
		expect(
			await evidenceOf(
				onBranch("main", 0) +
					onBranch("main", 1) +
					onBranch("HEAD", 2) +
					onBranch("eng-42-login", 3) +
					onBranch("eng-7", 4, "/work/acme-web/.worktrees/eng-7"),
			),
		).toEqual([
			{ cwd: "/work/acme-web", branch: "main" },
			{ cwd: "/work/acme-web" },
			{ cwd: "/work/acme-web", branch: "eng-42-login" },
			{ cwd: "/work/acme-web/.worktrees/eng-7", branch: "eng-7" },
			// 応答の行は、移った先のcwdでbranchを持たない。
			{ cwd: "/work/acme-web" },
		]);
	});

	it("reads the rows of user and assistant lines only", async () => {
		expect(
			await evidenceOf(
				onBranch("main", 0) +
					onBranch("eng-42-login", 5, "/work/other", "attachment"),
			),
		).toEqual([
			{ cwd: "/work/acme-web", branch: "main" },
			{ cwd: "/work/acme-web" },
		]);
	});

	// claude-code.md「各行のbranch」: cwdが別のworktreeへ移った直後の行は、前のworktreeのbranchを持つ。
	it("does not pair the branch left from the previous worktree with the new cwd until it changes", async () => {
		expect(
			await evidenceOf(
				onBranch("main", 0) +
					onBranch("main", 1, "/work/acme-web-eng-42") +
					onBranch("eng-42", 2, "/work/acme-web-eng-42"),
			),
		).toEqual([
			{ cwd: "/work/acme-web", branch: "main" },
			{ cwd: "/work/acme-web-eng-42" },
			{ cwd: "/work/acme-web-eng-42", branch: "eng-42" },
			{ cwd: "/work/acme-web" },
		]);
	});

	it("reads only the commit summary lines of Bash results in the R1 record", async () => {
		const result = await parseTranscript(COMMIT_FIXTURE);
		expect(result.kind).toBe("session");
		if (result.kind !== "session") return;
		const commits = result.session.evidence.flatMap((row) =>
			row.commit ? [{ cwd: row.cwd, ms: row.ms, ...row.commit }] : [],
		);
		// `git commit -q`は要約の行を残さないため、取り出せない。
		expect(commits).toEqual([
			{
				cwd: "/work/example",
				ms: Date.parse("2026-12-11T06:36:49.221Z"),
				shortSha: "b401e46",
				branch: "main",
			},
			{
				cwd: "/work/example",
				ms: Date.parse("2026-12-11T06:36:55.000Z"),
				shortSha: "32315aa",
			},
		]);
		const json = JSON.stringify(result);
		for (const body of ["first commit", "a.txt", "SECRET"])
			expect(json).not.toContain(body);
	});

	it("ignores summary-shaped lines in other tools, failed calls and the middle of a line", async () => {
		const use = (id: string, name: string) =>
			line({
				type: "assistant",
				sessionId: SESSION,
				cwd: "/work/acme-web",
				timestamp: "2026-09-20T01:00:00Z",
				message: {
					id: `u-${id}`,
					model: "claude-a",
					content: [{ type: "tool_use", id, name, input: {} }],
					usage: { input_tokens: 1, output_tokens: 1 },
				},
			});
		const result = (id: string, content: unknown, isError = false) =>
			line({
				type: "user",
				sessionId: SESSION,
				cwd: "/work/acme-web",
				timestamp: "2026-09-20T01:01:00Z",
				message: {
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: id,
							content,
							is_error: isError,
						},
					],
				},
			});
		const rows = await evidenceOf(
			use("read", "Read") +
				result("read", "[main abc1234] a line in a file") +
				use("failed", "Bash") +
				result("failed", "[main abc1234] denied", true) +
				use("echo", "Bash") +
				result("echo", "said [main abc1234] here") +
				use("hook", "Bash") +
				// pre-commitのhookの出力の後の要約の行と、textのblockに分かれた結果も読む。
				result("hook", [
					{
						type: "text",
						text: `${"lint ok\n".repeat(2000)}[topic/x 4f172d5] on topic`,
					},
				]),
		);
		expect(rows?.filter((row) => row.commit)).toEqual([
			{
				cwd: "/work/acme-web",
				commit: { shortSha: "4f172d5", branch: "topic/x" },
			},
		]);
	});
});

describe("parseTranscript models", () => {
	it("adds up the tokens of each model once per response", async () => {
		const result = await parseTranscript(
			transcript(
				response("m1", "claude-a", "2026-09-20T01:00:00Z", {
					input_tokens: 1,
					output_tokens: 2,
				}) +
					response("m1", "claude-a", "2026-09-20T01:00:01Z", {
						input_tokens: 1,
						output_tokens: 2,
					}) +
					response("m2", "gateway/unknown", "2026-09-20T01:01:00Z", {
						input_tokens: 3,
						output_tokens: 4,
					}) +
					response("m3", "claude-a", "2026-09-20T01:02:00Z", {
						input_tokens: 5,
						output_tokens: 6,
					}),
			),
		);
		expect(result.kind === "session" ? result.session.models : []).toEqual([
			{
				model: "claude-a",
				inputTokens: 6,
				outputTokens: 8,
				cacheReadTokens: 0,
				cacheCreationTokens: 0,
			},
			{
				model: "gateway/unknown",
				inputTokens: 3,
				outputTokens: 4,
				cacheReadTokens: 0,
				cacheCreationTokens: 0,
			},
		]);
	});
});

describe("parseTranscript", () => {
	it("extracts only the allowed metadata from a Claude Code transcript", async () => {
		expect(await parseTranscript(FIXTURE)).toEqual({
			kind: "session",
			skippedLines: 2,
			session: {
				sessionId: SESSION,
				firstPromptId: "prompt-1",
				cwd: "/work/acme-web",
				branch: "eng-42-login",
				// 行の順の作業の証拠。同じcwdとbranchが続く行は1つにまとめる。
				evidence: [
					{
						cwd: "/work/acme-web",
						ms: Date.parse("2026-09-20T01:00:01Z"),
						branch: "eng-42-login",
					},
					{
						cwd: "/work/acme-web",
						ms: Date.parse("2026-09-20T01:10:00Z"),
						branch: "other-branch",
					},
					{
						cwd: "/work/acme-web",
						ms: Date.parse("2026-09-20T01:10:01Z"),
						branch: "eng-42-login",
					},
				],
				startedAt: "2026-09-20T01:00:00.000Z",
				endedAt: "2026-09-20T01:12:00.000Z",
				model: "claude-opus-5-5",
				// 1つの応答が複数の行に分かれても、usageは1回だけ数える。inputTokensはcacheのtokenを含めない。
				inputTokens: 136,
				outputTokens: 31,
				cacheReadTokens: 8000,
				cacheCreationTokens: 4000,
				// modelごとの合計は、sessionの合計と一致する。
				models: [
					{
						model: "claude-opus-5-5",
						inputTokens: 135,
						outputTokens: 30,
						cacheReadTokens: 6000,
						cacheCreationTokens: 3000,
					},
					{
						model: "claude-sonnet-5",
						inputTokens: 1,
						outputTokens: 1,
						cacheReadTokens: 2000,
						cacheCreationTokens: 1000,
					},
				],
				toolCalls: [
					{ tool: "Bash", calls: 2, failures: 1 },
					{ tool: "mcp__harnessforce__start_session", calls: 1, failures: 0 },
				],
			},
		});
	});

	it("never carries prompt, response or tool bodies", async () => {
		expect(readFileSync(FIXTURE, "utf8")).toContain("SECRET-");
		expect(JSON.stringify(await parseTranscript(FIXTURE))).not.toContain(
			"SECRET",
		);
	});

	it("uses the model of the last response when counts tie", async () => {
		const result = await parseTranscript(
			transcript(
				response("m1", "claude-a", "2026-09-20T01:00:00Z") +
					response("m2", "claude-b", "2026-09-20T01:00:01Z") +
					response("m3", "claude-b", "2026-09-20T01:00:02Z") +
					response("m4", "claude-a", "2026-09-20T01:00:03Z"),
			),
		);
		expect(result.kind === "session" && result.session.model).toBe("claude-a");
	});

	it("normalizes timestamps with an offset to UTC and ignores ones without", async () => {
		const result = await parseTranscript(
			transcript(
				response("m1", "claude-a", "2026-09-20T10:00:00+09:00") +
					response("m2", "claude-a", "2026-09-20T09:00:00") +
					response("m3", "claude-a", "2026-09-20T02:00:00.5Z"),
			),
		);
		expect(result.kind === "session" && result.session).toMatchObject({
			startedAt: "2026-09-20T01:00:00.000Z",
			endedAt: "2026-09-20T02:00:00.500Z",
		});
	});

	it("omits a detached HEAD branch and invalid prompt ids", async () => {
		const result = await parseTranscript(
			transcript(
				line({
					type: "user",
					sessionId: SESSION,
					cwd: "/work/acme-web",
					gitBranch: "HEAD",
					promptId: "has space",
					timestamp: "2026-09-20T01:00:00Z",
					message: { role: "user", content: "x" },
				}) + response("m1", "claude-a", "2026-09-20T01:00:01Z"),
			),
		);
		expect(result.kind === "session" && result.session).not.toHaveProperty(
			"branch",
		);
		expect(result.kind === "session" && result.session).not.toHaveProperty(
			"firstPromptId",
		);
	});

	it("drops tool names that the schema would reject", async () => {
		const result = await parseTranscript(
			transcript(
				line({
					type: "assistant",
					sessionId: SESSION,
					timestamp: "2026-09-20T01:00:00Z",
					message: {
						id: "m1",
						model: "claude-a",
						usage: { input_tokens: 1, output_tokens: 1 },
						content: [
							{ type: "tool_use", id: "t1", name: "has space" },
							{ type: "tool_use", id: "t2", name: "x".repeat(129) },
							{ type: "tool_use", id: "t3", name: "Read" },
						],
					},
				}),
			),
		);
		expect(result.kind === "session" && result.session.toolCalls).toEqual([
			{ tool: "Read", calls: 1, failures: 0 },
		]);
	});

	it("has no session to import in a readable file without any model response", async () => {
		expect(
			await parseTranscript(
				transcript(
					line({
						type: "user",
						sessionId: SESSION,
						timestamp: "2026-09-20T01:00:00Z",
						message: { role: "user", content: "x" },
					}),
				),
			),
		).toEqual({ kind: "empty", skippedLines: 0 });
	});

	// correlation.md「session import」: 読めない行はJSONのobjectでない行で、空の行も含む。
	it("counts a blank line as an unreadable line", async () =>
		expect(
			await parseTranscript(
				transcript(
					`${response("m1", "claude-a", "2026-09-20T01:00:00Z")}\n   \n`,
				),
			),
		).toMatchObject({ kind: "session", skippedLines: 2 }));

	// Windowsではchmod 0o000がreadを拒否せず、rootは権限bitを無視して読めるため、どちらも開けないfileを作れない。
	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"reports a file it cannot open as unreadable",
		async () => {
			const file = transcript(
				response("m1", "claude-a", "2026-09-20T01:00:00Z"),
			);
			chmodSync(file, 0o000);
			expect(await parseTranscript(file)).toEqual({
				kind: "unreadable",
				skippedLines: 0,
			});
		},
	);

	it("has a semantic version", () =>
		expect(PARSER_VERSION).toMatch(/^\d+\.\d+\.\d+$/));
});

// improvement-loop.md「読むもの」: harnessforce insightsはharnessforce importと同じ読み込み処理から、分析に使うeventの列を取り出す。
describe("parseTranscriptEvents", () => {
	const row = (fields: Record<string, unknown>) =>
		line({ sessionId: SESSION, cwd: "/work/acme-web", ...fields });
	const human = (timestamp: string, content: unknown, extra = {}) =>
		row({
			type: "user",
			timestamp,
			message: { role: "user", content },
			...extra,
		});
	const assistant = (timestamp: string, id: string, content: unknown[]) =>
		row({
			type: "assistant",
			timestamp,
			message: {
				id,
				model: "claude-a",
				usage: { input_tokens: 1, output_tokens: 1 },
				content,
			},
		});
	const toolResult = (
		timestamp: string,
		toolUseId: string,
		isError: boolean,
		extra = {},
	) =>
		row({
			type: "user",
			timestamp,
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: toolUseId,
						is_error: isError,
						content: [{ type: "text", text: "1 failed" }],
					},
				],
			},
			...extra,
		});

	it("keeps human prompts, responses, tool uses and tool results in order", async () => {
		const result = await parseTranscriptEvents(
			transcript(
				human("2026-09-20T01:00:00Z", "fix the login") +
					assistant("2026-09-20T01:00:01Z", "m1", [
						{
							type: "tool_use",
							id: "t1",
							name: "Bash",
							input: { command: "pnpm test" },
						},
					]) +
					toolResult("2026-09-20T01:00:02Z", "t1", true) +
					assistant("2026-09-20T01:00:03Z", "m2", [
						{ type: "tool_use", id: "t2", name: "Edit", input: {} },
					]) +
					toolResult("2026-09-20T01:00:04Z", "t2", true, {
						toolDenialKind: "user-rejected",
					}) +
					human("2026-09-20T01:00:10Z", [{ type: "text", text: "continue" }]),
			),
		);
		expect(result).toMatchObject({
			kind: "session",
			lines: 6,
			skippedLines: 0,
		});
		expect(result.kind === "session" && result.events).toEqual([
			{
				type: "prompt",
				ms: Date.parse("2026-09-20T01:00:00Z"),
				text: "fix the login",
			},
			{ type: "response", ms: Date.parse("2026-09-20T01:00:01Z") },
			{
				type: "tool_use",
				ms: Date.parse("2026-09-20T01:00:01Z"),
				id: "t1",
				name: "Bash",
				command: "pnpm test",
			},
			{
				type: "tool_result",
				ms: Date.parse("2026-09-20T01:00:02Z"),
				toolUseId: "t1",
				isError: true,
				isDenied: false,
				output: "1 failed",
			},
			{ type: "response", ms: Date.parse("2026-09-20T01:00:03Z") },
			{
				type: "tool_use",
				ms: Date.parse("2026-09-20T01:00:03Z"),
				id: "t2",
				name: "Edit",
			},
			{
				type: "tool_result",
				ms: Date.parse("2026-09-20T01:00:04Z"),
				toolUseId: "t2",
				isError: true,
				isDenied: true,
				denialKind: "user-rejected",
				output: "1 failed",
			},
			{
				type: "prompt",
				ms: Date.parse("2026-09-20T01:00:10Z"),
				text: "continue",
			},
		]);
	});

	it.each([
		["a meta row", { isMeta: true }, "hello"],
		["a subagent row", { isSidechain: true }, "hello"],
		["a compact summary", { isCompactSummary: true }, "hello"],
		[
			"a prompt that did not come from a human",
			{ origin: { kind: "task-notification" } },
			"hello",
		],
		["a system prompt", { promptSource: "system" }, "hello"],
		["an sdk prompt", { promptSource: "sdk" }, "hello"],
		["command output", {}, "<local-command-stdout>ok</local-command-stdout>"],
		["a task notification", {}, "<task-notification>done</task-notification>"],
		["an interruption", {}, "[Request interrupted by user]"],
		["an empty prompt", {}, "   "],
	])("does not treat %s as a human prompt", async (_, extra, content) => {
		const result = await parseTranscriptEvents(
			transcript(
				human("2026-09-20T01:00:00Z", content, extra) +
					assistant("2026-09-20T01:00:01Z", "m1", []),
			),
		);
		expect(
			result.kind === "session" &&
				result.events.filter((event) => event.type === "prompt"),
		).toEqual([]);
	});

	it("keeps the text of a prompt that also has an image", async () => {
		const result = await parseTranscriptEvents(
			transcript(
				human("2026-09-20T01:00:00Z", [
					{ type: "image", source: {} },
					{ type: "text", text: "look at this" },
				]) + assistant("2026-09-20T01:00:01Z", "m1", []),
			),
		);
		expect(result.kind === "session" && result.events[0]).toMatchObject({
			type: "prompt",
			text: "look at this",
		});
	});

	it("treats a typed prompt from a human origin as a human prompt", async () => {
		const result = await parseTranscriptEvents(
			transcript(
				human("2026-09-20T01:00:00Z", "go", {
					origin: { kind: "human" },
					promptSource: "typed",
				}) + assistant("2026-09-20T01:00:01Z", "m1", []),
			),
		);
		expect(result.kind === "session" && result.events[0]).toEqual({
			type: "prompt",
			ms: Date.parse("2026-09-20T01:00:00Z"),
			text: "go",
		});
	});

	it("reads the same metadata as harnessforce import and counts the lines it read", async () => {
		const events = await parseTranscriptEvents(FIXTURE);
		const imported = await parseTranscript(FIXTURE);
		expect(imported.kind === "session" && events.kind === "session").toBe(true);
		if (imported.kind !== "session" || events.kind !== "session") return;
		expect(events.session).toEqual(imported.session);
		expect(events.skippedLines).toBe(imported.skippedLines);
		expect(events.lines).toBe(19);
	});
});
