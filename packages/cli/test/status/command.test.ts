import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	launcherPath,
	pointFixedCliAt,
} from "@harnessforce/agent-core/cli-location";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { describe, expect, it } from "vitest";
import { holdSessionStart } from "../../src/allow/attribution.js";
import { createImportGit } from "../../src/import/repository.js";
import type { CliDeps } from "../../src/main.js";
import type { AgentRun } from "../../src/shared/agent-plugins.js";
import {
	gitRepository,
	initializedHome,
	initializedKeychain,
	NOW,
	startImportServer,
} from "../import/harness.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { runCli } from "../support/cli.js";

const STATUS_FAILED =
	"Could not read the Harnessforce status because communication with Harnessforce failed. Try again.\n";
const NOT_LOGGED_IN =
	"You are not logged in to Harnessforce. Run `harnessforce login`\n";
const EXPIRED = "Your login has expired. Run `harnessforce login`\n";

const step = (n: number, status: string) => ({
	step: n,
	status,
	url: `https://app.example.test/en/w/acme/step-${n}`,
});

const OWNER = {
	workspace_name: "Acme",
	role: "owner",
	has_seat: true,
	steps: [
		step(2, "done"),
		step(3, "todo"),
		step(4, "unavailable"),
		step(5, "todo"),
	],
};

async function setup(
	options: Parameters<typeof startImportServer>[0] = {},
	cwd: string = gitRepository(),
) {
	const hf = await startImportServer({
		onboarding: { status: 200, body: OWNER },
		...options,
	});
	const home = initializedHome({
		HARNESSFORCE_URL: hf.appUrl,
		HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
		HARNESSFORCE_WORKSPACE_ID: "ws1",
	});
	const keychain = initializedKeychain(hf.origin);
	const run = (argv: string[] = [], deps: Partial<CliDeps> = {}) =>
		runCli(["status", ...argv], {
			defaultUrl: "https://default.example.test",
			now: () => new Date(NOW),
			homeDir: home.home,
			managedDir: managedDir(null),
			keychain: keychain.keychain,
			cwd,
			importGit: createImportGit(process.platform, process.env, process.cwd()),
			...deps,
		});
	return { hf, run, home: home.home };
}

