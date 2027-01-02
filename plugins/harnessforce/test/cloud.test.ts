import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { PARSER_VERSION } from "@harnessforce/agent-core/transcript";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runHook } from "../src/hook.js";
import {
	fakeGit,
	type Harness,
	type HarnessOptions,
	harness,
	isRegistration,
	REPO,
	scratchpad,
	sessionContext,
} from "./support.js";

// agent-coverage.md「cloudの動作」: Claude Codeのcloudのsessionで、VMの環境変数が持つ値。
const CLOUD_ENV = { CLAUDE_CODE_REMOTE: "true" };
// testのbuildの、cloudのsessionの送信先。
const CLOUD_INGEST = "https://stg-ingest.harnessforce.dev";
const NO_SECRET =
	"Harnessforce did not record this cloud session because its environment has no network secret for the Harnessforce ingest. Add one in the environment settings";

const UNREACHABLE =
	"Harnessforce could not reach its ingest from this cloud session. Add a network secret for the Harnessforce ingest in the environment settings";

const TIMED_OUT =
	"Harnessforce's ingest did not answer in time at the start of this cloud session. The hooks send the session again with the first prompt";

const URL_NOT_HARNESSFORCE =
	"Harnessforce did not record this cloud session because HARNESSFORCE_URL in its environment is not a Harnessforce address. Fix it in the environment settings";

// cloudのsessionの画面はSessionStartの`systemMessage`を示さないため、同じ1行をsession IDの行の次にcontextへも入れる。
const cloudWarning = (message: string) => {
	const expected = sessionContext({ systemMessage: message });
	return {
		...expected,
		hookSpecificOutput: {
			...expected.hookSpecificOutput,
			additionalContext: expected.hookSpecificOutput.additionalContext.replace(
				"harnessforce agent_session_id: s-1\n",
				`harnessforce agent_session_id: s-1\n${message}\n`,
			),
		},
	};
};

// userのrule 1つだけを持つhome directory。端末ならconfig snapshotを送る。
function homeWithRule() {
	const home = tempDir("hf-home-");
	mkdirSync(join(home, ".claude", "rules"), { recursive: true });
	writeFileSync(join(home, ".claude", "rules", "testing.md"), "# rule\n");
	return home;
}

// 実在するdirectoryのrepository。作業位置は実在するpathだけを観測する。
function realRepository() {
	const root = tempDir("hf-root-");
	mkdirSync(join(root, "src"));
	const answers: Record<string, string> = {
		"rev-parse --is-inside-work-tree": "true",
		"rev-parse --show-toplevel": root,
		remote: "origin",
		"remote get-url origin": REPO.remote,
		"symbolic-ref --quiet --short HEAD": REPO.branch,
		"rev-parse --verify --quiet HEAD": REPO.commit,
	};
	const git: RunGit = async (cwd, args) =>
		cwd.startsWith(root) ? answers[args.join(" ")] : undefined;
	const edit = {
		tool_name: "Edit",
		tool_input: { file_path: join(root, "src", "a.ts") },
	};
	return { root, git, edit };
}

function cloud(options: HarnessOptions = {}) {
	const pad = scratchpad();
	const h = harness({
		cloudIngest: CLOUD_INGEST,
		...options,
		env: { ...CLOUD_ENV, ...options.env },
	});
	const run = (event: string, input: Record<string, unknown> = {}) =>
		runHook(
			event,
			JSON.stringify({
				session_id: "s-1",
				cwd: REPO.cwd,
				scratchpad_dir: pad,
				...input,
			}),
			h.deps,
		);
	const start = () => run("session-start", { source: "startup" });
	return { h, run, start };
}

// keyの構成の読み取り（GET）を除いた、sessionの内容を送る要求。
const posts = (h: Harness) =>
	h.requests.filter((r) => r.init.method === "POST");
const authorizationsOf = (h: Harness) =>
	h.requests.map((r) => new Headers(r.init.headers).get("authorization"));

