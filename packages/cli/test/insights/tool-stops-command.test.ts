import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codexRollout, writeRollout } from "./codex-rollout.js";
import {
	insightsTranscript,
	MARKER,
	NOW,
	setupInsights,
	writeFile,
} from "./harness.js";
import { toolRows } from "./tool-rows.js";

// improvement-loop.md「止められた操作と失敗」: 端末で数え、表示し、提案の対象にし、送らない。
const DAY_MS = 86_400_000;
const STARTED = NOW - 2 * DAY_MS;
const CODEX_ID = "01a22c94-0000-7000-8000-000000000001";
const SCRIPT = "process.exit(0);\n";

type T = Awaited<ReturnType<typeof setupInsights>>;

const times = <V>(count: number, make: () => V[]) =>
	Array.from({ length: count }, make).flat();

// 目印の文字列を、止められたcommand、hookの文、失敗の文に含む行。
const rowsOf = toolRows(STARTED);
const hookStop = (tool = "Bash") =>
	rowsOf(
		tool,
		`PreToolUse:${tool} hook error: [node /work/${MARKER}.mjs]: ${MARKER}`,
		{ denial: "permission-rule", command: `rm ${MARKER}` },
	);
const failure = (tool = "Grep") =>
	rowsOf(tool, `bad pattern ${MARKER}`, { command: MARKER });
const unknownStop = () =>
	rowsOf("Monitor", `reworded ${MARKER}`, { denial: "permission-rule" });

function writeSession(t: T, id: string, rows: unknown[], startedMs = STARTED) {
	writeFileSync(
		join(t.home.home, ".claude", "projects", "-work-web", `${id}.jsonl`),
		insightsTranscript(id, t.cwd, startedMs, rows),
	);
}

function writeCodexSession(t: T) {
	const r = codexRollout(STARTED);
	writeRollout(join(t.home.home, ".codex"), CODEX_ID, [
		r.meta(CODEX_ID, t.cwd),
		r.turn(0),
		r.command(1, `foo ${MARKER}`, "failed", 127),
		r.command(3, `rm ${MARKER}`, "declined"),
		r.tokenCount(60),
	]);
}

// 10 sessionのうち4 sessionが3回ずつhookに止められ、s004は数えられない停止を、s005は失敗を持つ。
async function setup() {
	const t = await setupInsights();
	for (const id of ["s000", "s001", "s002", "s003"])
		writeSession(t, id, times(3, hookStop));
	writeSession(t, "s004", unknownStop());
	writeSession(t, "s005", times(2, failure));
	writeCodexSession(t);
	return t;
}

const stdin = (value: unknown) => async () =>
	Buffer.from(JSON.stringify(value), "utf8");

const evidence = ["s000", "s001", "s002"];
const scriptProposal = (home: string) => ({
	category: "hook_block=PreToolUse:Bash",
	change_type: "hook",
	scope: "user",
	path: join(home, ".claude", "hooks", "guard.mjs"),
	content: SCRIPT,
	evidence_agent_session_ids: evidence,
	body: "## Evidence\n3 sessions, 9 stops; 1 of 3 read was a false positive",
});
const ruleProposal = (home: string, fields: Record<string, unknown> = {}) => ({
	category: "tool_failure=Grep",
	change_type: "rule",
	scope: "user",
	path: join(home, ".claude", "rules", "search.md"),
	component: { kind: "rule", source: "user", id: "rules/search.md" },
	content: "Use fixed strings.\n",
	evidence_agent_session_ids: ["s005"],
	body: "## Evidence\n2 failures",
	...fields,
});

