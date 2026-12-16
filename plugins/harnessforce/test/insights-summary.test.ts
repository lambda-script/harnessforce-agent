import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildConfigFrom } from "@harnessforce/cli/scripts/build-config.mjs";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { REQUIRED_CLI_VERSION } from "../src/required-cli-version.js";

// testはbuildと同じ環境変数で走る（turbo.jsonがtestにもHARNESSFORCE_BUILD_URLを渡す）。
const IS_DEV_BUILD = !buildConfigFrom(process.env).isDefault;

// improvement-loop.md「提案の記録」: `/harnessforce:insights`は`harnessforce insights --json`を実行し、その出力から提案を作る。
// このscriptは`harnessforce insights --json`を起動し、stderrの文言をそのまま流し、「作る条件」を対象ごとに判定して表示する。
// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const SCRIPT = fileURLToPath(
	new URL(
		"../dist/marketplace/plugins/harnessforce/skills/propose-improvements/scripts/summarize.mjs",
		import.meta.url,
	),
);

type Measured = Record<string, number | string | null>;

const INTERVENTIONS = [
	"approval",
	"continue",
	"ci_relay",
	"review_relay",
	"answer",
	"other",
];
const LOOPS = [
	"issue_to_pr",
	"ci_fix",
	"review_response",
	"test_fix",
	"lint_fix",
	"dependency_update",
];
const NOT_MEASURED_INTERVENTIONS = new Set(["approval", "answer"]);

type McpServer = {
	server: string;
	configured: boolean;
	measurement: "measured" | "not_measured";
	calls: number | null;
	failures_measurement: "measured" | "not_measured";
	failures: number | null;
};

// analyzer 1.0.0と同じく、approvalとanswerを未計測にした分析結果。
function report(
	id: string,
	startedAt: string,
	options: {
		interventions?: Record<string, [number, number | null]>;
		loops?: Record<string, [number, number, number | null]>;
		mcp?: McpServer[];
	} = {},
) {
	const interventions: Record<string, Measured> = {};
	for (const kind of INTERVENTIONS) {
		const [count, median] = options.interventions?.[kind] ?? [0, null];
		interventions[kind] = NOT_MEASURED_INTERVENTIONS.has(kind)
			? { measurement: "not_measured", count: null, wait_seconds_median: null }
			: { measurement: "measured", count, wait_seconds_median: median };
	}
	const loops: Record<string, Measured> = {};
	for (const kind of LOOPS) {
		const [occurrences, count, median] = options.loops?.[kind] ?? [0, 0, null];
		loops[kind] = {
			measurement: "measured",
			occurrences,
			interventions: count,
			duration_seconds_median: median,
		};
	}
	return {
		agent: "claude_code",
		agent_session_id: id,
		started_at: startedAt,
		analyzer_version: "1.0.0",
		parser_version: "1.1.0",
		interventions,
		loops,
		mcp_servers: options.mcp ?? [],
		proposals: {},
		records_skipped: 0,
	};
}

const at = (day: number) =>
	`2026-09-${String(day).padStart(2, "0")}T00:00:00.000Z`;

type ModelUsage = { model: string; responses: number; output_tokens: number };
type Usage = {
	compactions_auto: number;
	compactions_manual: number;
	responses: number;
	cache_reuse_ratio: number | null;
	models: ModelUsage[] | null;
	subagent_models: ModelUsage[] | null;
	kinds: string[];
	hook_blocks?: { hook: string; count: number }[] | null;
	tool_failures?: { tool: string; count: number }[] | null;
};

const USAGE: Usage = {
	compactions_auto: 0,
	compactions_manual: 0,
	responses: 30,
	cache_reuse_ratio: 0.9,
	models: [{ model: "claude-opus-5-5", responses: 30, output_tokens: 100 }],
	subagent_models: [],
	kinds: [],
	hook_blocks: [],
	tool_failures: [],
};