const pkg = JSON.parse(
	readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { version: string };

// client-collection-control.md「端末で何が出るかの表示」: 判定の結果と、agentごとに出るもの、選択と出どころ、写しの取得時刻、版。
const COLLECTION_LINES = [
	"Collection here: sending (Workspace ws1)",
	"Claude Code: session registration and work locations sent, config snapshot sent, usage summary sent, logs, metrics, and traces sent, content sent",
	"Codex: session registration and work locations sent, config snapshot sent, usage summary not sent, logs, metrics, and traces sent, content sent",
	// この端末はstatusLineを包む前にloginしたので、消費率を取得していない。
	"Claude Code usage limits: not collected, because the status line is not wrapped yet. `harnessforce login` wraps it",
	"preset: team (version 2)",
	"Preset team sets these when first chosen: require-link off, omit-config-and-usage off, plugin-auto-update on",
	"Agents: Claude Code, Codex (this machine's choice)",
	"send-content: on (not chosen)",
	"send-recordings: off (not chosen)",
	"require-link: off (this machine's choice)",
	"omit-config-and-usage: off (this machine's choice)",
	"plugin-auto-update: on (not chosen)",
	"session-context: full (not chosen)",
	"mcp: off (not chosen)",
	"Linked repositories: none",
	"Projects this machine agreed to send to Workspace ws1: all (this machine's choice)",
	`List of assigned repositories for Workspace ws1: fetched ${new Date(NOW).toISOString()}`,
	`CLI ${pkg.version}, plugin not seen yet`,
	"Sent from this machine and cannot be stopped:",
	"  - Logs, metrics, and traces of an agent process that started in a repository that sends, for work it later does in a repository that does not (moving during a session, and with Claude Code, later sessions in the same process)",
	"  - Logs, metrics, and traces of a Claude Code process that resumed a session in another directory, sent to the Workspace of the directory it resumed in if that is a repository that sends (including a session that was not sent when it started)",
	"  - user.email and organization.id on Claude Code's logs, metrics, and traces (Claude Code always adds them and has no setting to stop them)",
];

// 何を、どこへ、なぜ送るかの1行（sending.test.ts）。
const sentFromHere = (origin: string) =>
	`Sent from here (github.com/acme/web): Claude Code and Codex send session registration, work locations, config snapshot, usage summary (Claude Code only), and logs, metrics and traces, with prompts, responses, and tool input and output (only the categories the Workspace stores), to Workspace ws1 at ${origin} (preset team is chosen)`;

// onboarding.md「harnessforce status」。
describe("harnessforce status", () => {
	it("prints the workspace, each step and whether this repository is assigned to a project", async () => {
		const { hf, run } = await setup();
		const result = await run();
		expect(result.code).toBe(0);
		expect(result.out).toBe(
			[
				"Acme (owner)",
				"✓ Connect the GitHub App",
				"・ Assign repositories to a project https://app.example.test/en/w/acme/step-3",
				"? Set up telemetry",
				"・ Wait for your first session https://app.example.test/en/w/acme/step-5",
				"This repository (github.com/acme/web) is assigned to a project",
				sentFromHere(hf.origin),
				...COLLECTION_LINES,
				"Harnessforce hooks use CLI 0.8.0 at /usr/local/bin/harnessforce",
				"",
			].join("\n"),
		);
	});

	// catch-layers.md「Weekly limit」: 他の道具がstatusLineを書き換えた端末は「取得しない」と分かる。
	it.each([
		["collected", "harnessforce status-line", undefined],
		["replaced", "other-hud", "something else replaced"],
		["off", "other-hud", undefined],
	])("tells the usage limits are %s", async (state, command, expected) => {
		const { run, home } = await setup();
		const path = join(home, ".claude", "settings.json");
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			path,
			JSON.stringify({
				...JSON.parse(readFileSync(path, "utf8")),
				statusLine: { type: "command", command },
			}),
		);
		writeFileSync(
			join(home, ".harnessforce", "status-line.json"),
			JSON.stringify({ [path]: {} }),
		);
		if (state === "off") mergeDeviceConfig(home, { send_usage_limits: false });

		const { out } = await run();
		const json = JSON.parse((await run(["--json"])).out);

		const line = out.split("\n").find((l) => l.startsWith("Claude Code usage"));
		if (expected === undefined) expect(line).toBeUndefined();
		else expect(line).toContain(expected);
		expect(json.collection.claude_code_usage_limits).toBe(
			state === "off" ? null : state,
		);
	});

	// client-collection-control.md「構成によらない選択」: metadataを最初に選んだ端末は、紐付けたrepositoryだけを送り、pluginを固定する。
	it("shows require-link on and plugin-auto-update off on a new machine that chose the metadata preset", async () => {
		const { run, home } = await setup();
		const path = join(home, ".harnessforce", "config.json");
		const {
			preset: _preset,
			preset_version: _version,
			require_link: _requireLink,
			omit_config_and_usage: _omit,
			plugin_auto_update: _autoUpdate,
			...rest
		} = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		writeFileSync(path, JSON.stringify(rest));
		const chosen = await runCli(["config", "preset", "metadata"], {
			homeDir: home,
		});
		expect(chosen.code).toBe(0);

		const lines = (await run()).out.split("\n");
		expect(lines).toEqual(
			expect.arrayContaining([
				"Collection here: not sending: this machine sends linked repositories only (require-link is on) and this repository is not linked. Run `harnessforce link`",
				"preset: metadata (version 2)",
				"Preset metadata sets these when first chosen: require-link on, omit-config-and-usage off, plugin-auto-update off",
				"require-link: on (this machine's choice)",
				"plugin-auto-update: off (this machine's choice)",
			]),
		);
		const json = JSON.parse((await run(["--json"])).out);
		expect(json.collection.choices).toMatchObject({
			require_link: { value: true, source: "device" },
			plugin_auto_update: { value: false, source: "device" },
		});
		expect(json.collection.preset).toMatchObject({
			name: "metadata",
			first_choice: { "require-link": true, "plugin-auto-update": false },
			first_choice_differences: [],
		});
	});

	// loginは既にある真偽値の`autoUpdate`を変えない。`plugin-auto-update`がoffでもClaude Codeが更新し続ける端末を示す。
	it("says when Claude Code still updates the plugin while plugin-auto-update is off", async () => {
		const { run, home } = await setup();
		mergeDeviceConfig(home, {});
		const path = join(home, ".harnessforce", "config.json");
		writeFileSync(
			path,
			JSON.stringify({
				...JSON.parse(readFileSync(path, "utf8")),
				plugin_auto_update: false,
			}),
		);
		const settingsPath = join(home, ".claude", "settings.json");
		writeFileSync(
			settingsPath,
			JSON.stringify({
				...JSON.parse(readFileSync(settingsPath, "utf8")),
				extraKnownMarketplaces: {
					"harnessforce-agent": {
						source: {
							source: "github",
							repo: "lambda-script/harnessforce-agent",
						},
						autoUpdate: true,
					},
				},
			}),
		);
		const out = (await run()).out;
		expect(out).toContain("plugin-auto-update: off (this machine's choice)\n");
		expect(out).toContain(
			"Claude Code still updates the Harnessforce plugin automatically, because `harnessforce login` keeps the autoUpdate already in its settings. Run `harnessforce config set plugin-auto-update off` to pin it\n",
		);
		expect(
			JSON.parse((await run(["--json"])).out).collection.choices
				.plugin_auto_update,
		).toEqual({
			value: false,
			source: "device",
			claude_code_auto_update: true,
		});
	});

	// client-collection-control.md「非対話の導入と、組織が配る構成」: 読めないmanaged.jsonは判定に効かせず、読めないことを示す。
	it("says an unreadable managed.json is not applied, and keeps sending as this machine chose", async () => {
		const { run, home } = await setup();
		const managedFile = join(home, "managed.json");
		writeFileSync(managedFile, "{");
		const result = await run([], { managedFile });
		expect(result.code).toBe(0);
		expect(result.out).toContain("Collection here: sending (Workspace ws1)\n");
		expect(result.out).toContain(
			"preset: team (version 2)\nPreset team sets these when first chosen: require-link off, omit-config-and-usage off, plugin-auto-update on\n/etc/harnessforce/managed.json cannot be read, so its preset and Workspaces are not applied, and no preset can be chosen until it is fixed\n",
		);
	});

	// session-scope.md「端末での保留」: 保留している件数を、理由ごとに次に打つcommandと期限とともに示す。
	it("shows the work held on this machine per reason with the next command and when it is discarded", async () => {
		const { run, home } = await setup();
		await holdSessionStart(
			home,
			{ agent: "claude_code", sessionId: "s-1" },
			{
				result: "not_assigned",
				workspaceId: undefined,
				project: undefined,
				repository: "github.com/acme/held",
			},
			NOW,
		);
		const result = await run();
		expect(result.out).toContain(
			[
				"Held on this machine and not sent yet (sent once the repository can be sent, discarded after 7 days):",
				"  not_assigned: 1 item of 1 session, the oldest discarded at 2026-10-04T00:00:00.000Z. Run `harnessforce link` in the repository",
				"After assigning or linking a repository, run `harnessforce import` to bring in its work that is no longer held",
			].join("\n"),
		);
		expect(JSON.parse((await run(["--json"])).out).held).toEqual([
			{
				reason: "not_assigned",
				items: 1,
				sessions: 1,
				expires_at: "2026-10-04T00:00:00.000Z",
				next_command: "harnessforce link",
			},
		]);
	});

	it("shows the held work in Japanese where the locale is Japanese", async () => {
		const { run, home } = await setup();
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-1" },
			{
				result: "unidentified",
				workspaceId: undefined,
				project: undefined,
				repository: undefined,
			},
			NOW,
		);
		await holdSessionStart(
			home,
			{ agent: "claude_code", sessionId: "s-2" },
			{
				result: "not_assigned",
				workspaceId: undefined,
				project: undefined,
				repository: "github.com/acme/held",
			},
			NOW,
		);
		const result = await run([], { env: { LANG: "ja_JP.UTF-8" } });
		expect(result.out).toContain(
			[
				"この端末で保留していて、まだ送っていない作業（repositoryを送れるようになったら送り、7日で捨てます）:",
				"  not_assigned: 1個のsessionの1件。最も古いものを2026/10/04 9:00（日本時間）に捨てます。repositoryの中で`harnessforce link`を実行してください",
				"  unidentified: 1個のsessionの1件（GitHubのremoteを持つrepositoryの外で始めたもの）。最も古いものを2026/10/04 9:00（日本時間）に捨てます",
				"repositoryを割り当てるかlinkした後、`harnessforce import`を実行すると、保留から外れたそのrepositoryの作業を取り込めます",
			].join("\n"),
		);
	});

	it("says the repository is not assigned to a project when the repository list does not have it", async () => {
		const { run } = await setup({
			repositories: () => ({
				status: 200,
				body: {
					items: [{ repository: "github.com/acme/api" }],
					next_cursor: null,
				},
			}),
		});
		const result = await run();
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			"This repository (github.com/acme/web) is not assigned to a project\n",
		);
	});

	it("prints the onboarding response with the repository as one JSON object for --json", async () => {
		const { run } = await setup({
			repositories: () => ({
				status: 200,
				body: {
					items: [{ repository: "github.com/acme/api" }],
					next_cursor: null,
				},
			}),
		});
		const result = await run(["--json"]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toEqual({
			...OWNER,
			codex_hooks: null,
			repository: { name: "github.com/acme/web", connected: false },
			outdated_agents: [],
			hook_cli: { path: "/usr/local/bin/harnessforce", version: "0.8.0" },
			otel_headers_helper: null,
			repository_status: null,
			held: [],
			collection: expect.objectContaining({
				decision: expect.objectContaining({
					result: "not_assigned",
					repository: "github.com/acme/web",
					next_command: "harnessforce link",
				}),
				cli_version: pkg.version,
			}),
		});
	});

	it("matches the repository against aliases on every page of the repository list", async () => {
		const { run } = await setup({
			repositories: (cursor) => ({
				status: 200,
				body:
					cursor === null
						? {
								items: [{ repository: "github.com/acme/api" }],
								next_cursor: "c1",
							}
						: {
								items: [{ repository: "github.com/acme/web" }],
								next_cursor: null,
							},
			}),
		});
		const result = await run(["--json"]);
		expect(JSON.parse(result.out).repository).toEqual({
			name: "github.com/acme/web",
			connected: true,
		});
	});

	it("shows the unfinished admin steps to a Member in step order", async () => {
		const { hf, run } = await setup({
			onboarding: {
				status: 200,
				body: {
					workspace_name: "Acme",
					role: "member",
					has_seat: true,
					steps: [step(4, "done"), step(5, "todo")],
					admin_steps: [step(2, "todo")],
				},
			},
		});
		const result = await run();
		expect(result.out).toBe(
			[
				"Acme (member)",
				"・ Connect the GitHub App https://app.example.test/en/w/acme/step-2",
				"✓ Set up telemetry",
				"・ Wait for your first session https://app.example.test/en/w/acme/step-5",
				"This repository (github.com/acme/web) is assigned to a project",
				sentFromHere(hf.origin),
				...COLLECTION_LINES,
				"Harnessforce hooks use CLI 0.8.0 at /usr/local/bin/harnessforce",
				"",
			].join("\n"),
		);
	});

	it("leaves the repository null outside a git repository and does not send the remote URL", async () => {
		const { hf, run } = await setup({}, "/nonexistent/hf-not-a-repo");
		const result = await run(["--json"]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out).repository).toBeNull();
		const text = await run();
		expect(text.out).not.toContain("This repository");
		expect(JSON.stringify(hf.requests)).not.toContain("Acme/Web");
	});

	it("leaves the repository null when the repository has no origin remote", async () => {
		const { run } = await setup(
			{},
			gitRepository("git@github.com:Acme/Web.git", "upstream"),
		);
		const result = await run(["--json"]);
		expect(JSON.parse(result.out).repository).toBeNull();
	});

	// Workspaceの名前とstepのURLはserverから届く。端末の制御文字と文字の向きを変える文字は表示しない。
	it("does not print terminal control characters from the workspace name or a step URL", async () => {
		const { run } = await setup({
			onboarding: {
				status: 200,
				body: {
					...OWNER,
					workspace_name:
						"\u001b]8;;https://evil.example\u0007Acme\u009b2K株式会社\u202e",
					steps: [
						{
							step: 3,
							status: "todo",
							url: "https://app.example.test/step-3\u001b[1A\r",
						},
					],
				},
			},
		});
		const result = await run();
		expect(result.code).toBe(0);
		expect(result.out.split("\n").slice(0, 2)).toEqual([
			"]8;;https://evil.exampleAcme2K株式会社 (owner)",
			"・ Assign repositories to a project https://app.example.test/step-3[1A",
		]);
	});

	it("exits 0 for a Viewer with no steps", async () => {
		const { run } = await setup({
			onboarding: {
				status: 200,
				body: {
					workspace_name: "Acme",
					role: "viewer",
					has_seat: false,
					steps: [],
				},
			},
		});
		const result = await run();
		expect(result.code).toBe(0);
		expect(result.out.split("\n")[0]).toBe("Acme (viewer)");
	});

	describe("the Node.js version", () => {
		it("tells the version to update to when this Node.js is unpatched", async () => {
			const { run } = await setup();
			const result = await run([], { nodeVersion: "26.15.0" });
			expect(result.code).toBe(0);
			expect(result.out).toContain(
				"Node.js 26.15.0 has unfixed security issues. Update Node.js to 26.15.1 or later\n",
			);
		});

		it.each(["26.15.1", "22.24.0", "24.24.0"])(
			"says nothing on the patched %s",
			async (nodeVersion) => {
				const { run } = await setup();
				expect((await run([], { nodeVersion })).out).not.toContain(
					"security issues",
				);
			},
		);
	});

	// onboarding.md「harnessforce status」とcorrelation.md「agentの版」: 古いagentごとに1行、--jsonではoutdated_agents。
	describe("agent versions", () => {
		const versions =
			(outputs: Record<string, string | undefined>): CliDeps["agentVersion"] =>
			async (agent) =>
				outputs[agent];
		const CLAUDE_OLD =
			"Claude Code 2.1.100 is older than 2.1.214, the oldest version the Harnessforce hooks support. Update Claude Code.";
		const CODEX_OLD =
			"Codex 0.169.0 is older than 0.170.0, the oldest version Harnessforce supports. Update Codex.";

		it("adds a line for each agent older than the oldest version the hooks support, Claude Code first", async () => {
			const { run } = await setup();
			const result = await run([], {
				agentVersion: versions({
					claude: "2.1.100 (Claude Code)\n",
					codex: "codex-cli 0.169.0\n",
				}),
			});
			expect(result.code).toBe(0);
			expect(result.out.split("\n").slice(-4)).toEqual([
				CLAUDE_OLD,
				CODEX_OLD,
				"Harnessforce hooks use CLI 0.8.0 at /usr/local/bin/harnessforce",
				"",
			]);
		});

		it("lists the outdated agents in --json", async () => {
			const { run } = await setup();
			const result = await run(["--json"], {
				agentVersion: versions({
					claude: "2.1.100 (Claude Code)",
					codex: "codex-cli 0.169.0",
				}),
			});
			expect(JSON.parse(result.out).outdated_agents).toEqual([
				{ agent: "claude_code", version: "2.1.100", minimum: "2.1.214" },
				{ agent: "codex", version: "0.169.0", minimum: "0.170.0" },
			]);
		});

		it.each([
			["the minimum version", "2.1.214 (Claude Code)", "codex-cli 0.170.0"],
			["newer versions", "2.2.0 (Claude Code)", "codex-cli 0.200.1"],
			[
				"a pre-release of the minimum version",
				"2.1.214-alpha.1 (Claude Code)",
				"codex-cli 0.170.0-alpha.2",
			],
			["versions it cannot read", undefined, "codex-cli"],
		])("says nothing about %s", async (_, claude, codex) => {
			const { run } = await setup();
			const deps = { agentVersion: versions({ claude, codex }) };
			expect((await run([], deps)).out).not.toContain("older than");
			expect(
				JSON.parse((await run(["--json"], deps)).out).outdated_agents,
			).toEqual([]);
		});

		it("compares the three numbers as numbers and reads the first version in the output", async () => {
			const { run } = await setup();
			const result = await run(["--json"], {
				agentVersion: versions({
					claude: "2.1.99 (Claude Code) 9.9.9",
					codex: "codex-cli 0.99.10",
				}),
			});
			expect(JSON.parse(result.out).outdated_agents).toEqual([
				{ agent: "claude_code", version: "2.1.99", minimum: "2.1.214" },
				{ agent: "codex", version: "0.99.10", minimum: "0.170.0" },
			]);
		});

		it("leaves the agent out when reading its version throws", async () => {
			const { run } = await setup();
			const result = await run(["--json"], {
				agentVersion: async (agent) => {
					if (agent === "claude") throw new Error("spawn failed");
					return "codex-cli 0.169.0";
				},
			});
			expect(result.code).toBe(0);
			expect(JSON.parse(result.out).outdated_agents).toEqual([
				{ agent: "codex", version: "0.169.0", minimum: "0.170.0" },
			]);
		});

		it("does not send the versions it read", async () => {
			const { hf, run } = await setup();
			await run([], {
				agentVersion: versions({ claude: "2.1.100 (Claude Code)" }),
			});
			expect(JSON.stringify(hf.requests)).not.toContain("2.1.100");
		});
	});

	it("only reads: it sends no POST", async () => {
		const { hf, run } = await setup();
		await run();
		expect(
			hf.requests.filter((r) => !r.path.startsWith("GET ")).map((r) => r.path),
		).toEqual([]);
	});

	it("prints the import's login-expired message when the API token cannot be refreshed", async () => {
		const { run } = await setup({
			unauthorizedTokens: ["hf_at_ws1_current"],
			refresh: { status: 400, body: { error: "invalid_grant" } },
		});
		const result = await run();
		expect(result).toMatchObject({ code: 1, err: EXPIRED });
		// loginが切れても送信は止まらないため、何を送るかは示す。
		expect(result.out).toMatch(/^Sent from here [^\n]+\n$/);
	});

	it.each([
		["the onboarding request fails", { onboarding: { status: 500 } }],
		[
			"the onboarding response has another shape",
			{ onboarding: { status: 200, body: { workspace_name: "Acme" } } },
		],
		["the repository list fails", { repositories: () => ({ status: 500 }) }],
	])("prints the status failure and exits 1 when %s", async (_, options) => {
		const { run } = await setup(options);
		const result = await run(["--json"]);
		expect(result).toMatchObject({ code: 1, out: "", err: STATUS_FAILED });
	});

	// onboarding.md「harnessforce status」: 未ログインと通信の失敗を別の文言にする。
	it("says this machine is not logged in, not that communication failed", async () => {
		const result = await runCli(["status", "--json"], {
			homeDir: initializedHome({}).home,
			managedDir: managedDir(null),
			keychain: initializedKeychain("http://127.0.0.1:1").keychain,
		});
		expect(result).toMatchObject({ code: 1, out: "", err: NOT_LOGGED_IN });
	});

	it("rejects unknown options with the usage", async () => {
		const result = await runCli(["status", "--all"]);
		expect(result).toEqual({
			code: 2,
			out: "",
			err: [
				'harnessforce status: unknown option "--all"',
				"Usage: harnessforce status [--json]",
				'Run "harnessforce status --help" for details.',
				"",
			].join("\n"),
		});
	});
});