describe("harnessforce insights on stopped and failed tool calls", () => {
	it("adds the counts to --json and analysis.json", async () => {
		const t = await setup();
		const output = JSON.parse((await t.run(["--json"])).out);
		const usageOf = (id: string) =>
			output.sessions.find(
				(s: { agent_session_id: string }) => s.agent_session_id === id,
			).usage;
		for (const id of ["s000", "s001", "s002", "s003"])
			expect(usageOf(id)).toMatchObject({
				hook_blocks: [{ hook: "PreToolUse:Bash", count: 3 }],
				tool_failures: [],
			});
		expect(usageOf("s004")).toMatchObject({
			hook_blocks: null,
			tool_failures: [],
		});
		expect(usageOf("s005")).toMatchObject({
			hook_blocks: [],
			tool_failures: [{ tool: "Grep", count: 2 }],
		});
		expect(usageOf(CODEX_ID)).toMatchObject({
			hook_blocks: null,
			tool_failures: [{ tool: "Bash", count: 1 }],
		});
		expect(t.readInsights("analysis.json").sessions).toEqual(output.sessions);
	});

	it("shows the sessions and the total per hook and tool of each agent, and keeps not measured apart from 0", async () => {
		const t = await setup();
		writeSession(
			t,
			"s006",
			times(4, () => hookStop("Edit")),
		);
		writeSession(
			t,
			"s007",
			times(9, () => hookStop("Write")),
		);
		expect((await t.run()).out).toContain(
			[
				"Tool calls stopped by hooks (this device only; not sent):",
				"  Claude Code PreToolUse:Bash: 12 time(s), 4 session(s)",
				"  Claude Code PreToolUse:Write: 9 time(s), 1 session(s)",
				"  Claude Code PreToolUse:Edit: 4 time(s), 1 session(s)",
				"  Claude Code not measured: 1 session(s)",
				"  Codex: not measured",
				"Failed tool calls (this device only; not sent):",
				"  Claude Code Grep: 2 time(s), 1 session(s)",
				"  Codex (Only shell commands and file changes are measured) Bash: 1 time(s), 1 session(s)",
				"",
			].join("\n"),
		);
	});

	it("shows none, not a count, when nothing was stopped or failed", async () => {
		const t = await setupInsights({ sessions: 1 });
		const { out } = await t.run();
		expect(out).toContain(
			"not sent):\n  Claude Code: none\nFailed tool calls (this device only; not sent):\n  Claude Code: none\n",
		);
		expect(out).not.toContain("Codex");
	});

	it("puts no command, hook text or error text in the display, --json, the files or anything it sends", async () => {
		const t = await setup();
		const shown = await t.run(["--show-report"]);
		const json = await t.run(["--json"]);
		for (const text of [shown.out, shown.err, json.out, json.err])
			expect(text).not.toContain(MARKER);
		expect(JSON.stringify(t.readInsights("analysis.json"))).not.toContain(
			MARKER,
		);
		for (const request of t.hf.requests) {
			const body = JSON.stringify(request.body ?? "");
			for (const word of [
				MARKER,
				"hook_blocks",
				"tool_failures",
				"hook_block",
				"tool_failure",
				"PreToolUse",
			])
				expect(body).not.toContain(word);
		}
	});

	// 端末だけの値を足しても、送る内容は変わらない。`analyzer_version`だけが規則の版として変わる。
	it("sends exactly what it sent before these counts existed", async () => {
		const t = await setupInsights({ sessions: 1 });
		writeSession(t, "s000", [
			...hookStop(),
			...failure(),
			...unknownStop(),
			...rowsOf("Bash", "Exit code 127\nfoo: command not found"),
		]);
		await t.run();
		const measured = (count: number, wait: number | null = null) => ({
			measurement: "measured",
			count,
			wait_seconds_median: wait,
		});
		const notMeasured = {
			measurement: "not_measured",
			count: null,
			wait_seconds_median: null,
		};
		const noLoop = {
			measurement: "measured",
			occurrences: 0,
			interventions: 0,
			duration_seconds_median: null,
		};
		const none = { shown: 0, applied_detected: 0 };
		const startedAt = new Date(STARTED).toISOString();
		const sent = t.hf.requests.filter((r) =>
			r.path.startsWith("POST /ingest/"),
		);
		expect(sent.map((r) => r.path)).toEqual([
			"POST /ingest/v1/imports/sessions",
			"POST /ingest/v1/analysis-reports",
		]);
		const tokens = {
			input_tokens: 2,
			output_tokens: 2,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
		};
		expect(sent[0]?.body).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s000",
				first_prompt_id: "prompt-s000",
				source: "import",
				repository: "github.com/acme/web",
				branch: "main",
				started_at: startedAt,
				ended_at: new Date(STARTED + 61_000).toISOString(),
				parser_version: "1.2.0",
				model: "claude-opus-5-5",
				...tokens,
				models: [{ model: "claude-opus-5-5", ...tokens }],
				tool_calls: [
					{ tool: "Bash", calls: 2, failures: 2 },
					{ tool: "Grep", calls: 1, failures: 1 },
					{ tool: "Monitor", calls: 1, failures: 1 },
				],
			},
		]);
		expect(sent[1]?.body).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s000",
				first_prompt_id: "prompt-s000",
				started_at: startedAt,
				analyzer_version: "1.3.0",
				parser_version: "1.2.0",
				interventions: {
					approval: notMeasured,
					continue: measured(1, 59),
					ci_relay: measured(0),
					review_relay: measured(0),
					answer: notMeasured,
					other: measured(0),
				},
				loops: {
					issue_to_pr: noLoop,
					ci_fix: noLoop,
					review_response: noLoop,
					test_fix: noLoop,
					lint_fix: noLoop,
					dependency_update: noLoop,
				},
				mcp_servers: [],
				proposals: {
					permissions: none,
					hook: none,
					skill: none,
					rule: none,
					agent: none,
					command: none,
					loop_prompt: none,
					mcp_config: none,
					claude_md: none,
				},
				records_skipped: 0,
			},
		]);
	});
});

