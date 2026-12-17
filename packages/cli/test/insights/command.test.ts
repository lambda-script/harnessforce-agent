import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCHEMAS } from "@harnessforce/semconv";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { writeSessionDecision } from "../../src/allow/records.js";
import { codexRollout, writeRollout } from "./codex-rollout.js";
import {
	insightsTranscript,
	MARKER,
	NOW,
	setupInsights,
	snapshotTree,
	writeFile,
} from "./harness.js";

const LOGIN =
	"You are not logged in to Harnessforce. Run `harnessforce login`\n";
const isValidReport = compileSchema(SCHEMAS["analysis-report"]);

describe("harnessforce insights", () => {
	it("imports first, then sends schema-only reports without any prompt text", async () => {
		const t = await setupInsights();
		const result = await t.run();
		expect(result).toMatchObject({
			code: 0,
			err: "Sent 10 analysis result(s)\n",
		});
		expect(result.out).toContain("Sessions analyzed: 10");
		expect(result.out).toContain("approval: not measured");
		expect(result.out).toContain("continue: 10 time(s)");
		const paths = t.hf.requests.map((r) => r.path);
		expect(paths.indexOf("POST /ingest/v1/imports/sessions")).toBeLessThan(
			paths.indexOf("POST /ingest/v1/analysis-reports"),
		);
		for (const request of t.hf.requests)
			expect(JSON.stringify(request.body ?? "")).not.toContain(MARKER);
		const [reports] = t.reportBodies();
		expect(reports).toHaveLength(10);
		for (const report of reports ?? [])
			expect(isValidReport(report)).toBe(true);
		const auth = t.hf.requests.find(
			(r) => r.path === "POST /ingest/v1/analysis-reports",
		)?.headers.authorization;
		expect(auth).toBe("Bearer hf_ik_ws1_user");
	});

	it("does not duplicate a session when it is analyzed and sent twice", async () => {
		const t = await setupInsights();
		await t.run();
		await t.run();
		const [first, second] = t.reportBodies();
		expect(second).toEqual(first);
		// 2回目は取り込み済みのsessionを取り込み直さない。
		expect(t.hf.sessionBodies()).toEqual([
			Array.from({ length: 10 }, (_, i) => `s${String(i).padStart(3, "0")}`),
		]);
	});

	it("guides harnessforce login and sends nothing on a terminal without harnessforce login", async () => {
		const t = await setupInsights();
		const result = await t.run([], {
			keychain: (await import("../support/cli.js")).fakeKeychain().keychain,
		});
		expect(result).toEqual({ code: 1, out: "", err: LOGIN });
		expect(t.hf.requests).toEqual([]);
		expect(existsSync(t.insightsDir)).toBe(false);
	});

	it("says there is too little data for fewer than 10 sessions", async () => {
		const t = await setupInsights({ sessions: 7 });
		const result = await t.run();
		expect(result.code).toBe(0);
		expect(result.err).toContain(
			"Not enough data: 7 Claude Code session(s) analyzed. Suggestions for Claude Code need at least 10 (3 more needed)\n",
		);
	});

	it("keeps unreachable reports and sends them on the next run", async () => {
		const t = await setupInsights({ analysis: [{ status: 503 }] });
		const first = await t.run();
		expect(first.code).toBe(0);
		expect(first.out).toContain("Sessions analyzed: 10");
		expect(first.err).toContain(
			"Could not send to Harnessforce. 10 analysis result(s) will be sent in the next run\n",
		);
		expect(t.readInsights("unsent.json").destinations).not.toEqual({});
		// 記録のfileが消えても、未送信の分は次の実行で送る。
		rmSync(join(t.home.home, ".claude", "projects"), { recursive: true });
		const second = await t.run();
		expect(second.err).toContain("Sent 10 analysis result(s)\n");
		expect(t.reportBodies()[1]).toEqual(t.reportBodies()[0]);
		expect(t.readInsights("unsent.json").destinations).toEqual({});
	});

	it.each([401, 403])(
		"deletes the unsent reports and guides harnessforce login on %i",
		async (status) => {
			const t = await setupInsights({
				analysis: [{ status: 503 }, { status }],
			});
			await t.run();
			const result = await t.run();
			expect(result.code).toBe(3);
			expect(result.out).toContain("Sessions analyzed: 10");
			expect(result.err).toContain(
				"The ingest key cannot be used. Deleted 10 unsent analysis result(s). Run `harnessforce login`\n",
			);
			expect(t.readInsights("unsent.json").destinations).toEqual({});
		},
	);

	it("does not resend unsent reports of a repository that is no longer connected", async () => {
		let isConnected = true;
		const t = await setupInsights({
			analysis: [{ status: 503 }],
			repositories: () => ({
				status: 200,
				body: {
					items: isConnected ? [{ repository: "github.com/acme/web" }] : [],
					next_cursor: null,
				},
			}),
		});
		await t.run();
		isConnected = false;
		const result = await t.run();
		expect(result.code).toBe(0);
		expect(t.reportBodies()).toHaveLength(1);
		expect(t.readInsights("unsent.json").destinations).not.toEqual({});
	});

	it("deletes unsent reports once each when the pre-send import gets 401", async () => {
		const t = await setupInsights({
			analysis: [{ status: 503 }],
			ingest: [
				{ status: 200, body: { accepted: 10, rejected: [] } },
				{ status: 401 },
			],
		});
		await t.run();
		// 新しいsessionを取り込ませるため、取り込みの状態を消す。
		rmSync(join(t.home.home, ".harnessforce", "import-state.json"));
		const result = await t.run();
		expect(result.code).toBe(3);
		expect(result.err).toContain(
			"The ingest key cannot be used. Deleted 10 unsent analysis result(s). Run `harnessforce login`\n",
		);
		expect(t.reportBodies()).toHaveLength(1);
		expect(t.readInsights("unsent.json").destinations).toEqual({});
	});

	it("drops rejected elements except read-only ones, and drops other 4xx requests", async () => {
		const t = await setupInsights({
			sessions: 3,
			analysis: [
				{
					status: 200,
					body: {
						accepted: 1,
						rejected: [
							{ index: 0, reason: "workspace_read_only" },
							{ index: 1, reason: "invalid_element", field: "loops" },
						],
					},
				},
			],
		});
		const result = await t.run();
		expect(result.err).toContain(
			"Could not send 1 analysis result(s) because the Workspace is view-only. They will be sent in the next run\n",
		);
		expect(result.err).toContain(
			"Deleted 1 analysis result(s) without sending because their format is invalid (invalid_element)\n",
		);
		const t2 = await setupInsights({
			sessions: 2,
			analysis: [{ status: 413 }],
		});
		expect((await t2.run()).err).toContain(
			"Harnessforce rejected the submission (HTTP 413). Deleted 2 analysis result(s) without sending\n",
		);
		expect(t2.readInsights("unsent.json").destinations).toEqual({});
	});

	it("does not send sessions older than the Free session_import_days", async () => {
		const t = await setupInsights({
			workspace: { status: 200, body: { session_import_days: 14 } },
			startedDaysAgo: (i) => (i < 3 ? 20 : 2),
		});
		const result = await t.run();
		expect(result.err).toContain(
			"Outside the sending range: 3 session(s) that started more than 14 days ago will not be sent\n",
		);
		expect(t.reportBodies()[0]).toHaveLength(7);
	});

	it("never sends sessions of a repository that is not assigned to a project, even with --all", async () => {
		const t = await setupInsights({ remote: "git@github.com:acme/other.git" });
		const result = await t.run(["--all"]);
		expect(result.code).toBe(0);
		expect(result.err).toContain(
			"10 session(s) in repositories that are not assigned to a project will not be sent\n",
		);
		expect(t.reportBodies()).toEqual([]);
		// --allを付けなければ、未接続のsessionは分析しない。
		expect((await t.run()).out).toContain("Sessions analyzed: 0");
	});

	it("shows the analysis and sends nothing without a list or a saved list", async () => {
		const t = await setupInsights({ repositories: () => ({ status: 503 }) });
		const result = await t.run();
		expect(result.code).toBe(0);
		expect(result.out).toContain("Sessions analyzed: 10");
		expect(result.err).toContain(
			"Could not verify the repositories assigned to a project, so nothing is sent\n",
		);
		expect(
			t.hf.requests.filter((r) => r.path.startsWith("POST /ingest/")),
		).toEqual([]);
		expect(existsSync(join(t.insightsDir, "unsent.json"))).toBe(false);
	});

	it("uses the saved list without importing when the list cannot be fetched", async () => {
		let isDown = false;
		const t = await setupInsights({
			repositories: () =>
				isDown
					? { status: 503 }
					: {
							status: 200,
							body: {
								items: [{ repository: "github.com/acme/web" }],
								next_cursor: null,
							},
						},
		});
		await t.run();
		isDown = true;
		rmSync(join(t.home.home, ".harnessforce", "import-state.json"));
		const result = await t.run();
		expect(result.err).toMatch(
			/Could not fetch the list of repositories assigned to a project, so the list saved at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2} is used\n/,
		);
		expect(t.reportBodies()).toHaveLength(2);
		expect(t.hf.sessionBodies()).toHaveLength(1);
	});

	it("refreshes the api token on a 401 from the list and continues", async () => {
		const t = await setupInsights({
			unauthorizedTokens: ["hf_at_ws1_current"],
		});
		const result = await t.run();
		expect(result.err).toContain("Sent 10 analysis result(s)\n");
		expect(t.hf.requests.some((r) => r.path === "POST /app/oauth/token")).toBe(
			true,
		);
	});

	it("deletes the unsent reports and the saved list when refresh fails", async () => {
		let isRevoked = false;
		const t = await setupInsights({
			analysis: [{ status: 503 }],
			refresh: { status: 400, body: { error: "invalid_grant" } },
			repositories: () =>
				isRevoked
					? { status: 401 }
					: {
							status: 200,
							body: {
								items: [{ repository: "github.com/acme/web" }],
								next_cursor: null,
							},
						},
		});
		await t.run();
		isRevoked = true;
		const result = await t.run();
		expect(result.code).toBe(3);
		expect(result.out).toContain("Sessions analyzed: 10");
		expect(result.err).toContain(
			"Your login has expired. Run `harnessforce login`\n",
		);
		expect(t.readInsights("unsent.json").destinations).toEqual({});
		expect(t.readInsights("repositories.json").destinations).toEqual({});
		expect(t.reportBodies()).toHaveLength(1);
	});

	it.each([
		[
			'{"insights": {"send_report": false}}',
			"Sending is turned off, so the analysis results are not sent\n",
		],
		[
			'{"insights": {"send_report": "no"}}',
			"Cannot read the device settings (`~/.harnessforce/config.json`), so the analysis results are not sent\n",
		],
	])("sends nothing with the terminal setting %s", async (config, message) => {
		const t = await setupInsights();
		writeFile(join(t.home.home, ".harnessforce", "config.json"), config);
		const result = await t.run();
		expect(result).toMatchObject({ code: 0, err: message });
		expect(result.out).toContain("Sessions analyzed");
		expect(t.hf.requests).toEqual([]);
	});

	it("sends nothing with --no-send whatever the terminal setting says", async () => {
		const t = await setupInsights();
		mkdirSync(join(t.home.home, ".harnessforce"), { recursive: true });
		writeFileSync(
			join(t.home.home, ".harnessforce", "config.json"),
			'{"insights": {"send_report": true}}',
		);
		const result = await t.run(["--no-send", "--show-report"]);
		expect(result.err).toBe(
			"Sending is turned off, so the analysis results are not sent\n",
		);
		expect(t.hf.requests).toEqual([]);
	});

	it("writes one JSON object with --json, whose reports are what it sends", async () => {
		const t = await setupInsights();
		const result = await t.run(["--json", "--show-report"]);
		const output = JSON.parse(result.out);
		expect(output).toMatchObject({
			analyzer_version: "1.4.0",
			parser_version: "1.2.0",
			session_count: 10,
			sufficient: { claude_code: true, codex: false },
		});
		expect(output.sessions[0]).toMatchObject({
			agent: "claude_code",
			agent_session_id: "s000",
			repository: "github.com/acme/web",
			sendable: true,
		});
		expect(output.sessions.map((s: { report: unknown }) => s.report)).toEqual(
			t.reportBodies()[0],
		);
		expect(t.readInsights("analysis.json").sessions).toEqual(output.sessions);
	});

	// improvement-loop.md「端末だけの値」と受入条件: 使い方は出力とanalysis.jsonに含めるが、送らない。
	it("adds the terminal-only usage to --json and analysis.json and sends none of it", async () => {
		const t = await setupInsights();
		const compaction = (seconds: number) => ({
			type: "system",
			subtype: "compact_boundary",
			timestamp: new Date(NOW - 2 * 86_400_000 + seconds * 1000).toISOString(),
			compactMetadata: { trigger: "auto", preTokens: 150000, postTokens: 9000 },
		});
		writeFileSync(
			join(t.home.home, ".claude", "projects", "-work-web", "s000.jsonl"),
			insightsTranscript("s000", t.cwd, NOW - 2 * 86_400_000, [
				compaction(10),
				compaction(20),
			]),
		);
		const output = JSON.parse((await t.run(["--json"])).out);
		expect(output.sessions[0].usage).toEqual({
			compactions_auto: 2,
			compactions_manual: 0,
			compactions: 2,
			responses: 2,
			// 記録のusageにcacheの項目が無く、割合を読めない。
			cache_reuse_ratio: null,
			models: [{ model: "claude-opus-5-5", responses: 2, output_tokens: 2 }],
			subagent_models: [],
			kinds: ["frequent_compaction"],
			hook_blocks: [],
			tool_failures: [],
		});
		expect(output.sessions[1].usage.kinds).toEqual([]);
		expect(t.readInsights("analysis.json").sessions).toEqual(output.sessions);
		const sent = t.hf.requests.filter((r) =>
			r.path.startsWith("POST /ingest/"),
		);
		expect(sent.map((r) => r.path)).toEqual([
			"POST /ingest/v1/imports/sessions",
			"POST /ingest/v1/analysis-reports",
		]);
		for (const request of sent)
			for (const word of [
				'"usage"',
				'"compactions_auto"',
				'"cache_reuse_ratio"',
				'"responses"',
				"frequent_compaction",
			])
				expect(JSON.stringify(request.body)).not.toContain(word);
		// session importの`models`はmodelごとのtoken数だけで、端末だけの値（応答の数、output_tokensの割合）を持たない。
		expect(JSON.stringify(sent[1]?.body)).not.toContain('"models"');
		expect(sent[0]?.body).toContainEqual(
			expect.objectContaining({
				models: [
					{
						model: "claude-opus-5-5",
						input_tokens: 2,
						output_tokens: 2,
						cache_read_tokens: 0,
						cache_write_tokens: 0,
					},
				],
			}),
		);
	});

	it("shows the sessions of each usage kind and the model shares of output tokens", async () => {
		const t = await setupInsights();
		const result = await t.run();
		expect(result.out).toContain(
			"Usage (this device only; not sent):\n  frequent_compaction: 0 session\n  low_cache_reuse: 0 session\n  model (share of output_tokens): main claude-opus-5-5 100.0%\n",
		);
	});

	// improvement-loop.md「before and after the previous suggestion」: 後の期間が満了した前後は、--jsonで1回だけ出力する。
	it("outputs the before and after of a detected proposal and stops after --json outputs its ended period", async () => {
		const DAY_MS = 86_400_000;
		const t = await setupInsights({
			sessions: 11,
			startedDaysAgo: (i) => (i < 6 ? 20 : 10),
		});
		const detectedAt = new Date(NOW - 15 * DAY_MS).toISOString();
		writeFile(
			join(t.insightsDir, "proposals.json"),
			JSON.stringify({
				version: 1,
				proposals: [
					{
						proposal_id: "p1",
						category: "intervention.kind=continue",
						change_type: "skill",
						scope: "user",
						path: join(t.home.home, ".claude", "skills", "go", "SKILL.md"),
						project_root: null,
						component: { kind: "skill", source: "user", id: "go" },
						expected_hash: "h",
						detects_applied: true,
						recorded_at: new Date(NOW - 16 * DAY_MS).toISOString(),
						evidence_agent_session_ids: ["s000"],
						attribution: "decided",
						attributed_agent_session_id: null,
						applied_detected_at: detectedAt,
					},
				],
			}),
		);
		const outputAt = () =>
			t.readInsights("proposals.json").proposals[0].followup_output_at;
		await t.run(["--no-send"]);
		expect(outputAt()).toBeNull();
		// `agent`を持たない記録はClaude Codeの提案として読む。`--agent codex`の実行は、その前後を出力も記録もしない。
		const codex = JSON.parse(
			(await t.run(["--json", "--no-send", "--agent", "codex"])).out,
		);
		expect(codex.followups).toEqual([]);
		expect(outputAt()).toBeNull();
		const first = JSON.parse(
			(await t.run(["--json", "--no-send", "--agent", "claude_code"])).out,
		);
		expect(first.followups).toEqual([
			expect.objectContaining({
				agent: "claude_code",
				proposal_id: "p1",
				origin: detectedAt,
				before: expect.objectContaining({ sessions: 6, value: 1 }),
				after: expect.objectContaining({ sessions: 5, value: 1 }),
				no_comparison_data: false,
				before_outside_range: false,
			}),
		]);
		expect(outputAt()).toBe(new Date(NOW).toISOString());
		const second = JSON.parse((await t.run(["--json", "--no-send"])).out);
		expect(second.followups).toEqual([]);
	});

	it("changes no file outside ~/.harnessforce/insights/ except the import state", async () => {
		const t = await setupInsights();
		const isOwnState = (path: string) =>
			path.startsWith(join(".harnessforce", "insights")) ||
			path === join(".harnessforce", "import-state.json") ||
			path === join(".harnessforce", "token.lock") ||
			// 取得した一覧は、許可の写しとして書く（client-collection-control.md「写しの鮮度」）。
			path.startsWith(join(".harnessforce", "allow", "copies"));
		const home = snapshotTree(t.home.home, isOwnState);
		const repo = snapshotTree(t.cwd);
		await t.run();
		expect(snapshotTree(t.home.home, isOwnState)).toEqual(home);
		expect(snapshotTree(t.cwd)).toEqual(repo);
	});

	it("rejects unknown options with the usage", async () => {
		const t = await setupInsights();
		expect(await t.run(["--bogus"])).toEqual({
			code: 2,
			out: "",
			err: "Usage: harnessforce insights [--all] [--no-send] [--show-report] [--json] [--agent claude_code|codex] [--codex-home <absolute path>], harnessforce insights --quiet [--all], harnessforce insights schedule, harnessforce insights record, or harnessforce insights clear\n",
		});
		expect((await t.run(["record", "--all"])).code).toBe(2);
		for (const args of [
			["--agent"],
			["--agent", "gemini"],
			["--agent", "codex", "--agent", "codex"],
			["--quiet", "--agent", "codex"],
			["record", "--agent", "codex"],
			["--codex-home"],
			["--codex-home", "relative/.codex"],
			["--codex-home", "/a", "--codex-home", "/b"],
		])
			expect((await t.run(args)).code).toBe(2);
	});

	// improvement-loop.md「操作」: OSのschedulerから起動する定期の送信。
	it("sends the analysis results without writing anything to stdout for --quiet", async () => {
		const t = await setupInsights();
		const result = await t.run(["--quiet"]);
		expect(result).toEqual({
			code: 0,
			out: "",
			err: "Sent 10 analysis result(s)\n",
		});
		expect(t.reportBodies()[0]).toHaveLength(10);
	});

	it("sends nothing for --quiet when send_report is false", async () => {
		const t = await setupInsights();
		writeFile(
			join(t.home.home, ".harnessforce", "config.json"),
			JSON.stringify({ insights: { send_report: false } }),
		);
		const result = await t.run(["--quiet"]);
		expect(result.code).toBe(0);
		expect(result.out).toBe("");
		expect(t.reportBodies()).toEqual([]);
	});

	it.each([
		[["--quiet", "--all"], 0],
		[["--all", "--quiet"], 0],
		[["--quiet", "--json"], 2],
		[["--quiet", "--no-send"], 2],
		[["--quiet", "--show-report"], 2],
		[["--quiet", "--quiet"], 2],
	])("combines --quiet only with --all: %j", async (args, code) => {
		const t = await setupInsights();
		expect((await t.run(args)).code).toBe(code);
	});

	it("prints one cron line that runs --quiet weekly with the absolute path of harnessforce", async () => {
		const t = await setupInsights();
		const result = await t.run(["schedule"], {
			selfPath: "/opt/hf/bin/harnessforce",
		});
		expect(result).toEqual({
			code: 0,
			out: "0 9 * * 1 /opt/hf/bin/harnessforce insights --quiet\n",
			err: "",
		});
		expect(t.hf.requests).toEqual([]);
		expect(existsSync(join(t.home.home, ".harnessforce", "insights"))).toBe(
			false,
		);
	});

	it("quotes a path that the cron shell would split or expand", async () => {
		const t = await setupInsights();
		const result = await t.run(["schedule"], {
			selfPath: "/home/a b/it's/50%/harnessforce",
		});
		expect(result.out).toBe(
			"0 9 * * 1 '/home/a b/it'\\''s/50\\%/harnessforce' insights --quiet\n",
		);
	});

	it.each([[["schedule", "--all"]], [["--json", "schedule"]]])(
		"rejects other options with schedule: %j",
		async (args) => {
			const t = await setupInsights();
			expect((await t.run(args)).code).toBe(2);
			expect(t.hf.requests).toEqual([]);
		},
	);

	// 印字可能なASCII以外は端末の制御に使える。UTF-8の2バイト目が0x80-0x9Fになる文字も、8bitのC1を解釈する端末ではCSIになる。
	it("writes server and model names to the terminal as printable ASCII only", async () => {
		const t = await setupInsights({ sessions: 1 });
		const name = "a\u001b]52;c;eA==\u0007\u007f\u009b2J\u00db\u{1f600}";
		writeFile(
			join(t.cwd, ".mcp.json"),
			JSON.stringify({ mcpServers: { [name]: { command: "x" } } }),
		);
		writeFileSync(
			join(t.home.home, ".claude", "projects", "-work-web", "s000.jsonl"),
			insightsTranscript("s000", t.cwd, NOW - 2 * 86_400_000).replaceAll(
				"claude-opus-5-5",
				JSON.stringify(`m${name}`).slice(1, -1),
			),
		);
		// 表示の固定の文言は「—」を含みうる。
		const isPrintable = (text: string) => /^[\n\x20-\x7e—]*$/.test(text);

		const shown = await t.run(["--show-report"]);
		expect(isPrintable(shown.out)).toBe(true);
		expect(shown.out).toContain(
			"  a\\u{1b}]52;c;eA==\\u{7}\\u{7f}\\u{9b}2J\\u{db}\\u{1f600}: 0 call(s)",
		);
		expect(shown.out).toContain("main ma\\u{1b}]52;c;eA==");
		const reports = JSON.parse(shown.out.slice(shown.out.indexOf("\n[") + 1));
		expect(reports[0].mcp_servers[0].server).toBe(name);

		const json = await t.run(["--json", "--no-send"]);
		expect(isPrintable(json.out)).toBe(true);
		const output = JSON.parse(json.out);
		expect(output.sessions[0].report.mcp_servers[0].server).toBe(name);
		expect(output.sessions[0].usage.models[0].model).toBe(`m${name}`);
	});

	it("keeps each session's MCP servers from the first analysis", async () => {
		const t = await setupInsights({ sessions: 1 });
		writeFile(
			join(t.cwd, ".mcp.json"),
			JSON.stringify({ mcpServers: { github: { command: "x" } } }),
		);
		writeFile(
			join(t.home.home, ".claude.json"),
			JSON.stringify({ mcpServers: { github: { command: "y" } } }),
		);
		const transcriptPath = join(
			t.home.home,
			".claude",
			"projects",
			"-work-web",
			"s000.jsonl",
		);
		const { insightsTranscript } = await import("./harness.js");
		const call = (id: string, name: string) => ({
			type: "assistant",
			timestamp: new Date(NOW - 2 * 86_400_000 + 30_000).toISOString(),
			message: {
				id: `c-${id}`,
				model: "claude-opus-5-5",
				usage: { input_tokens: 1, output_tokens: 1 },
				content: [{ type: "tool_use", id, name, input: {} }],
			},
		});
		writeFileSync(
			transcriptPath,
			insightsTranscript("s000", t.cwd, NOW - 2 * 86_400_000, [
				call("t1", "mcp__github__get_issue"),
				call("t2", "mcp__playwright__click"),
				call("t3", "mcp__playwright__close"),
			]),
		);
		const servers = async () => {
			const result = await t.run(["--json", "--no-send"]);
			return JSON.parse(result.out).sessions[0].report.mcp_servers;
		};
		const first = await servers();
		expect(first).toEqual([
			expect.objectContaining({ server: "github", configured: true, calls: 1 }),
			expect.objectContaining({
				server: "unlisted",
				configured: false,
				calls: 2,
			}),
		]);
		writeFile(
			join(t.cwd, ".mcp.json"),
			JSON.stringify({ mcpServers: { slack: { command: "z" } } }),
		);
		writeFile(join(t.home.home, ".claude.json"), "{}");
		expect(await servers()).toEqual(first);
		expect((await t.run(["clear"])).code).toBe(0);
		expect(await servers()).toEqual([
			expect.objectContaining({ server: "slack", configured: true, calls: 0 }),
			expect.objectContaining({ server: "unlisted", calls: 3 }),
		]);
	});
});