// onboarding.md「harnessforce status」の「hookが使うCLI」。
describe("harnessforce status: the CLI the hooks use", () => {
	const settingsOf = (home: string) =>
		JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
	const writeHelper = (home: string, otelHeadersHelper: string) =>
		writeFileSync(
			join(home, ".claude", "settings.json"),
			JSON.stringify({ ...settingsOf(home), otelHeadersHelper }),
		);
	const fixedContext = (home: string) => ({
		platform: "linux" as const,
		env: {},
		homeDir: home,
	});
	// 前のNode.jsの版の導入先に残ったCLIを、固定の場所が指している端末。
	async function pointAtCli(home: string): Promise<void> {
		const entry = join(home, "node-22.21.1", "bin.js");
		mkdirSync(join(home, "node-22.21.1"));
		writeFileSync(entry, "");
		await pointFixedCliAt(entry, fixedContext(home));
	}

	it("says when the hooks cannot find the CLI", async () => {
		const { run } = await setup();
		const noCli = { hookCli: async () => undefined };
		expect((await run([], noCli)).out).toContain(
			"Harnessforce hooks cannot find the CLI\n",
		);
		expect(JSON.parse((await run(["--json"], noCli)).out).hook_cli).toBeNull();
	});

	it.skipIf(process.platform === "win32")(
		"rewrites the name form of otelHeadersHelper to the launcher once it points at a CLI",
		async () => {
			const { run, home } = await setup();
			writeHelper(home, "harnessforce otel-headers");
			await pointAtCli(home);
			const launcher = launcherPath(fixedContext(home));

			const result = await run();

			expect(settingsOf(home).otelHeadersHelper).toBe(
				`${launcher} otel-headers`,
			);
			expect(result.out).toContain(
				`Claude Code now runs Harnessforce from ${launcher}, so it keeps working when you change your Node.js version. Restart Claude Code to apply\n`,
			);
		},
	);

	it.skipIf(process.platform === "win32")(
		"writes the rewrite line to stderr for --json and reports the helper",
		async () => {
			const { run, home } = await setup();
			writeHelper(home, "harnessforce otel-headers");
			await pointAtCli(home);

			const result = await run(["--json"]);

			expect(result.err).toContain("Claude Code now runs Harnessforce from");
			expect(JSON.parse(result.out).otel_headers_helper).toBe("fixed");
		},
	);

	it("leaves the name form when the fixed location does not point at a CLI", async () => {
		const { run, home } = await setup();
		writeHelper(home, "harnessforce otel-headers");

		const result = await run(["--json"]);

		expect(settingsOf(home).otelHeadersHelper).toBe(
			"harnessforce otel-headers",
		);
		// PATH（envが空）にharnessforceが無く、Claude Codeはhelperを起動できない。
		expect(JSON.parse(result.out).otel_headers_helper).toBe("unresolved");
		expect((await run()).out).toContain(
			"Claude Code cannot run the otelHeadersHelper `harnessforce otel-headers` (command not found). Run `harnessforce login` again\n",
		);
	});

	it("does not touch an otelHeadersHelper that login did not write", async () => {
		const { run, home } = await setup();
		writeHelper(home, "/usr/bin/my-helper");
		await pointAtCli(home);

		const result = await run(["--json"]);

		expect(settingsOf(home).otelHeadersHelper).toBe("/usr/bin/my-helper");
		expect(JSON.parse(result.out).otel_headers_helper).toBeNull();
	});
});