describe("harnessforce insights record on stopped and failed tool calls", () => {
	const recordedCount = (t: T) =>
		t.readInsights("proposals.json").proposals.length;

	it("records a hook script change without a component and detects it by the content of the script", async () => {
		const t = await setup();
		await t.run();
		const input = scriptProposal(t.home.home);
		const result = await t.run(["record"], { readStdin: stdin(input) });
		expect(result).toMatchObject({ code: 0, err: "" });
		const detectedAt = () =>
			t.readInsights("proposals.json").proposals[0].applied_detected_at;
		const run = async () => JSON.parse((await t.run(["--json"])).out);
		// scriptが無い、または1文字でも異なれば検出しない。
		expect((await run()).followups).toEqual([]);
		writeFile(input.path, `${SCRIPT} `);
		expect((await run()).followups).toEqual([]);
		expect(detectedAt()).toBeNull();
		writeFile(input.path, SCRIPT.replace(/\n/g, "\r\n"));
		const output = await run();
		expect(detectedAt()).toBe(new Date(NOW).toISOString());
		expect(output.followups).toEqual([
			expect.objectContaining({
				category: "hook_block=PreToolUse:Bash",
				path: input.path,
			}),
		]);
		// 根拠のsessionの開始は同じであり、辞書順で最小のIDへ帰属する。
		const reports = (t.reportBodies().at(-1) ?? []) as unknown as {
			agent_session_id: string;
			proposals: { hook: unknown };
		}[];
		expect(
			reports.find((r) => r.agent_session_id === "s000")?.proposals.hook,
		).toEqual({ shown: 1, applied_detected: 1 });
		for (const request of t.hf.requests)
			expect(JSON.stringify(request.body ?? "")).not.toContain("guard.mjs");
	});

	it("records a settings hook change and an instruction change", async () => {
		const t = await setup();
		await t.run();
		const inputs = [
			{
				...scriptProposal(t.home.home),
				path: join(t.home.home, ".claude", "settings.json"),
				component: { kind: "hook", source: "user", id: "PreToolUse" },
				content: undefined,
				value: [],
			},
			ruleProposal(t.home.home),
			// 時刻と`git@github.com`は秘密ではない。
			ruleProposal(t.home.home, {
				change_type: "claude_md",
				component: undefined,
				path: join(t.home.home, ".claude", "CLAUDE.md"),
				body: "git@github.com:acme/web at 2026-09-20T01:00:00Z, 090-1234-5678",
			}),
			ruleProposal(t.home.home, {
				category: "tool_failure=Bash",
				scope: "repository",
				project_root: t.cwd,
				path: join(t.cwd, "AGENTS.md"),
				component: { kind: "rule", source: "repository", id: "AGENTS.md" },
				evidence_agent_session_ids: [CODEX_ID],
			}),
		];
		for (const input of inputs)
			expect(
				await t.run(["record"], { readStdin: stdin(input) }),
			).toMatchObject({ code: 0, err: "" });
		expect(recordedCount(t)).toBe(4);
	});

	const TOKEN = `ghp_${"a1B2".repeat(9)}`;
	const PRIVATE_KEY =
		"-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
	it.each<[string, (home: string) => Record<string, unknown>, string]>([
		[
			"a script in the plugins directory",
			(home) => ({
				...scriptProposal(home),
				path: join(home, ".claude", "plugins", "cache", "p", "guard.mjs"),
			}),
			"path",
		],
		[
			"a path that reaches the plugins directory through ..",
			(home) => ({
				...scriptProposal(home),
				path: `${home}/.claude/hooks/../plugins/p/guard.mjs`,
			}),
			"path",
		],
		[
			"a path that reaches the plugins directory through a link",
			(home) => {
				mkdirSync(join(home, ".claude", "plugins", "p"), { recursive: true });
				symlinkSync(
					join(home, ".claude", "plugins", "p"),
					join(home, ".claude", "linked"),
					// WindowsでもdirectoryのlinkをAdministratorの権限なしに作れる種類。
					"junction",
				);
				return {
					...scriptProposal(home),
					path: join(home, ".claude", "linked", "new", "guard.mjs"),
				};
			},
			"path",
		],
		[
			"a hook stop with Codex evidence",
			(home) => ({
				...ruleProposal(home),
				category: "hook_block=PreToolUse:Bash",
				evidence_agent_session_ids: [CODEX_ID],
			}),
			"category",
		],
		[
			"a hook that stopped nothing in the evidence sessions",
			(home) => ({
				...scriptProposal(home),
				category: "hook_block=PreToolUse:Edit",
			}),
			"category",
		],
		[
			"a tool that did not fail in the evidence sessions",
			(home) => ruleProposal(home, { category: "tool_failure=Read" }),
			"category",
		],
		[
			"a permissions change for a tool failure",
			(home) =>
				ruleProposal(home, {
					change_type: "permissions",
					component: { kind: "permissions", source: "user", id: "permissions" },
					value: { allow: ["Grep"] },
				}),
			"change_type",
		],
		[
			"a hook change for a tool failure",
			(home) => ({
				...scriptProposal(home),
				category: "tool_failure=Grep",
				evidence_agent_session_ids: ["s005"],
			}),
			"change_type",
		],
		[
			"a permissions change for a hook stop",
			(home) => ({
				...scriptProposal(home),
				change_type: "permissions",
				component: { kind: "permissions", source: "user", id: "permissions" },
				value: {},
			}),
			"change_type",
		],
		[
			"a hook change without a component for another target",
			(home) => ({
				...scriptProposal(home),
				category: "intervention.kind=continue",
			}),
			"component",
		],
		[
			"a script change without its content",
			(home) => ({ ...scriptProposal(home), content: undefined }),
			"content",
		],
		...[
			["a GitHub token", TOKEN],
			["a private key", PRIVATE_KEY],
			["a connection string", "postgres://u:hunter22@db.test/x"],
			["a bearer token", "Bearer abcdefghijklmnop1234"],
			["a JWT", "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl"],
		].map(
			([name, secret]) =>
				[
					`a body with ${name}`,
					(home: string) => ({
						...scriptProposal(home),
						body: `stopped: ${secret}`,
					}),
					"body",
				] as [string, (home: string) => Record<string, unknown>, string],
		),
	])("rejects %s and records nothing", async (_, make, field) => {
		const t = await setup();
		await t.run();
		expect(
			await t.run(["record"], { readStdin: stdin(make(t.home.home)) }),
		).toEqual({
			code: 2,
			out: "",
			err: `The suggestion record input is invalid: ${field}\n`,
		});
		expect(recordedCount(t)).toBe(0);
	});

	// 記録の基点は、分析と同じくprocessの環境変数ではなくuserの設定で決まる。
	it("uses the CLAUDE_CONFIG_DIR of the user settings for the plugins directory", async () => {
		const t = await setup();
		await t.run();
		const configDir = join(t.home.home, "claude-config");
		const settings = join(t.home.home, ".claude", "settings.json");
		const current = JSON.parse(readFileSync(settings, "utf8"));
		writeFileSync(
			settings,
			JSON.stringify({
				...current,
				env: { ...current.env, CLAUDE_CONFIG_DIR: configDir },
			}),
		);
		const input = {
			...scriptProposal(t.home.home),
			path: join(configDir, "plugins", "p", "guard.mjs"),
		};
		expect((await t.run(["record"], { readStdin: stdin(input) })).err).toBe(
			"The suggestion record input is invalid: path\n",
		);
	});

	// OSが実際に書く先で判定する。
	it.each<[string, (home: string, plugin: string) => string]>([
		[
			"a link to a directory, with / as the separator",
			(home, plugin) => {
				symlinkSync(plugin, join(home, "link"));
				return `${home}/link/a.mjs`;
			},
		],
		// Windowsは`..`をlinkより先に畳み、この入力はpluginsの外を指す。
		...(process.platform === "win32"
			? []
			: [
					[
						"a .. after a link",
						(home: string, plugin: string) => {
							symlinkSync(plugin, join(home, "link"));
							return `${home}/link/../hooks/a.mjs`;
						},
					] as [string, (home: string, plugin: string) => string],
				]),
		[
			"a link to a file that does not exist yet",
			(home, plugin) => {
				symlinkSync(join(plugin, "new.mjs"), join(home, "dangling.mjs"));
				return join(home, "dangling.mjs");
			},
		],
		[
			"a link that points to itself",
			(home) => {
				symlinkSync(join(home, "loop"), join(home, "loop"));
				return join(home, "loop");
			},
		],
	])(
		"rejects %s that leads into the plugins directory or nowhere",
		async (_, pathOf) => {
			const t = await setup();
			await t.run();
			const plugin = join(t.home.home, ".claude", "plugins", "market", "foo");
			mkdirSync(plugin, { recursive: true });
			const input = {
				...scriptProposal(t.home.home),
				path: pathOf(t.home.home, plugin),
			};
			expect((await t.run(["record"], { readStdin: stdin(input) })).err).toBe(
				"The suggestion record input is invalid: path\n",
			);
		},
	);

	// 同じ提案を記録し直す入力の本文も、書き換える前に検査する。
	it("does not replace the recorded body with one that has a secret", async () => {
		const t = await setup();
		await t.run();
		const input = scriptProposal(t.home.home);
		const { proposal_id: id } = JSON.parse(
			(await t.run(["record"], { readStdin: stdin(input) })).out,
		);
		await t.run(["record"], { readStdin: stdin({ ...input, body: TOKEN }) });
		expect(
			readFileSync(join(t.insightsDir, "proposals", `${id}.md`), "utf8"),
		).toBe(input.body);
	});
});