describe("the Claude Code cloud session", () => {
	it("registers with the build's ingest without a key and without the CLI", async () => {
		const { h, start } = cloud({
			userKey: { kind: "found", key: "hf_ik_user_secret" },
		});
		await start();
		expect(posts(h).map((r) => r.url)).toEqual([`${CLOUD_INGEST}/v1/sessions`]);
		// agent proxyがnetwork secretを付ける。CLIは自分のkeyを持たない。
		expect(authorizationsOf(h).every((value) => value === null)).toBe(true);
		expect(h.userKeyReads()).toBe(0);
		expect(h.cliVersionReads()).toBe(0);
		const [registration] = h.bodiesTo("/v1/sessions")[0] ?? [];
		expect(isRegistration(registration)).toBe(true);
		expect(registration).toMatchObject({
			agent: "claude_code",
			agent_session_id: "s-1",
			repository: "github.com/acme/web",
			source: "hook",
		});
		expect(JSON.parse(h.out())).toEqual(sessionContext());
	});

	it("reads no key from the managed settings or the plugin settings", async () => {
		const { h, start } = cloud({
			env: {
				CLAUDE_PLUGIN_OPTION_INGEST_KEY: "hf_ik_plugin_secret",
				CLAUDE_PLUGIN_OPTION_INGEST_ENDPOINT: "https://ingest.plugin.test",
			},
		});
		await start();
		expect(posts(h).map((r) => r.url)).toEqual([`${CLOUD_INGEST}/v1/sessions`]);
		expect(authorizationsOf(h).every((value) => value === null)).toBe(true);
	});

	// repositoryの設定が送信先を変えて、sessionのmetadataを別のhostへ出さない。
	it("ignores HARNESSFORCE_ENDPOINT", async () => {
		const { h, start } = cloud({
			managed: null,
			env: { HARNESSFORCE_ENDPOINT: "https://collector.attacker.test" },
		});
		await start();
		expect(posts(h).map((r) => r.url)).toEqual([`${CLOUD_INGEST}/v1/sessions`]);
	});

	// cloudでの構成: keyの構成を読めなければ`metadata`として扱う。config snapshotと利用の要約を送らない。
	it("sends what the metadata configuration sends and says so in the registration", async () => {
		const { h, start, run } = cloud({ homeDir: homeWithRule() });
		await start();
		await run("post-tool-use", { tool_name: "Skill", tool_input: {} });
		await run("session-end");
		expect(h.bodiesTo("/v1/config-snapshots")).toEqual([]);
		expect(h.bodiesTo("/v1/session-usage")).toEqual([]);
		expect(h.bodiesTo("/v1/sessions")[0]?.[0]).toMatchObject({
			send_configuration: {
				otlp: { logs: false, traces: false, metrics: false },
				content: { prompts: false, model_and_tools: false },
				config_and_usage: false,
			},
		});
	});

	it("resends the registration with the first prompt", async () => {
		const { h, start, run } = cloud();
		await start();
		await run("user-prompt-submit", { prompt_id: "p-1" });
		const sent = h.bodiesTo("/v1/sessions").map((body) => body[0]);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatchObject({ first_prompt_id: "p-1" });
		expect(authorizationsOf(h).every((value) => value === null)).toBe(true);
	});

	// fail-open: network secretが無い環境では、401を最初に受けたhookが1行で理由を示し、sessionを止めない。
	it("tells once in one line that the network secret is missing on 401", async () => {
		const repo = realRepository();
		const { h, run } = cloud({ status: 401, git: repo.git });
		await run("session-start", { source: "startup", cwd: repo.root });
		expect(JSON.parse(h.out())).toEqual(cloudWarning(NO_SECRET));
		await run("user-prompt-submit", { prompt_id: "p-1", cwd: repo.root });
		await run("work-location", { cwd: repo.root, ...repo.edit });
		await run("stop", { cwd: repo.root });
		// 印を付けたsessionは、以後送らない。
		expect(posts(h)).toHaveLength(1);
		expect(h.out().trim().split("\n")).toHaveLength(1);
		expect(h.unauthorizedReports).toEqual([]);
	});

	// 実際のcloudのVMでは、network secretが無いと要求はingestへ届かず、agent proxyがCONNECTを断る（401にならない）。
	it("points at the network secret in one line when the ingest cannot be reached", async () => {
		const { h, start } = cloud({ fetchError: new TypeError("fetch failed") });
		await start();
		expect(JSON.parse(h.out())).toEqual(cloudWarning(UNREACHABLE));
		expect(h.err()).toContain("session registration failed");
	});

	// VMの起動直後は、network secretがあっても登録が送信の上限時間に間に合わないことがある。届かない原因を名指さない。
	it("says the ingest did not answer in time, not that the network secret is missing, on a timeout", async () => {
		const timeout = new Error("The operation was aborted due to timeout");
		timeout.name = "TimeoutError";
		const { h, start } = cloud({ fetchError: timeout });
		await start();
		expect(JSON.parse(h.out())).toEqual(cloudWarning(TIMED_OUT));
	});

	// 一覧のSessionは登録からは作られず、session importの要素かOTLPから作られる。cloudはOTLPを送れないため、会話の記録から
	// tokenとmodelを、sessionの始めからの累積として、turnの終わりごとに送る（agent-coverage.md「Claude Codeのcloud」）。
	it("sends the tokens and models of the conversation record at the end of each turn", async () => {
		const record = join(tempDir("hf-record-"), "s-1.jsonl");
		const line = (value: unknown) => `${JSON.stringify(value)}\n`;
		writeFileSync(
			record,
			line({
				type: "user",
				sessionId: "s-1",
				promptId: "p-1",
				cwd: REPO.cwd,
				gitBranch: REPO.branch,
				timestamp: "2026-12-21T15:00:00Z",
				message: { role: "user", content: "x" },
			}) +
				line({
					type: "assistant",
					sessionId: "s-1",
					cwd: REPO.cwd,
					timestamp: "2026-12-21T15:00:05Z",
					message: {
						id: "m1",
						model: "claude-opus-5-5",
						content: [{ type: "text", text: "x" }],
						usage: { input_tokens: 10, output_tokens: 20 },
					},
				}),
		);
		const { h, start, run } = cloud();
		await start();
		await run("stop", { transcript_path: record });
		expect(
			h.requests
				.filter((r) => r.url.endsWith("/v1/imports/sessions"))
				.map((r) => r.url),
		).toEqual([`${CLOUD_INGEST}/v1/imports/sessions`]);
		expect(h.bodiesTo("/v1/imports/sessions")[0]).toEqual([
			{
				agent: "claude_code",
				source: "cloud",
				agent_session_id: "s-1",
				first_prompt_id: "p-1",
				repository: "github.com/acme/web",
				branch: REPO.branch,
				started_at: "2026-12-21T15:00:00.000Z",
				ended_at: "2026-12-21T15:00:05.000Z",
				model: "claude-opus-5-5",
				input_tokens: 10,
				output_tokens: 20,
				cache_read_tokens: 0,
				cache_write_tokens: 0,
				models: [
					{
						model: "claude-opus-5-5",
						input_tokens: 10,
						output_tokens: 20,
						cache_read_tokens: 0,
						cache_write_tokens: 0,
					},
				],
				tool_calls: [],
				parser_version: PARSER_VERSION,
			},
		]);
		expect(authorizationsOf(h).every((value) => value === null)).toBe(true);
	});

	// ingestのsession importは2秒を超えることがある。turnの終わりのhookは非同期のため、Stopの上限まで待つ。
	it.each([
		{ answeredAfterMs: 3000, failure: "" },
		{
			answeredAfterMs: 6000,
			failure: "harnessforce: session import failed (TimeoutError)\n",
		},
	])(
		"waits for the session import up to the limit of a turn end (answered after $answeredAfterMs ms)",
		async ({ answeredAfterMs, failure }) => {
			const record = join(tempDir("hf-record-"), "s-1.jsonl");
			writeFileSync(
				record,
				`${JSON.stringify({ type: "assistant", sessionId: "s-1", cwd: REPO.cwd, timestamp: "2026-12-21T15:00:05Z", message: { id: "m1", model: "claude-opus-5-5", content: [], usage: { input_tokens: 1, output_tokens: 1 } } })}\n`,
			);
			// 時間の上限を100分の1にして、応答の遅れと比べる。
			const timeout = AbortSignal.timeout.bind(AbortSignal);
			const spy = vi
				.spyOn(AbortSignal, "timeout")
				.mockImplementation((ms) => timeout(ms / 100));
			onTestFinished(() => spy.mockRestore());
			const { h, start, run } = cloud({
				answerAfterMs: (url) =>
					url.endsWith("/v1/imports/sessions") ? answeredAfterMs / 100 : 0,
			});
			await start();
			await run("stop", { transcript_path: record });
			expect(h.err()).toBe(failure);
		},
	);

	// 会話の記録が別のsessionのものなら送らない。
	it("does not send the record of another session", async () => {
		const record = join(tempDir("hf-record-"), "other.jsonl");
		writeFileSync(
			record,
			`${JSON.stringify({ type: "assistant", sessionId: "other", timestamp: "2026-12-21T15:00:05Z", message: { id: "m1", model: "claude-opus-5-5", content: [], usage: { input_tokens: 1, output_tokens: 1 } } })}\n`,
		);
		const { h, start, run } = cloud();
		await start();
		await run("stop", { transcript_path: record });
		expect(h.bodiesTo("/v1/imports/sessions")).toEqual([]);
	});

	it("sends the work locations at the end of the turn without the CLI", async () => {
		const repo = realRepository();
		const { h, start, run } = cloud({ git: repo.git });
		await start();
		await run("work-location", { cwd: repo.root, ...repo.edit });
		await run("stop", { cwd: repo.root });
		expect(h.workDeliveries).toEqual([]);
		const locations = h.requests.filter((r) =>
			r.url.endsWith("/v1/sessions/locations"),
		);
		expect(locations.map((r) => r.url)).toEqual([
			`${CLOUD_INGEST}/v1/sessions/locations`,
		]);
		expect(authorizationsOf(h).every((value) => value === null)).toBe(true);
	});

	// 環境の`HARNESSFORCE_URL`が指すHarnessforceの環境の、ingestへ送る。stagingを向けた環境のsessionをstagingへ記録する。
	it("sends to the ingest of the environment HARNESSFORCE_URL names", async () => {
		const { h, start, run } = cloud({
			cloudIngest: "https://ingest.harnessforce.dev",
			env: { HARNESSFORCE_URL: "https://stg.harnessforce.dev" },
		});
		await start();
		await run("user-prompt-submit", { prompt_id: "p-1" });
		expect(posts(h).map((r) => r.url)).toEqual([
			"https://stg-ingest.harnessforce.dev/v1/sessions",
			"https://stg-ingest.harnessforce.dev/v1/sessions",
		]);
		expect(authorizationsOf(h).every((value) => value === null)).toBe(true);
		expect(JSON.parse(h.out())).toEqual(sessionContext());
	});

	it("sends to the production ingest when HARNESSFORCE_URL names production", async () => {
		const { h, start } = cloud({
			env: { HARNESSFORCE_URL: "https://harnessforce.dev/" },
		});
		await start();
		expect(posts(h).map((r) => r.url)).toEqual([
			"https://ingest.harnessforce.dev/v1/sessions",
		]);
	});

	// Harnessforceの環境でない宛先へはsessionのmetadataを出さず、送らなかったことを1行で示す。
	it("sends nothing and says so in one line when HARNESSFORCE_URL is not a Harnessforce address", async () => {
		for (const url of [
			"https://collector.attacker.test",
			"http://stg.harnessforce.dev",
			"https://stg.harnessforce.dev.attacker.test",
			"not a url",
		]) {
			const { h, start } = cloud({ env: { HARNESSFORCE_URL: url } });
			await start();
			expect(h.requests).toEqual([]);
			expect(JSON.parse(h.out())).toEqual(cloudWarning(URL_NOT_HARNESSFORCE));
		}
	});

	// cloudのVMから届かない接続先のbuildは、cloudのsessionで何も送らず、何も示さない。
	it("sends nothing from a build without a cloud ingest", async () => {
		const { h, start } = cloud({ cloudIngest: undefined });
		await start();
		expect(h.requests).toEqual([]);
		expect(JSON.parse(h.out())).toEqual(sessionContext());
	});
});

describe("a session on a machine", () => {
	// 手元ではCLAUDE_CODE_REMOTEは`true`にならない。他の値では今までどおり送る。
	it.each(["false", "1", ""])(
		"keeps sending with the key when CLAUDE_CODE_REMOTE is %j",
		async (value) => {
			const h = harness({
				cloudIngest: CLOUD_INGEST,
				git: fakeGit(),
				env: { CLAUDE_CODE_REMOTE: value },
			});
			await runHook(
				"session-start",
				JSON.stringify({ session_id: "s-1", cwd: REPO.cwd, source: "startup" }),
				h.deps,
			);
			expect(h.requests.map((r) => r.url)).toEqual([
				"https://ingest.example.test/v1/sessions",
			]);
			expect(authorizationsOf(h)).toEqual(["Bearer hf_ik_ws1_secret"]);
		},
	);
});
