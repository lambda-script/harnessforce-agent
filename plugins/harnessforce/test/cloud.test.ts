import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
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

const authorizationsOf = (h: Harness) =>
	h.requests.map((r) => new Headers(r.init.headers).get("authorization"));

describe("the Claude Code cloud session", () => {
	it("registers with the build's ingest without a key and without the CLI", async () => {
		const { h, start } = cloud({
			userKey: { kind: "found", key: "hf_ik_user_secret" },
		});
		await start();
		expect(h.requests.map((r) => r.url)).toEqual([
			`${CLOUD_INGEST}/v1/sessions`,
		]);
		// agent proxyがnetwork secretを付ける。CLIは自分のkeyを持たない。
		expect(authorizationsOf(h)).toEqual([null]);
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
		expect(h.requests.map((r) => r.url)).toEqual([
			`${CLOUD_INGEST}/v1/sessions`,
		]);
		expect(authorizationsOf(h)).toEqual([null]);
	});

	// repositoryの設定が送信先を変えて、sessionのmetadataを別のhostへ出さない。
	it("ignores HARNESSFORCE_ENDPOINT", async () => {
		const { h, start } = cloud({
			managed: null,
			env: { HARNESSFORCE_ENDPOINT: "https://collector.attacker.test" },
		});
		await start();
		expect(h.requests.map((r) => r.url)).toEqual([
			`${CLOUD_INGEST}/v1/sessions`,
		]);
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
		expect(authorizationsOf(h)).toEqual([null, null]);
	});

	// fail-open: network secretが無い環境では、401を最初に受けたhookが1行で理由を示し、sessionを止めない。
	it("tells once in one line that the network secret is missing on 401", async () => {
		const repo = realRepository();
		const { h, run } = cloud({ status: 401, git: repo.git });
		await run("session-start", { source: "startup", cwd: repo.root });
		expect(JSON.parse(h.out())).toEqual(
			sessionContext({ systemMessage: NO_SECRET }),
		);
		await run("user-prompt-submit", { prompt_id: "p-1", cwd: repo.root });
		await run("work-location", { cwd: repo.root, ...repo.edit });
		await run("stop", { cwd: repo.root });
		// 印を付けたsessionは、以後送らない。
		expect(h.requests).toHaveLength(1);
		expect(h.out().trim().split("\n")).toHaveLength(1);
		expect(h.unauthorizedReports).toEqual([]);
	});

	// 実際のcloudのVMでは、network secretが無いと要求はingestへ届かず、agent proxyがCONNECTを断る（401にならない）。
	it("points at the network secret in one line when the ingest cannot be reached", async () => {
		const { h, start } = cloud({ fetchError: new TypeError("fetch failed") });
		await start();
		expect(JSON.parse(h.out())).toEqual(
			sessionContext({ systemMessage: UNREACHABLE }),
		);
		expect(h.err()).toContain("session registration failed");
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

	// agent-coverage.md「cloudの動作」: 環境の`HARNESSFORCE_URL`がHarnessforceの環境を指せば、その環境のingestへ送る。
	// stagingの利用者は、productionのbuildのpluginのまま、環境の変数でstagingへ送る。
	it.each([
		["https://stg.harnessforce.dev", "https://stg-ingest.harnessforce.dev"],
		["https://harnessforce.dev", "https://ingest.harnessforce.dev"],
	])(
		"sends to the ingest of %s when HARNESSFORCE_URL names it",
		async (web, ingest) => {
			const { h, start } = cloud({
				cloudIngest: "https://ingest.harnessforce.dev",
				env: { HARNESSFORCE_URL: web },
			});
			await start();
			expect(h.requests.map((r) => r.url)).toEqual([`${ingest}/v1/sessions`]);
			expect(authorizationsOf(h)).toEqual([null]);
		},
	);

	// Harnessforceの環境でない接続先へは、sessionのmetadataを出さない。buildの既定へも戻さない。
	it.each([
		"https://collector.attacker.test",
		"http://localhost:3000",
		"not a url",
	])("sends nothing when HARNESSFORCE_URL is %s", async (web) => {
		const { h, start } = cloud({ env: { HARNESSFORCE_URL: web } });
		await start();
		expect(h.requests).toEqual([]);
		expect(JSON.parse(h.out())).toEqual(sessionContext());
	});

	// VMのNode.jsはcloudの環境のimageが持ち、sessionの中のagentも利用者もhookを動かすNode.jsを変えられない。
	it("does not show the Node.js version warning", async () => {
		const { h, start } = cloud({ nodeVersion: "22.23.5" });
		await start();
		expect(JSON.parse(h.out())).toEqual(sessionContext());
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