const session = (
	id: string,
	day: number,
	r: ReturnType<typeof report>,
	usage: Partial<Usage> = {},
) => ({
	agent_session_id: id,
	started_at: at(day),
	transcript_path: `/home/u/.claude/projects/p/${id}.jsonl`,
	repository: "github.com/acme/web",
	sendable: true,
	report: r,
	usage: { ...USAGE, ...usage },
});

const github = (calls: number): McpServer => ({
	server: "github",
	configured: true,
	measurement: "measured",
	calls,
	failures_measurement: "measured",
	failures: 0,
});

function output(
	sessions: (ReturnType<typeof session> & { agent?: string })[],
	followups: unknown[] = [],
) {
	return {
		analyzer_version: "1.0.0",
		parser_version: "1.1.0",
		session_count: sessions.length,
		sufficient: {
			claude_code: sessions.filter((s) => s.agent !== "codex").length >= 10,
			codex: sessions.filter((s) => s.agent === "codex").length >= 10,
		},
		repositories_fetched_at: "2026-09-29T00:00:00.000Z",
		sessions,
		followups,
	};
}

// `harnessforce`の代わりのscript。受け取った引数を記録し、stdoutへ出力、stderrへ文言を書いて、指定の終了コードで終わる。
function fakeHf(stdout: string, stderr: string, code: number) {
	const dir = tempDir("hf-bin-");
	writeFileSync(join(dir, "out.json"), stdout);
	writeFileSync(
		join(dir, "harnessforce"),
		`#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args.txt"\ncat "${dir}/out.json"\nprintf '%s\\n' '${stderr}' >&2\nexit ${code}\n`,
	);
	chmodSync(join(dir, "harnessforce"), 0o755);
	return dir;
}

function summarize(
	args: string[],
	hf: { stdout: string; stderr?: string; code?: number },
) {
	const dir = fakeHf(hf.stdout, hf.stderr ?? "notice", hf.code ?? 0);
	const result = spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
		env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
	});
	const argsFile = join(dir, "args.txt");
	return {
		code: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
		hfArgs: existsSync(argsFile)
			? readFileSync(argsFile, "utf8").trim().split("\n")
			: undefined,
	};
}

// 10 session。continueは5 sessionで合計12回、ci_relayは1 sessionで3回、ci_fixは合計2回、githubは12件目以降も含め10 sessionで設定されている。
function sufficientSessions() {
	return Array.from({ length: 10 }, (_, i) => {
		const day = i + 1;
		const id = `s${String(day).padStart(2, "0")}`;
		return session(
			id,
			day,
			report(id, at(day), {
				interventions: {
					...(day <= 5 ? { continue: [day === 5 ? 4 : 2, 10 * day] } : {}),
					...(day === 1 ? { ci_relay: [3, 60] } : {}),
				},
				loops: day <= 2 ? { ci_fix: [1, 2, 100 * day] } : {},
				mcp: [github(day <= 3 ? 1 : 0)],
			}),
		);
	});
}