// client-collection-control.md「端末で何が出るかの表示」: 送らない理由、送信の種類ごとの扱い、値の出どころ。
describe("harnessforce status and what this machine sends", () => {
	const configOf = (home: string) => join(home, ".harnessforce", "config.json");
	const linesOf = (out: string) => out.split("\n");
	const NOTHING_SENT =
		"session registration and work locations not sent, config snapshot not sent, usage summary not sent, logs, metrics, and traces not sent, content not sent";

	it("says why nothing is sent and the next command when the repository is excluded", async () => {
		const { run, home } = await setup();
		mergeDeviceConfig(home, {
			exclude_repositories: { ws1: ["github.com/acme/web"] },
			// loginか移行が、Codexの`[otel]`を転送口へ向けた端末。
			forward_port: 14318,
		});
		const result = await run();
		expect(result.code).toBe(0);
		const lines = linesOf(result.out);
		expect(lines).toContain(
			"Collection here: not sending: this repository is excluded on this machine. Run `harnessforce config remove exclude-repository acme/web`",
		);
		expect(lines).toContain(`Claude Code: ${NOTHING_SENT}`);
		// Codexのテレメトリは転送口がsessionごとに止める（client-collection-control.md「Codex」）。送らないsessionのOTLPを送ると示さない。
		expect(lines).toContain(`Codex: ${NOTHING_SENT}`);
		const json = JSON.parse((await run(["--json"])).out);
		expect(json.collection.decision).toMatchObject({
			result: "excluded",
			next_command: "harnessforce config remove exclude-repository acme/web",
		});
		expect(json.collection.sends.codex).toMatchObject({
			hooks: false,
			telemetry: false,
			content: false,
		});
	});

	// Codexの`[otel]`が転送口を向いていない端末（移行が済んでいない）は、userの`config.toml`がHarnessforceへ直接送る。
	// 止めていないものを止めたと示さない。
	it("says that Codex telemetry is sent from an excluded repository while Codex does not send through the forwarder", async () => {
		const { run, home } = await setup();
		mergeDeviceConfig(home, {
			exclude_repositories: { ws1: ["github.com/acme/web"] },
		});
		const lines = linesOf((await run()).out);
		expect(lines).toContain(
			"Codex: session registration and work locations not sent, config snapshot not sent, usage summary not sent, logs, metrics, and traces sent, content sent",
		);
		const json = JSON.parse((await run(["--json"])).out);
		expect(json.collection.sends.codex).toMatchObject({
			hooks: false,
			telemetry: true,
			content: true,
		});
	});

	// client-collection-control.md「session contextの量」: `none`の端末では、Issueへの自動の紐付けが減ることを示す。
	it("says that Sessions are no longer linked automatically with session context none", async () => {
		const { run, home } = await setup();
		writeFileSync(
			configOf(home),
			JSON.stringify({
				...JSON.parse(readFileSync(configOf(home), "utf8")),
				session_context: "none",
			}),
		);
		const result = await run();
		expect(linesOf(result.out)).toEqual(
			expect.arrayContaining([
				"session-context: none (this machine's choice)",
				"With session context none, Harnessforce stops linking Sessions to Issues automatically. Sessions are linked only when you start the agent with `harnessforce run --issue`, or through pull requests.",
			]),
		);
		expect(
			JSON.parse((await run(["--json"])).out).collection.choices
				.session_context,
		).toEqual({ value: "none", source: "device" });
	});

	describe("the MCP server", () => {
		const MCP = "harnessforce-mcp@harnessforce-agent";
		const URL_A = "https://a.example.test";
		// `runCli`の既定の接続先。buildはpluginのMCP serverのURLを同じ値から作る。
		const PLUGIN_URL = "https://default.example.test";
		const listing =
			(isInstalled: boolean): AgentRun =>
			async (_, args) =>
				args[1] === "list"
					? {
							ok: true,
							stdout: JSON.stringify(
								isInstalled ? [{ id: MCP, version: "0.12.0" }] : [],
							),
						}
					: undefined;

		async function machine(options: {
			mcp: boolean;
			entry?: boolean;
			codexUrl?: string;
			agentRun?: AgentRun;
			// loginした接続先をbuildの既定の接続先にし、pluginが指す端末にする。省けば、pluginの接続先（PLUGIN_URL）と違う。
			isPluginUrl?: boolean;
		}) {
			const { run, home } = await setup();
			const edit = (path: string, change: object) =>
				writeFileSync(
					path,
					JSON.stringify({
						...JSON.parse(readFileSync(path, "utf8")),
						...change,
					}),
				);
			edit(configOf(home), { mcp: options.mcp });
			const settingsFile = join(home, ".claude", "settings.json");
			const { env } = JSON.parse(readFileSync(settingsFile, "utf8"));
			edit(settingsFile, {
				env,
				...(options.entry === undefined
					? {}
					: { enabledPlugins: { [MCP]: options.entry } }),
			});
			if (options.codexUrl !== undefined) {
				mkdirSync(join(home, ".codex"), { recursive: true });
				writeFileSync(
					join(home, ".codex", "config.toml"),
					`[mcp_servers.harnessforce]\nurl = "${options.codexUrl}"\n`,
				);
			}
			const deps = {
				agentRun: options.agentRun ?? (async () => undefined),
				...(options.isPluginUrl ? { defaultUrl: env.HARNESSFORCE_URL } : {}),
			};
			const text = linesOf((await run([], deps)).out);
			const start = text.findIndex((line) => line.startsWith("mcp: "));
			return {
				url: env.HARNESSFORCE_URL as string,
				lines: text.slice(
					start,
					text.findIndex((line) => line.startsWith("Linked repositories")),
				),
				json: JSON.parse((await run(["--json"], deps)).out).collection.choices
					.mcp,
			};
		}

		// pluginの`.mcp.json`はbuildの既定の接続先を書いたものであり、loginした接続先（`env.HARNESSFORCE_URL`）では変わらない。
		it("shows the server each agent uses, and how to check what the CLI cannot see", async () => {
			const { lines, json } = await machine({
				mcp: true,
				entry: true,
				// 利用者が書いたURLのuserinfoとqueryは示さない。
				codexUrl: "https://user:pw@a.example.test/mcp?token=secret",
				agentRun: listing(true),
			});
			expect(lines).toEqual([
				"mcp: on (this machine's choice)",
				`  Claude Code: the harnessforce-mcp plugin is enabled, server ${PLUGIN_URL}/mcp`,
				`  Codex: the harnessforce MCP server is configured, server ${URL_A}/mcp`,
				"  Each agent connects to the MCP server when it starts, in any repository, and does not send the repository's name",
				"  This command cannot see whether an agent is logged in to the MCP server, or which Project it reads:",
				"    - Claude Code login: run /mcp, or `claude mcp list` in a terminal",
				"    - Codex login: run `codex mcp list` in a terminal",
				"    - Project: ask the agent to call the list_projects tool of harnessforce",
				"    - To read another Project in Claude Code: run `claude mcp login plugin:harnessforce-mcp:harnessforce` again, choose it in the browser, and restart Claude Code",
				"    - To read another Project in Codex: run `codex mcp login harnessforce` again, choose it in the browser, and restart Codex",
			]);
			expect(json).toEqual({
				value: true,
				source: "device",
				claude_code_plugin: "enabled",
				claude_code_plugin_installed: true,
				claude_code_server_url: `${PLUGIN_URL}/mcp`,
				codex_server_url: `${URL_A}/mcp`,
			});
		});

		// 選択と実際の状態が食い違う端末では、揃えるcommandを示す。
		it.each([
			[
				"disabled in /plugin",
				{ entry: false },
				"the harnessforce-mcp plugin is disabled. Run `harnessforce config set mcp on` to turn it on again, or `harnessforce config set mcp off` so the choice matches",
			],
			[
				"not turned on",
				{},
				"the harnessforce-mcp plugin is not turned on. Run `harnessforce config set mcp on`",
			],
			[
				"not installed",
				{ entry: true, agentRun: listing(false) },
				"the harnessforce-mcp plugin is turned on but not installed. Run `harnessforce config set mcp on` to install it",
			],
		])("says when the plugin is %s", async (_, options, message) => {
			const { lines } = await machine({
				mcp: true,
				isPluginUrl: true,
				...options,
			});
			expect(lines).toContain(`  Claude Code: ${message}`);
			expect(lines).toContain(
				"  Codex: the harnessforce MCP server is not configured. Run `harnessforce config set mcp on`",
			);
		});

		// stagingのように、loginした接続先をpluginが指さない端末では、loginと`config set mcp on`がuser scopeのserverを足す。
		it("shows the user scope server on a machine logged in to a connection the plugin does not point to", async () => {
			const { lines, json, url } = await machine({ mcp: true });
			expect(lines.slice(0, 2)).toEqual([
				"mcp: on (this machine's choice)",
				`  Claude Code: uses the MCP server harnessforce in the user scope, server ${url}/mcp, in place of the harnessforce-mcp plugin, which connects only to the default endpoint. This command does not check it: run \`claude mcp get harnessforce\`, or \`harnessforce config set mcp on\` to add it again`,
			]);
			expect(lines).toContain(
				"    - To read another Project in Claude Code: run `claude mcp login harnessforce` again, choose it in the browser, and restart Claude Code",
			);
			expect(json).toMatchObject({
				claude_code_plugin: "absent",
				claude_code_server_url: `${url}/mcp`,
			});
		});

		it("does not claim that the plugin is installed when it could not check", async () => {
			const { lines, json } = await machine({ mcp: true, entry: true });
			expect(lines).toContain(
				`  Claude Code: the harnessforce-mcp plugin is enabled, server ${PLUGIN_URL}/mcp (could not check that it is installed)`,
			);
			expect(json.claude_code_plugin_installed).toBeNull();
		});

		it("shows what is left in the agents while mcp is off", async () => {
			const { lines } = await machine({
				mcp: false,
				entry: true,
				codexUrl: `${URL_A}/mcp`,
			});
			expect(lines).toEqual([
				"mcp: off (this machine's choice)",
				"  Claude Code: the harnessforce-mcp plugin is still enabled while mcp is off. Run `harnessforce config set mcp off` to turn it off, or `harnessforce config set mcp on` to keep it",
				"  Codex: the harnessforce MCP server is still configured while mcp is off. Run `harnessforce config set mcp off` to remove it, or `harnessforce config set mcp on` to keep it",
			]);
		});
	});

	// Workspace用のkeyの端末は判定の対象外で、どちらのhookも全文を注入する。実際に注入する量を示す。
	it("shows full from managed settings on a machine with the Workspace key", async () => {
		const { run, home } = await setup();
		writeFileSync(
			configOf(home),
			JSON.stringify({
				...JSON.parse(readFileSync(configOf(home), "utf8")),
				session_context: "none",
			}),
		);
		const managed = {
			managedDir: managedDir({
				env: {
					HARNESSFORCE_INGEST_KEY: "hf_ik_ws1_workspace",
					HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
				},
			}),
		};
		const json = JSON.parse((await run(["--json"], managed)).out);
		expect(json.collection.choices.session_context).toEqual({
			value: "full",
			source: "managed_settings",
		});
	});

	it("shows what the restrictions stop and tells not to go back to an older CLI", async () => {
		const { run, home } = await setup();
		writeFileSync(
			configOf(home),
			JSON.stringify({
				...JSON.parse(readFileSync(configOf(home), "utf8")),
				omit_config_and_usage: true,
			}),
		);
		const lines = linesOf((await run()).out);
		expect(lines).toEqual(
			expect.arrayContaining([
				"Claude Code: session registration and work locations sent, config snapshot not sent, usage summary not sent, logs, metrics, and traces sent, content sent",
				"omit-config-and-usage: on (this machine's choice)",
			]),
		);
		expect(lines.filter((line) => /older|downgrade/i.test(line))).toHaveLength(
			1,
		);
	});

	it("marks the values of a machine from before this spec as the earlier default", async () => {
		const { run, home } = await setup();
		writeFileSync(
			configOf(home),
			JSON.stringify({
				format_version: 1,
				send_content: true,
				agents: ["claude_code", "codex"],
				include_projects: { ws1: "all" },
				require_link: false,
				omit_config_and_usage: false,
				legacy_defaults: [
					"send_content",
					"agents",
					"include_projects",
					"require_link",
					"omit_config_and_usage",
				],
			}),
		);
		const out = (await run()).out;
		expect(out).toContain("Collection here: sending (Workspace ws1)\n");
		expect(out).toContain(
			"No preset is chosen on this machine, so it sends as it did before presets. Choose one with `harnessforce config preset metadata|team`\n",
		);
		expect(out).not.toContain("sends nothing");
		const sources = linesOf(out).filter((line) =>
			/^(Agents|send-content|require-link|omit-config-and-usage|Projects this machine)/.test(
				line,
			),
		);
		expect(sources).toHaveLength(5);
		const [label] = new Set(
			sources.map((line) => /\(([^)]*)\)$/.exec(line)?.[1]),
		);
		expect(
			new Set(sources.map((line) => /\(([^)]*)\)$/.exec(line)?.[1])).size,
		).toBe(1);
		expect(label).not.toBe("this machine's choice");
	});

	it("sends nothing from an agent this machine did not select", async () => {
		const { run, home } = await setup();
		writeFileSync(
			configOf(home),
			JSON.stringify({
				...JSON.parse(readFileSync(configOf(home), "utf8")),
				agents: ["claude_code"],
			}),
		);
		const lines = linesOf((await run()).out);
		expect(lines).toContain(`Codex: ${NOTHING_SENT}`);
		expect(lines).toContain("Agents: Claude Code (this machine's choice)");
	});
});