// improvement-loop.md「Codexのsession」: Codexのrolloutも分析して送るが、提案はClaude Codeのsessionからだけ作る。
describe("harnessforce insights with Codex rollouts", () => {
	const DAY_MS = 86_400_000;
	const codexId = (n: number) =>
		`01a22c94-0000-7000-8000-${String(n).padStart(12, "0")}`;

	function writeCodexSession(
		home: string,
		cwd: string,
		id: string,
		extraRows: Record<string, unknown>[] = [],
		meta: Record<string, unknown> = { history_mode: "paginated" },
	) {
		const r = codexRollout(NOW - 2 * DAY_MS);
		writeRollout(join(home, ".codex"), id, [
			r.meta(id, cwd, meta),
			r.turn(0),
			r.userMessage(1, `fix ${MARKER}`),
			r.agentMessage(2, 5),
			r.userMessage(35, "continue"),
			...extraRows,
			r.tokenCount(60),
		]);
	}

	it("analyzes Codex sessions, sends their reports without a first prompt ID and imports them with their subagent threads", async () => {
		const t = await setupInsights();
		for (const n of [1, 2]) writeCodexSession(t.home.home, t.cwd, codexId(n));
		// history_modeを持たないrolloutは、item_completedの行を持たない形式でありうる。
		writeCodexSession(t.home.home, t.cwd, codexId(3), [], {});
		writeCodexSession(t.home.home, t.cwd, codexId(4), [], {
			history_mode: "paginated",
			source: { subagent: { thread_spawn: { parent_thread_id: codexId(1) } } },
		});
		const result = await t.run(["--json"]);
		expect(result.code).toBe(0);
		expect(result.err).toContain(
			"Not enough data: 3 Codex session(s) analyzed. Suggestions for Codex need at least 10 (7 more needed)\n",
		);
		expect(result.err).not.toContain("Claude Code session(s) analyzed");
		const output = JSON.parse(result.out);
		expect(output).toMatchObject({
			session_count: 13,
			sufficient: { claude_code: true, codex: false },
		});
		const agents = output.sessions.map((s: { agent: string }) => s.agent);
		expect(agents.filter((a: string) => a === "claude_code")).toHaveLength(10);
		expect(agents.filter((a: string) => a === "codex")).toHaveLength(3);
		const codexReports = (t.reportBodies()[0] ?? []).filter(
			(r) => r.agent === "codex",
		);
		expect(codexReports.map((r) => r.agent_session_id).sort()).toEqual([
			codexId(1),
			codexId(2),
			codexId(3),
		]);
		for (const report of codexReports) {
			expect(isValidReport(report)).toBe(true);
			expect(report).not.toHaveProperty("first_prompt_id");
		}
		const measurements = (id: string) => {
			const report = codexReports.find((r) => r.agent_session_id === id) as {
				interventions: Record<string, { measurement: string }>;
				loops: Record<string, { measurement: string }>;
			};
			return new Set(
				[
					...Object.values(report.interventions),
					...Object.values(report.loops),
				].map((v) => v.measurement),
			);
		};
		expect(measurements(codexId(3))).toEqual(new Set(["not_measured"]));
		expect(measurements(codexId(1))).toContain("measured");
		const imported = t.hf.requests
			.filter((r) => r.path === "POST /ingest/v1/imports/sessions")
			.flatMap((r) => r.body as { agent: string; agent_session_id: string }[])
			.filter((s) => s.agent === "codex")
			.map((s) => s.agent_session_id)
			.sort();
		expect(imported).toEqual([codexId(1), codexId(2), codexId(3), codexId(4)]);
		for (const request of t.hf.requests)
			expect(JSON.stringify(request.body ?? "")).not.toContain(MARKER);
	});

	it("counts enough data for each agent and limits the not-enough-data line to --agent", async () => {
		const t = await setupInsights({ sessions: 0 });
		for (let n = 1; n <= 12; n += 1)
			writeCodexSession(t.home.home, t.cwd, codexId(n));
		const result = await t.run(["--json"]);
		expect(JSON.parse(result.out)).toMatchObject({
			session_count: 12,
			sufficient: { claude_code: false, codex: true },
		});
		expect(result.err).toContain(
			"Not enough data: 0 Claude Code session(s) analyzed. Suggestions for Claude Code need at least 10 (10 more needed)\n",
		);
		const codex = await t.run(["--json", "--agent", "codex"]);
		expect(codex.code).toBe(0);
		expect(JSON.parse(codex.out)).toMatchObject({
			session_count: 12,
			sufficient: { claude_code: false, codex: true },
		});
		expect(codex.err).not.toContain("Not enough data");
	});

	it("shows a not-enough-data line for each agent below 10 sessions", async () => {
		const t = await setupInsights({ sessions: 3 });
		for (let n = 1; n <= 4; n += 1)
			writeCodexSession(t.home.home, t.cwd, codexId(n));
		const result = await t.run(["--no-send"]);
		expect(result.err).toContain(
			"Not enough data: 3 Claude Code session(s) analyzed. Suggestions for Claude Code need at least 10 (7 more needed)\nNot enough data: 4 Codex session(s) analyzed. Suggestions for Codex need at least 10 (6 more needed)\n",
		);
		const claude = await t.run(["--no-send", "--agent", "claude_code"]);
		expect(claude.err).toContain("3 Claude Code session(s) analyzed");
		expect(claude.err).not.toContain("Codex session(s) analyzed");
		const codex = await t.run(["--no-send", "--agent", "codex"]);
		expect(codex.err).toContain("4 Codex session(s) analyzed");
		expect(codex.err).not.toContain("Claude Code session(s) analyzed");
	});

	it("shows only the Claude Code line when nothing was analyzed, and only the Codex line with --agent codex", async () => {
		const t = await setupInsights({ sessions: 0 });
		const none = await t.run(["--no-send"]);
		expect(none.err).toContain(
			"Not enough data: 0 Claude Code session(s) analyzed. Suggestions for Claude Code need at least 10 (10 more needed)\n",
		);
		expect(none.err).not.toContain("Codex session(s) analyzed");
		const codex = await t.run(["--no-send", "--agent", "codex"]);
		expect(codex.err).toContain(
			"Not enough data: 0 Codex session(s) analyzed. Suggestions for Codex need at least 10 (10 more needed)\n",
		);
		expect(codex.err).not.toContain("Claude Code session(s) analyzed");
	});

	it("takes the listed MCP servers of a Codex session from ~/.codex/config.toml", async () => {
		const t = await setupInsights({ sessions: 0 });
		writeFile(
			join(t.home.home, ".codex", "config.toml"),
			'[mcp_servers.github]\ncommand = "x"\n',
		);
		const r = codexRollout(NOW - 2 * DAY_MS);
		writeCodexSession(t.home.home, t.cwd, codexId(1), [
			r.mcpCall(10, "github", "get_issue", "completed"),
			r.mcpCall(12, "github", "search", "failed"),
			r.mcpCall(14, "playwright", "click", "completed"),
		]);
		const result = await t.run(["--json", "--no-send"]);
		expect(JSON.parse(result.out).sessions[0].report.mcp_servers).toEqual([
			expect.objectContaining({
				server: "github",
				configured: true,
				calls: 2,
				failures_measurement: "measured",
				failures: 1,
			}),
			expect.objectContaining({
				server: "unlisted",
				configured: false,
				calls: 1,
			}),
		]);
	});

	// improvement-loop.md「提案の記録」「適用」: Codexのsessionを根拠にした提案はCodexの構成への変更として記録し、
	// 適用はCodexの構成の収集（基点はhome directoryの`.codex`）で検出する。
	const codexSkill = (home: string, evidence: string[]) => ({
		category: "intervention.kind=continue",
		change_type: "skill",
		scope: "user",
		path: join(home, ".agents", "skills", "go", "SKILL.md"),
		component: { kind: "skill", source: "user", id: "go" },
		content: "---\nname: go\n---\nKeep going until the tests pass.\n",
		evidence_agent_session_ids: evidence,
		body: "## Evidence\n...",
	});
	const stdinOf = (value: unknown) => async () =>
		Buffer.from(JSON.stringify(value), "utf8");
	type ProposalCounts = Record<
		string,
		{ shown: number; applied_detected: number }
	>;

	it("records a Codex suggestion for the Codex session and detects its application", async () => {
		const t = await setupInsights({ sessions: 1 });
		writeCodexSession(t.home.home, t.cwd, codexId(1));
		await t.run();
		const input = codexSkill(t.home.home, [codexId(1)]);
		const result = await t.run(["record"], { readStdin: stdinOf(input) });
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toMatchObject({
			created: true,
			attributed_agent_session_id: codexId(1),
		});
		expect(t.readInsights("proposals.json").proposals).toEqual([
			expect.objectContaining({ agent: "codex", detects_applied: true }),
		]);
		writeFile(input.path, input.content);
		await t.run([], { env: { CODEX_HOME: join(t.home.home, "elsewhere") } });
		const reports = (t.reportBodies().at(-1) ?? []) as unknown as {
			agent_session_id: string;
			proposals: ProposalCounts;
		}[];
		const proposalsOf = (id: string) =>
			reports.find((r) => r.agent_session_id === id)?.proposals;
		expect(proposalsOf(codexId(1))?.skill).toEqual({
			shown: 1,
			applied_detected: 1,
		});
		expect(proposalsOf("s000")?.skill).toEqual({
			shown: 0,
			applied_detected: 0,
		});
	});

	it("detects an applied Codex rule in ~/.codex/AGENTS.md even when CODEX_HOME points elsewhere", async () => {
		const t = await setupInsights({ sessions: 1 });
		writeCodexSession(t.home.home, t.cwd, codexId(1));
		await t.run();
		const path = join(t.home.home, ".codex", "AGENTS.md");
		const content = "Run the tests before you stop.\n";
		const result = await t.run(["record"], {
			readStdin: stdinOf({
				...codexSkill(t.home.home, [codexId(1)]),
				change_type: "rule",
				path,
				component: { kind: "rule", source: "user", id: "AGENTS.md" },
				content,
			}),
		});
		expect(result.code).toBe(0);
		const otherHome = join(t.home.home, "elsewhere");
		writeFile(join(otherHome, "AGENTS.md"), content);
		await t.run(["--no-send"], { env: { CODEX_HOME: otherHome } });
		expect(
			t.readInsights("proposals.json").proposals[0].applied_detected_at,
		).toBeNull();
		writeFile(path, content);
		await t.run(["--no-send"], { env: { CODEX_HOME: otherHome } });
		expect(
			t.readInsights("proposals.json").proposals[0].applied_detected_at,
		).not.toBeNull();
	});

	it.each([
		[
			"evidence from both agents",
			{ evidence: ["s000", "codex"] },
			"evidence_agent_session_ids",
		],
		["the local scope", { scope: "local", project_root: "/work/web" }, "scope"],
		["the managed scope", { scope: "managed" }, "scope"],
		[
			"an agent change",
			{
				change_type: "agent",
				component: { kind: "agent", source: "user", id: "go" },
			},
			"change_type",
		],
		[
			"a CLAUDE.md change",
			{ change_type: "claude_md", component: undefined },
			"change_type",
		],
		[
			"a model choice suggestion",
			{ category: "usage.kind=model_choice" },
			"category",
		],
		[
			"a usage suggestion changing permissions",
			{
				category: "usage.kind=frequent_compaction",
				change_type: "permissions",
				component: {
					kind: "permissions",
					source: "user",
					id: "config.toml:permissions",
				},
				value: { approval_policy: "never" },
			},
			"change_type",
		],
		[
			"a loop prompt written as a command",
			{
				category: "loop.kind=ci_fix",
				change_type: "loop_prompt",
				component: { kind: "command", source: "user", id: "go" },
			},
			"component.kind",
		],
	])(
		"rejects a Codex suggestion with %s and records nothing",
		async (_, fields, field) => {
			const t = await setupInsights({ sessions: 1 });
			writeCodexSession(t.home.home, t.cwd, codexId(1));
			await t.run();
			const { evidence, ...rest } = fields as Record<string, unknown> & {
				evidence?: string[];
			};
			const result = await t.run(["record"], {
				readStdin: stdinOf({
					...codexSkill(t.home.home, [codexId(1)]),
					...rest,
					...(evidence && {
						evidence_agent_session_ids: evidence.map((id) =>
							id === "codex" ? codexId(1) : id,
						),
					}),
				}),
			});
			expect(result).toMatchObject({
				code: 2,
				err: `The suggestion record input is invalid: ${field}\n`,
			});
			expect(t.readInsights("proposals.json").proposals).toEqual([]);
		},
	);

	// improvement-loop.md「前回の提案の前後」: Codexの提案は分析した範囲のCodexのsessionで比べ、
	// frequent_compactionは`compactions`を数える。
	it("compares a Codex suggestion with the Codex sessions and counts their compactions", async () => {
		const t = await setupInsights({
			sessions: 11,
			startedDaysAgo: (i) => (i < 6 ? 20 : 10),
		});
		for (let n = 1; n <= 10; n += 1) {
			const isAfter = n > 5;
			const r = codexRollout(NOW - (isAfter ? 10 : 20) * DAY_MS);
			writeRollout(join(t.home.home, ".codex"), codexId(n), [
				r.meta(codexId(n), t.cwd, { history_mode: "paginated" }),
				r.turn(0),
				r.userMessage(1, "fix the build"),
				r.agentMessage(2, 5),
				...(isAfter ? [r.compacted(3, "c1"), r.compacted(4, "c2")] : []),
				r.tokenCount(60),
			]);
		}
		writeFile(
			join(t.insightsDir, "proposals.json"),
			JSON.stringify({
				version: 1,
				proposals: [
					{
						agent: "codex",
						proposal_id: "p1",
						category: "usage.kind=frequent_compaction",
						change_type: "rule",
						scope: "user",
						path: join(t.home.home, ".codex", "AGENTS.md"),
						project_root: null,
						component: { kind: "rule", source: "user", id: "AGENTS.md" },
						expected_hash: "h",
						detects_applied: true,
						recorded_at: new Date(NOW - 16 * DAY_MS).toISOString(),
						evidence_agent_session_ids: [codexId(1)],
						attribution: "decided",
						attributed_agent_session_id: null,
						applied_detected_at: new Date(NOW - 15 * DAY_MS).toISOString(),
					},
				],
			}),
		);
		const output = JSON.parse(
			(await t.run(["--json", "--no-send", "--agent", "codex"])).out,
		);
		expect(output.followups).toEqual([
			expect.objectContaining({
				agent: "codex",
				proposal_id: "p1",
				before: expect.objectContaining({ sessions: 5, value: 0 }),
				after: expect.objectContaining({ sessions: 5, value: 2 }),
				no_comparison_data: false,
			}),
		]);
	});

	// correlation.md「Codexのrollout」: 記録の基点は`~/.codex`に固定し、processの環境変数のCODEX_HOMEを読まない。
	it("reads the rollouts and config.toml in ~/.codex even when CODEX_HOME points elsewhere", async () => {
		const t = await setupInsights({ sessions: 0 });
		writeFile(
			join(t.home.home, ".codex", "config.toml"),
			'[mcp_servers.github]\ncommand = "x"\n',
		);
		writeCodexSession(t.home.home, t.cwd, codexId(1));
		const otherHome = join(t.home.home, "other-codex-home");
		writeFile(
			join(otherHome, "config.toml"),
			'[mcp_servers.slack]\ncommand = "y"\n',
		);
		const r = codexRollout(NOW - 2 * DAY_MS);
		writeRollout(otherHome, codexId(2), [
			r.meta(codexId(2), t.cwd),
			r.turn(0),
			r.tokenCount(60),
		]);
		const result = await t.run(["--json", "--no-send"], {
			env: { CODEX_HOME: otherHome },
		});
		const output = JSON.parse(result.out);
		expect(
			output.sessions.map(
				(s: { agent_session_id: string }) => s.agent_session_id,
			),
		).toEqual([codexId(1)]);
		expect(output.sessions[0].report.mcp_servers).toEqual([
			expect.objectContaining({ server: "github", configured: true }),
		]);
	});

	// improvement-loop.md「Codexのsession」: Codexのhookが記録した`CODEX_HOME`のrolloutも読む。`--codex-home`はその基点だけを読む。
	describe("the CODEX_HOMEs recorded by the Codex hooks", () => {
		async function setupTwoHomes() {
			const t = await setupInsights({ sessions: 0 });
			writeCodexSession(t.home.home, t.cwd, codexId(1));
			const otherHome = join(t.home.home, "work-codex-home");
			const r = codexRollout(NOW - 2 * DAY_MS);
			writeRollout(otherHome, codexId(2), [
				r.meta(codexId(2), t.cwd),
				r.turn(0),
				r.tokenCount(60),
			]);
			await writeSessionDecision(
				t.home.home,
				"codex",
				codexId(2),
				{
					result: "send",
					workspaceId: undefined,
					project: undefined,
					repository: undefined,
				},
				NOW,
				{ codexHome: otherHome },
			);
			return { t, otherHome };
		}
		const sessionIds = (out: string): string[] =>
			JSON.parse(out)
				.sessions.map((s: { agent_session_id: string }) => s.agent_session_id)
				.sort();

		it("reads ~/.codex and every recorded CODEX_HOME", async () => {
			const { t } = await setupTwoHomes();
			const result = await t.run(["--json", "--no-send"]);
			expect(result.code).toBe(0);
			expect(sessionIds(result.out)).toEqual([codexId(1), codexId(2)]);
		});

		it("reads only the CODEX_HOME given with --codex-home", async () => {
			const { t, otherHome } = await setupTwoHomes();
			const result = await t.run([
				"--json",
				"--no-send",
				"--codex-home",
				otherHome,
			]);
			expect(result.code).toBe(0);
			expect(sessionIds(result.out)).toEqual([codexId(2)]);
		});
	});

	// improvement-loop.md「前回の提案の前後」: 比べるのは分析した範囲のClaude Codeのsessionだけである。
	it("leaves Codex sessions out of the before and after of a proposal", async () => {
		const t = await setupInsights({
			sessions: 11,
			startedDaysAgo: (i) => (i < 6 ? 20 : 10),
		});
		for (const n of [1, 2, 3])
			writeCodexSession(t.home.home, t.cwd, codexId(n));
		writeFile(
			join(t.insightsDir, "proposals.json"),
			JSON.stringify({
				version: 1,
				proposals: [
					{
						proposal_id: "p1",
						category: "intervention.kind=continue",
						change_type: "skill",
						scope: "user",
						path: join(t.home.home, ".claude", "skills", "go", "SKILL.md"),
						project_root: null,
						component: { kind: "skill", source: "user", id: "go" },
						expected_hash: "h",
						detects_applied: true,
						recorded_at: new Date(NOW - 16 * DAY_MS).toISOString(),
						evidence_agent_session_ids: ["s000"],
						attribution: "decided",
						attributed_agent_session_id: null,
						applied_detected_at: new Date(NOW - 15 * DAY_MS).toISOString(),
					},
				],
			}),
		);
		const output = JSON.parse((await t.run(["--json", "--no-send"])).out);
		expect(output.followups).toEqual([
			expect.objectContaining({
				proposal_id: "p1",
				before: expect.objectContaining({ sessions: 6 }),
				after: expect.objectContaining({ sessions: 5 }),
			}),
		]);
	});
});