describe.skipIf(process.platform === "win32")("insights summary script", () => {
	it("runs harnessforce insights --json with the allowed flags and passes harnessforce's exit code and notices through", () => {
		const result = summarize(["--all", "--no-send"], {
			stdout: JSON.stringify(output(sufficientSessions())),
			stderr: "Sending is turned off, so the analysis results are not sent",
			code: 3,
		});
		expect(result.hfArgs).toEqual([
			"insights",
			"--json",
			"--agent",
			"claude_code",
			"--all",
			"--no-send",
		]);
		expect(result.code).toBe(3);
		expect(result.stderr).toBe(
			"Sending is turned off, so the analysis results are not sent\n",
		);
	});

	it("refuses other arguments without running harnessforce", () => {
		const result = summarize(["clear"], { stdout: "" });
		expect(result).toMatchObject({
			code: 2,
			stdout: "",
			stderr: "Usage: /harnessforce:insights [--all] [--no-send]\n",
			hfArgs: undefined,
		});
	});

	it("tells the user to run setup when harnessforce is not on PATH", () => {
		const result = spawnSync(process.execPath, [SCRIPT], {
			encoding: "utf8",
			env: { PATH: tempDir("hf-empty-") },
		});
		expect(result.status).toBe(1);
		expect(result.stderr).toBe(
			"`harnessforce` was not found. Install the CLI with `/harnessforce:setup`\n",
		);
	});

	// correlation.md「commandの解決」: 現在のdirectoryと、それを含むrepositoryから`harnessforce`を探さない。
	// WindowsのNode.jsとcmd.exeは現在のdirectoryを先に探す。Windows以外では`PATH`の空の要素が現在のdirectoryを表す。
	it("does not run a harnessforce placed in the repository it runs in", () => {
		const repo = tempDir("hf-repo-");
		mkdirSync(join(repo, ".git"));
		const planted = join(repo, "planted.txt");
		writeFileSync(
			join(repo, "harnessforce"),
			`#!/bin/sh\ntouch "${planted}"\nexit 0\n`,
		);
		chmodSync(join(repo, "harnessforce"), 0o755);
		const dir = fakeHf(JSON.stringify(output(sufficientSessions())), "", 0);
		const result = spawnSync(process.execPath, [SCRIPT], {
			cwd: repo,
			encoding: "utf8",
			env: { PATH: `:${dir}:${process.env.PATH ?? ""}` },
		});
		expect(existsSync(planted)).toBe(false);
		expect(readFileSync(join(dir, "args.txt"), "utf8")).toBe(
			"insights\n--json\n--agent\nclaude_code\n",
		);
		expect(result.status).toBe(0);
	});

	it("prints nothing more when harnessforce ends without an analysis", () => {
		const result = summarize([], {
			stdout: "",
			stderr:
				"Run `harnessforce login`. The Viewer role cannot use `harnessforce insights`",
			code: 1,
		});
		expect(result).toMatchObject({ code: 1, stdout: "" });
	});

	// improvement-loop.md「Fidelity」: 未計測のカテゴリは「未計測」と表示し、0と区別する。
	it("shows the analysis by category and keeps not measured apart from zero", () => {
		const { stdout } = summarize([], {
			stdout: JSON.stringify(output(sufficientSessions())),
		});
		expect(stdout).toContain(
			"Sessions analyzed: 10 (analyzer 1.0.0, parser 1.1.0)",
		);
		expect(stdout).toContain("  approval: not measured\n");
		expect(stdout).toContain("  answer: not measured\n");
		expect(stdout).toContain("  continue: 12 time(s), 5 session(s), 30.0s\n");
		expect(stdout).toContain("  review_relay: 0 time(s), 0 session(s), —\n");
		expect(stdout).toContain(
			"  ci_fix: 2 time(s), 4 intervention(s), 150.0s\n",
		);
		expect(stdout).toContain(
			"  github: configured in 10 session(s), 3 call(s), 0 failure(s)\n",
		);
	});

	// improvement-loop.md「作る条件」: 対象ごとの最小の条件を判定し、足りなければあと何が必要かを出す。
	it("judges each target by its minimum condition and says what is missing", () => {
		const { stdout } = summarize([], {
			stdout: JSON.stringify(output(sufficientSessions())),
		});
		expect(stdout).toContain(
			"- intervention.kind=approval: not measured, so no suggestion is made\n",
		);
		expect(stdout).toContain(
			"- intervention.kind=continue: a suggestion can be made (5 session(s), 12 time(s))\n",
		);
		expect(stdout).toContain(
			"- intervention.kind=ci_relay: Not enough data: needs at least 3 sessions and at least 10 times in total (2 session(s), 7 time(s) more needed)\n",
		);
		expect(stdout).toContain(
			"- loop.kind=ci_fix: Not enough data: needs at least 3 times in total (1 more needed)\n",
		);
		expect(stdout).toContain(
			"- mcp_server=github: a suggestion can be made (configured in 10 session(s))\n",
		);
	});

	it("lists the evidence sessions of a target newest first", () => {
		const { stdout } = summarize([], {
			stdout: JSON.stringify(output(sufficientSessions())),
		});
		const evidence = stdout
			.slice(stdout.indexOf("- intervention.kind=continue:"))
			.split("\n")
			.slice(1, 7);
		expect(evidence).toEqual([
			"    Evidence sessions (newest first):",
			"      s05 2026-09-05T00:00:00.000Z github.com/acme/web sendable=true 4 time(s) /home/u/.claude/projects/p/s05.jsonl",
			"      s04 2026-09-04T00:00:00.000Z github.com/acme/web sendable=true 2 time(s) /home/u/.claude/projects/p/s04.jsonl",
			"      s03 2026-09-03T00:00:00.000Z github.com/acme/web sendable=true 2 time(s) /home/u/.claude/projects/p/s03.jsonl",
			"      s02 2026-09-02T00:00:00.000Z github.com/acme/web sendable=true 2 time(s) /home/u/.claude/projects/p/s02.jsonl",
			"      s01 2026-09-01T00:00:00.000Z github.com/acme/web sendable=true 2 time(s) /home/u/.claude/projects/p/s01.jsonl",
		]);
	});

	it("does not offer a loop with three occurrences as missing anything", () => {
		const sessions = sufficientSessions().map((s, i) =>
			i === 2
				? session(
						s.agent_session_id,
						3,
						report(s.agent_session_id, s.started_at, {
							loops: { ci_fix: [1, 0, 50] },
						}),
					)
				: s,
		);
		const { stdout } = summarize([], {
			stdout: JSON.stringify(output(sessions)),
		});
		expect(stdout).toContain(
			"- loop.kind=ci_fix: a suggestion can be made (3 time(s) in total)\n",
		);
	});

	it("does not treat an MCP server whose calls and failures are not measured as a target", () => {
		const sessions = sufficientSessions().map((s) =>
			session(
				s.agent_session_id,
				Number(s.agent_session_id.slice(1)),
				report(s.agent_session_id, s.started_at, {
					mcp: [
						{
							server: "github",
							configured: true,
							measurement: "not_measured",
							calls: null,
							failures_measurement: "not_measured",
							failures: null,
						},
					],
				}),
			),
		);
		const { stdout } = summarize([], {
			stdout: JSON.stringify(output(sessions)),
		});
		expect(stdout).toContain(
			"  github: configured in 10 session(s), calls: not measured, failures: not measured\n",
		);
		expect(stdout).toContain(
			"- mcp_server=github: not measured, so no suggestion is made\n",
		);
	});

	// improvement-loop.md「作る条件」: 使い方のfrequent_compactionとlow_cache_reuseは、当たるsessionが3以上。
	it("offers a usage kind with 3 matching sessions and says how many more are needed otherwise", () => {
		const sessions = sufficientSessions().map((s, i) =>
			session(s.agent_session_id, i + 1, s.report, {
				kinds: [
					...(i < 3 ? ["frequent_compaction"] : []),
					...(i < 2 ? ["low_cache_reuse"] : []),
				],
			}),
		);
		const { stdout } = summarize([], {
			stdout: JSON.stringify(output(sessions)),
		});
		expect(stdout).toContain(
			"Usage (matching sessions):\n  frequent_compaction: 3 session(s)\n  low_cache_reuse: 2 session(s)\n",
		);
		expect(stdout).toContain(
			"- usage.kind=frequent_compaction: a suggestion can be made (3 session(s))\n    Evidence sessions (newest first):\n      s03 ",
		);
		expect(stdout).toContain(
			"- usage.kind=low_cache_reuse: Not enough data: needs at least 3 matching sessions (1 more session(s) needed)\n",
		);
	});

	// 「作る条件」: model_choiceは、modelsを持つsessionが10以上で、1つのmodelが本体のoutput_tokensの90%以上。
	it("offers model_choice only when one model has 90% of the main output tokens over 10 sessions", () => {
		const withModels = (tokens: [number, number]) =>
			sufficientSessions().map((s, i) =>
				session(s.agent_session_id, i + 1, s.report, {
					models: [
						{
							model: "claude-opus-5-5",
							responses: 1,
							output_tokens: tokens[0],
						},
						{
							model: "claude-sonnet-5",
							responses: 1,
							output_tokens: tokens[1],
						},
					],
				}),
			);
		const dominant = summarize([], {
			stdout: JSON.stringify(output(withModels([95, 5]))),
		}).stdout;
		expect(dominant).toContain(
			"- usage.kind=model_choice: a suggestion can be made (10 session(s), claude-opus-5-5 95.0%)\n",
		);
		expect(dominant).toContain(
			"  model (share of output_tokens): main claude-opus-5-5 95.0%, main claude-sonnet-5 5.0%\n",
		);
		expect(
			summarize([], { stdout: JSON.stringify(output(withModels([60, 40]))) })
				.stdout,
		).toContain(
			"- usage.kind=model_choice: not suggested: no single model accounts for 90% or more of the main output_tokens (largest: claude-opus-5-5 60.0%)\n",
		);
		const fewer = withModels([95, 5]).map((s, i) =>
			i < 2 ? { ...s, usage: { ...s.usage, models: [] } } : s,
		);
		expect(
			summarize([], { stdout: JSON.stringify(output(fewer)) }).stdout,
		).toContain(
			"- usage.kind=model_choice: Not enough data: needs at least 10 sessions with models (2 more session(s) needed)\n",
		);
	});

	// 「前回の提案の前後」: 新しい提案の前に表示し、因果を示さないことと、起点が検出の時刻であることを添える。
	// improvement-loop.md「止められた操作と失敗」「作る条件」: 3 session以上で合計10回以上。
	describe("tool calls stopped by hooks and failed tools", () => {
		type Stops = Pick<Usage, "hook_blocks" | "tool_failures">;
		const bash = (count: number): Stops => ({
			hook_blocks: [{ hook: "PreToolUse:Bash", count }],
		});
		const grep = (count: number): Stops => ({
			tool_failures: [{ tool: "Grep", count }],
		});
		const withStops = (stops: Stops[], agent?: string) =>
			Array.from({ length: 10 }, (_, i) => ({
				...(agent ? { agent } : {}),
				...session(`s${i}`, i + 1, report(`s${i}`, at(i + 1)), stops[i]),
			}));
		const stdoutOf = (
			sessions: ReturnType<typeof withStops>,
			args: string[] = [],
		) => summarize(args, { stdout: JSON.stringify(output(sessions)) }).stdout;

		it("offers a hook that stopped calls in 4 sessions 12 times in total, with its evidence", () => {
			const stdout = stdoutOf(withStops([bash(3), bash(3), bash(3), bash(3)]));
			expect(stdout).toContain(
				"Tool calls stopped by hooks (this device only; not sent):\n  PreToolUse:Bash: 12 time(s), 4 session(s)\n",
			);
			expect(stdout).toContain(
				"- hook_block=PreToolUse:Bash: a suggestion can be made (4 session(s), 12 time(s))\n    Evidence sessions (newest first):\n      s3 ",
			);
			expect(stdout).toContain(
				"- tool_failure: Not enough data: needs at least 3 sessions and at least 10 times in total (3 session(s), 10 time(s) more needed)\n",
			);
		});

		it.each([
			["1 session 40 times", [40], "2 session(s)"],
			["2 sessions 20 times", [10, 10], "1 session(s)"],
			["3 sessions 9 times", [3, 3, 3], "1 time(s)"],
		])("does not offer %s", (_, counts, lacking) => {
			for (const [make, category] of [
				[bash, "hook_block=PreToolUse:Bash"],
				[grep, "tool_failure=Grep"],
			] as const) {
				const stdout = stdoutOf(withStops(counts.map(make)));
				expect(stdout).toContain(
					`- ${category}: Not enough data: needs at least 3 sessions and at least 10 times in total (${lacking} more needed)\n`,
				);
				expect(stdout).not.toContain(`- ${category}: a suggestion can be made`);
			}
		});

		it("offers a tool that failed in 3 sessions 10 times in total", () =>
			expect(stdoutOf(withStops([grep(4), grep(3), grep(3)]))).toContain(
				"- tool_failure=Grep: a suggestion can be made (3 session(s), 10 time(s))\n",
			));

		it("leaves out sessions that are not measured and says how many", () => {
			const stdout = stdoutOf(
				withStops([bash(5), bash(5), { hook_blocks: null }]),
			);
			expect(stdout).toContain(
				"  PreToolUse:Bash: 10 time(s), 2 session(s)\n  not measured: 1 session(s)\n",
			);
			expect(stdout).toContain("- hook_block=PreToolUse:Bash: Not enough data");
		});

		it("shows not measured, not none, for Codex hook stops and makes no suggestion for them", () => {
			const stdout = stdoutOf(
				withStops(
					Array.from({ length: 10 }, () => ({
						hook_blocks: null,
						tool_failures: [{ tool: "Bash", count: 2 }],
					})),
					"codex",
				),
				["--agent", "codex"],
			);
			expect(stdout).toContain(
				"Tool calls stopped by hooks (this device only; not sent):\n  not measured\nFailed tool calls (this device only; not sent; Only shell commands and file changes are measured):\n  Bash: 20 time(s), 10 session(s)\n",
			);
			expect(stdout).toContain(
				"- hook_block: not measured, so no suggestion is made\n- tool_failure=Bash: a suggestion can be made (10 session(s), 20 time(s))\n",
			);
		});

		// この値を出力しない版のCLIでも、0回と示さない。
		it("shows not measured for the output of a CLI that does not count them", () => {
			const stdout = stdoutOf(
				withStops(
					Array.from({ length: 10 }, () => ({
						hook_blocks: undefined,
						tool_failures: undefined,
					})),
				),
			);
			expect(stdout).toContain(
				"stopped by hooks (this device only; not sent):\n  not measured\n",
			);
			expect(stdout).toContain(
				"- hook_block: not measured, so no suggestion is made\n- tool_failure: not measured, so no suggestion is made\n",
			);
		});

		it.each(["hook_block=PreToolUse:Bash", "tool_failure=Grep"])(
			"says when the count of %s did not go down after a suggestion",
			(category) => {
				const period = (value: number) => ({
					from: at(1),
					to: at(2),
					sessions: 6,
					value,
				});
				const shown = (after: number) =>
					summarize([], {
						stdout: JSON.stringify(
							output(withStops([]), [
								{
									category,
									change_type: "rule",
									path: "/x",
									origin: at(2),
									before: period(3),
									after: period(after),
								},
							]),
						),
					}).stdout;
				expect(shown(3)).toContain("Did not move in the improving direction");
				expect(shown(1)).not.toContain("Did not move");
			},
		);
	});

	it("shows the before and after of earlier proposals before the targets", () => {
		const period = (
			from: string,
			to: string,
			sessions: number,
			value: unknown,
		) => ({
			from,
			to,
			sessions,
			value,
		});
		const followup = (
			category: string,
			before: unknown,
			after: unknown,
			fields: Record<string, unknown> = {},
		) => ({
			proposal_id: `p-${category}`,
			category,
			change_type: "skill",
			path: "/home/u/.claude/skills/x/SKILL.md",
			origin: "2026-09-15T00:00:00.000Z",
			before: period(
				"2026-09-01T00:00:00.000Z",
				"2026-09-15T00:00:00.000Z",
				6,
				before,
			),
			after: period(
				"2026-09-15T00:00:00.000Z",
				"2026-09-29T00:00:00.000Z",
				5,
				after,
			),
			no_comparison_data: false,
			before_outside_range: false,
			...fields,
		});
		const { stdout } = summarize([], {
			stdout: JSON.stringify(
				output(sufficientSessions(), [
					followup("intervention.kind=continue", 3, 1),
					followup("usage.kind=low_cache_reuse", 0.4, 0.3),
					followup("loop.kind=ci_fix", 2, 2, {
						no_comparison_data: true,
						before_outside_range: true,
					}),
					followup(
						"usage.kind=model_choice",
						{ main: [{ model: "claude-opus-5-5", share: 1 }], subagent: [] },
						{
							main: [{ model: "claude-opus-5-5", share: 0.6 }],
							subagent: [{ model: "claude-haiku-4-5", share: 0.4 }],
						},
					),
				]),
			),
		});
		const section = stdout.slice(
			stdout.indexOf("Before and after the previous suggestion"),
		);
		expect(
			stdout.indexOf("Before and after the previous suggestion"),
		).toBeLessThan(stdout.indexOf("Targets for suggestions:"));
		expect(section).toContain(
			"Before and after the previous suggestion (Before/after difference (does not show causation). The starting point is the time the application was detected):\n- intervention.kind=continue (skill /home/u/.claude/skills/x/SKILL.md) starting point 2026-09-15T00:00:00.000Z\n    Before 2026-09-01T00:00:00.000Z to 2026-09-15T00:00:00.000Z: 6 session(s), 3\n    After 2026-09-15T00:00:00.000Z to 2026-09-29T00:00:00.000Z: 5 session(s), 1\n",
		);
		const block = (category: string) =>
			`${section.slice(section.indexOf(`- ${category}`)).split("\n- ")[0]}\n`;
		expect(block("intervention.kind=continue")).not.toContain(
			"improving direction",
		);
		expect(block("usage.kind=low_cache_reuse")).toContain(
			"    Did not move in the improving direction. Use this as the basis when making a suggestion for the same target",
		);
		expect(block("loop.kind=ci_fix")).toContain("    No comparison data\n");
		expect(block("loop.kind=ci_fix")).toContain(
			"    Part of the earlier period is outside the analysis range\n",
		);
		expect(block("loop.kind=ci_fix")).not.toContain("improving direction");
		expect(block("usage.kind=model_choice")).toContain(
			"    After 2026-09-15T00:00:00.000Z to 2026-09-29T00:00:00.000Z: 5 session(s), main claude-opus-5-5 60.0%, subagent claude-haiku-4-5 40.0%\n",
		);
		expect(block("usage.kind=model_choice")).not.toContain(
			"improving direction",
		);
	});

	// improvement-loop.md「Fidelity」: 10 sessionに満たなければ提案を作らず、必要なsession数を出す。
	it("makes no target when fewer than 10 sessions were analyzed", () => {
		const { stdout, code } = summarize([], {
			stdout: JSON.stringify(output(sufficientSessions().slice(0, 7))),
		});
		expect(code).toBe(0);
		expect(stdout).toContain(
			"Not enough data, so no suggestions are made: 7 Claude Code session(s) analyzed. Suggestions need at least 10 (3 more needed)\n",
		);
		expect(stdout).not.toContain("a suggestion can be made");
	});

	// improvement-loop.md「Codexからの入口」「作る条件」: `--agent codex`はCodexのsessionだけで条件を数え、
	// Codexではmodel_choiceの提案を作らない。圧縮はCodexが自動と手動を区別しないため`compactions`を示す。
	it("judges the targets from Codex sessions only with --agent codex and makes no model_choice target", () => {
		const asCodex = (
			s: ReturnType<typeof sufficientSessions>[number],
			i: number,
		) => {
			const id = `c${String(i + 1).padStart(2, "0")}`;
			const usage = {
				...s.usage,
				compactions_auto: null,
				compactions_manual: null,
				compactions: i < 3 ? 4 : 0,
				kinds: i < 3 ? ["frequent_compaction"] : [],
			};
			return {
				...s,
				agent_session_id: id,
				agent: "codex",
				report: { ...s.report, agent_session_id: id, agent: "codex" },
				usage,
			};
		};
		// Codexのsessionは`compactions_auto`がnullであり、Claude Codeのsessionの型に収まらない。
		const codex = sufficientSessions().map(asCodex) as unknown as ReturnType<
			typeof sufficientSessions
		>;
		const claude = sufficientSessions().slice(0, 4);
		const result = summarize(["--agent", "codex", "--no-send"], {
			stdout: JSON.stringify(output([...claude, ...codex])),
		});
		expect(result.hfArgs).toEqual([
			"insights",
			"--json",
			"--agent",
			"codex",
			"--no-send",
		]);
		expect(result.stdout).toContain(
			"- intervention.kind=continue: a suggestion can be made (5 session(s), 12 time(s))\n",
		);
		expect(result.stdout).toContain(
			"- usage.kind=frequent_compaction: a suggestion can be made (3 session(s))\n",
		);
		expect(result.stdout).toMatch(/ c03 .* 4 compaction\(s\)/);
		expect(result.stdout).not.toContain(" s01 ");
		expect(result.stdout).not.toContain("usage.kind=model_choice");
		const few = summarize(["--agent", "codex"], {
			stdout: JSON.stringify(
				output([...sufficientSessions(), ...codex.slice(0, 7)]),
			),
		});
		expect(few.stdout).toContain(
			"Not enough data, so no suggestions are made: 7 Codex session(s) analyzed. Suggestions need at least 10 (3 more needed)\n",
		);
	});

	// client-updates.md「pluginが必要とするCLIの版」: Codexではhookが判定しないため、CLIを起動する入口で判定する。
	// 接続先を与えたbuild（CIのbuild）は同じbuildのCLIと組で使うため、hookと同じく判定しない。
	const olderCli = () => {
		const dir = tempDir("hf-bin-");
		writeFileSync(
			join(dir, "harnessforce"),
			`#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.9.0; exit 0; fi\necho insights > "${dir}/ran.txt"\nexit 0\n`,
		);
		chmodSync(join(dir, "harnessforce"), 0o755);
		const result = spawnSync(process.execPath, [SCRIPT, "--agent", "codex"], {
			encoding: "utf8",
			env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
		});
		return { result, ran: existsSync(join(dir, "ran.txt")) };
	};

	it.runIf(!IS_DEV_BUILD)(
		"stops with the required CLI version line before running insights when the CLI is older",
		() => {
			const { result, ran } = olderCli();
			expect(result.status).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).toBe(
				`Harnessforce plugin needs CLI ${REQUIRED_CLI_VERSION} or later, but CLI 0.9.0 is installed. Update it: \`npm install -g @harnessforce/cli@latest\`\n`,
			);
			expect(ran).toBe(false);
		},
	);

	it.runIf(IS_DEV_BUILD)(
		"runs insights without checking the CLI version in a build with a given connection",
		() => {
			const { result, ran } = olderCli();
			expect(result.stderr).not.toContain("Harnessforce plugin needs CLI");
			expect(ran).toBe(true);
		},
	);

	it("refuses an unknown --agent without running harnessforce", () => {
		for (const args of [["--agent", "gemini"], ["--agent"]]) {
			const result = summarize(args, { stdout: "" });
			expect(result).toMatchObject({ code: 2, hfArgs: undefined });
		}
	});

	// improvement-loop.md「作る条件」: 提案はClaude Codeのsessionからだけ作り、Codexのsessionを条件と根拠に数えない。
	it("judges the targets from Claude Code sessions only", () => {
		const codex = Array.from({ length: 3 }, (_, i) => {
			const id = `c${i}`;
			return {
				...session(id, 20 + i, {
					...report(id, at(20 + i), { interventions: { ci_relay: [9, 5] } }),
					agent: "codex",
				}),
				agent: "codex",
			};
		});
		const sessions = [...sufficientSessions().slice(0, 9), ...codex];
		const { stdout } = summarize([], {
			stdout: JSON.stringify({
				...output(sessions),
				sufficient: { claude_code: false, codex: true },
			}),
		});
		expect(stdout).toContain(
			"Not enough data, so no suggestions are made: 9 Claude Code session(s) analyzed. Suggestions need at least 10 (1 more needed)\n",
		);
		const sufficient = summarize([], {
			stdout: JSON.stringify(output([...sufficientSessions(), ...codex])),
		}).stdout;
		expect(sufficient).toContain(
			"- intervention.kind=ci_relay: Not enough data: needs at least 3 sessions and at least 10 times in total (2 session(s), 7 time(s) more needed)\n",
		);
		expect(sufficient).not.toContain(" c0 ");
	});
});