// issue #367: Codexは信頼していないhookを何も示さず飛ばすため、足りないhookをstatusが名指しする。
describe("harnessforce status and the trust of the Codex hooks", () => {
	const HANDLERS = [
		["SessionStart", "session-start"],
		["UserPromptSubmit", "user-prompt-submit"],
		["UserPromptSubmit", "session-wait"],
		["SubagentStart", "subagent-start"],
		["Stop", "stop"],
	] as const;

	async function setupWithHooks() {
		const context = await setup();
		mkdirSync(join(context.home, ".codex"), { recursive: true });
		writeFileSync(
			join(context.home, ".codex", "config.toml"),
			HANDLERS.map(
				([event, subcommand]) =>
					`[[hooks.${event}]]\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = "harnessforce hook ${subcommand}"\n`,
			).join(""),
		);
		return context;
	}

	// app-serverの`hooks/list`の形。eventNameは先頭が小文字である。
	const listed = (trust: Record<string, string> = {}) => ({
		codexHooks: async () =>
			HANDLERS.map(([event, subcommand]) => ({
				eventName: `${event[0]?.toLowerCase()}${event.slice(1)}`,
				command: `harnessforce hook ${subcommand}`,
				trustStatus: trust[subcommand] ?? "trusted",
			})),
	});

	const trustLines = (out: string) =>
		out.split("\n").filter((line) => line.includes("`/hooks`"));

	it("names each hook Codex does not run, once for each event", async () => {
		const { run } = await setupWithHooks();
		const deps = listed({
			"user-prompt-submit": "untrusted",
			"session-wait": "untrusted",
			"subagent-start": "modified",
		});

		expect(trustLines((await run([], deps)).out)).toEqual([
			"Codex does not run these Harnessforce hooks: UserPromptSubmit (not trusted), SubagentStart (changed since you trusted it). Run `/hooks` in Codex and trust them",
		]);
		expect(JSON.parse((await run(["--json"], deps)).out).codex_hooks).toEqual({
			is_checked: true,
			is_unrecorded: false,
			blocked: [
				{ event: "UserPromptSubmit", trust: "untrusted" },
				{ event: "SubagentStart", trust: "modified" },
			],
		});
	});

	it("says sessions are not recorded when neither hook that registers one runs", async () => {
		const { run } = await setupWithHooks();
		const deps = listed({
			"session-start": "modified",
			"user-prompt-submit": "untrusted",
		});

		expect(trustLines((await run([], deps)).out)).toEqual([
			"Codex does not run these Harnessforce hooks: SessionStart (changed since you trusted it), UserPromptSubmit (not trusted). Run `/hooks` in Codex and trust them. Until you do, Codex sessions are not recorded",
		]);
	});

	// UserPromptSubmitには、登録するhandlerと待ちを送るhandlerがある。
	it("does not say sessions are not recorded while the handler that registers one runs", async () => {
		const { run } = await setupWithHooks();
		const deps = listed({
			"session-start": "untrusted",
			"session-wait": "untrusted",
		});

		expect(trustLines((await run([], deps)).out)).toEqual([
			"Codex does not run these Harnessforce hooks: SessionStart (not trusted), UserPromptSubmit (not trusted). Run `/hooks` in Codex and trust them",
		]);
	});

	it("does not name a hook that is not from Harnessforce", async () => {
		const { run } = await setupWithHooks();
		const codexHooks = async () => [
			{
				eventName: "preCompact",
				command: "my-own-hook.sh",
				trustStatus: "untrusted",
			},
		];

		expect(trustLines((await run([], { codexHooks })).out)).toEqual([]);
	});

	it("adds no line when Codex trusts every hook", async () => {
		const { run } = await setupWithHooks();

		expect(trustLines((await run([], listed())).out)).toEqual([]);
		expect(
			JSON.parse((await run(["--json"], listed())).out).codex_hooks,
		).toEqual({ is_checked: true, is_unrecorded: false, blocked: [] });
	});

	it("says it could not check when Codex does not answer", async () => {
		const { run } = await setupWithHooks();

		expect(trustLines((await run()).out)).toEqual([
			"Could not ask Codex whether it trusts the Harnessforce hooks. Check them with `/hooks` in Codex",
		]);
		expect(JSON.parse((await run(["--json"])).out).codex_hooks).toEqual({
			is_checked: false,
			is_unrecorded: false,
			blocked: [],
		});
	});

	it("does not start Codex on a machine without the Harnessforce hooks", async () => {
		const { run } = await setup();
		let asked = 0;
		const deps = {
			codexHooks: async () => {
				asked += 1;
				return [];
			},
		};

		expect(
			JSON.parse((await run(["--json"], deps)).out).codex_hooks,
		).toBeNull();
		expect(asked).toBe(0);
	});

	it("names the hooks on a machine that is not logged in", async () => {
		const { run } = await setupWithHooks();

		const result = await run([], {
			...listed({ "session-start": "untrusted" }),
			keychain: initializedKeychain("http://127.0.0.1:1").keychain,
		});

		expect(trustLines(result.out)).toEqual([
			"Codex does not run these Harnessforce hooks: SessionStart (not trusted). Run `/hooks` in Codex and trust them",
		]);
	});
});
