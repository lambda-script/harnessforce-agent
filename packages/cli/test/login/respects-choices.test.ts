import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { describe, expect, it, vi } from "vitest";
import { mergeDeviceConfig } from "../support/allow.js";
import { fakeKeychain } from "../support/cli.js";
import {
	fakeBrowser,
	makeHome,
	runLogin,
	startCredentialsServer,
} from "./harness.js";

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

// client-collection-control.md「loginが聞くこと、書くもの」。

const codexPath = (home: string) => join(home, ".codex", "config.toml");
const devicePath = (home: string) => join(home, ".harnessforce", "config.json");
const readDevice = (home: string) =>
	JSON.parse(readFileSync(devicePath(home), "utf8")) as Record<string, unknown>;

// 両方のagentを選び、本文を送らずMCP serverを使わない端末（metadataだけの構成）。
function metadataHome(settings?: object) {
	const home = makeHome(
		settings === undefined ? undefined : JSON.stringify(settings),
	);
	mergeDeviceConfig(home.home, {
		preset: "metadata",
		agents: ["claude_code", "codex"],
		send_content: false,
		mcp: false,
	});
	return home;
}

async function loginIn(
	home: { home: string },
	argv: string[] = [],
	options: {
		keepsDiff?: boolean;
		server?: Awaited<ReturnType<typeof startCredentialsServer>>;
	} = {},
) {
	const server = options.server ?? (await startCredentialsServer());
	const result = await runLogin(argv, {
		homeDir: home.home,
		defaultUrl: server.base,
		keychain: fakeKeychain().keychain,
		openBrowser: fakeBrowser().open,
		selectsAgents: false,
		keepsDiff: options.keepsDiff,
	});
	return { result, server };
}

// 2回のloginで送信先のportが変わらないよう、同じ接続先を使う。
async function loginTwice(home: { home: string }) {
	const server = await startCredentialsServer();
	const once = () =>
		runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			keepsDiff: true,
		});
	return { first: await once(), second: await once(), server, once };
}

const snapshot = (home: { home: string; read: () => string | undefined }) => ({
	settings: home.read(),
	codex: readFileSync(codexPath(home.home), "utf8"),
	device: readFileSync(devicePath(home.home), "utf8"),
});

describe("harnessforce login is idempotent", () => {
	it("changes no file the second time and says so", async () => {
		const home = metadataHome();
		const { first, second, once } = await loginTwice(home);
		expect(first.code).toBe(0);
		expect(first.err).toContain("~/.claude/settings.json\n");
		const before = snapshot(home);
		expect(second.code).toBe(0);
		expect(second.err).toContain("No settings change\n");
		expect(snapshot(home)).toEqual(before);
		// 3回目も同じ。
		await once();
		expect(snapshot(home)).toEqual(before);
	});

	it("keeps what the user changed after login: the plugin turned off, autoUpdate, and another destination", async () => {
		const home = metadataHome();
		const { once } = await loginTwice(home);
		const settings = JSON.parse(home.read() ?? "{}");
		settings.enabledPlugins["harnessforce@harnessforce-agent"] = false;
		settings.extraKnownMarketplaces["harnessforce-agent"].autoUpdate = false;
		settings.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
		writeFileSync(home.path, JSON.stringify(settings, null, 2));
		const codex = parse(readFileSync(codexPath(home.home), "utf8")) as {
			otel: Record<string, unknown>;
		};
		writeFileSync(
			codexPath(home.home),
			`${readFileSync(codexPath(home.home), "utf8").replace(
				/headers_helper = ".*"/,
				'headers_helper = "my-helper"',
			)}`,
		);
		expect(codex.otel.headers_helper).toBeDefined();
		const before = snapshot(home);

		const result = await once();
		expect(result.code).toBe(0);
		expect(snapshot(home)).toEqual(before);
		// 送信に要る値を利用者が変えたので、何を書けば送れるかを示す。
		expect(result.out).toContain(
			"~/.claude/settings.json: env.OTEL_EXPORTER_OTLP_ENDPOINT is set to a value that is not Harnessforce's, so it was left as is. To send to Harnessforce, set it to",
		);
		expect(result.out).toContain(
			"~/.codex/config.toml: otel.headers_helper is set to a value that is not Harnessforce's, so it was left as is. To send to Harnessforce, set it to",
		);
	});

	it("leaves other plugins, hooks, permissions, sandbox, and MCP servers alone", async () => {
		const settings = {
			enabledPlugins: { "other@market": true },
			hooks: {
				Stop: [{ hooks: [{ type: "command", command: "my-stop-hook" }] }],
			},
			permissions: { allow: ["Bash(ls)"], deny: ["Read(.env)"] },
			sandbox: { enabled: true },
			statusLine: { type: "command", command: "my-status" },
		};
		const home = metadataHome(settings);
		mkdirSync(join(home.home, ".codex"));
		writeFileSync(
			codexPath(home.home),
			[
				'sandbox_mode = "workspace-write"',
				"[mcp_servers.other]",
				'url = "https://mcp.example.test"',
				"[otel]",
				'environment = "prod"',
				"",
			].join("\n"),
		);
		const { result } = await loginIn(home);
		expect(result.code).toBe(0);
		// statusLineは包むため`command`だけが変わる。元のcommandは記録に残り、表示は変わらない。
		expect(JSON.parse(home.read() ?? "{}")).toMatchObject({
			...settings,
			statusLine: { type: "command", command: "harnessforce status-line" },
		});
		expect(
			readFileSync(
				join(home.home, ".harnessforce", "status-line.json"),
				"utf8",
			),
		).toContain('"command":"my-status"');
		const codex = parse(readFileSync(codexPath(home.home), "utf8")) as Record<
			string,
			Record<string, unknown>
		>;
		expect(codex.sandbox_mode).toBe("workspace-write");
		expect(codex.mcp_servers).toEqual({
			other: { url: "https://mcp.example.test" },
		});
		expect(codex.otel?.environment).toBe("prod");
	});
});

describe("harnessforce login and the MCP server for Codex", () => {
	const mcpOf = (home: string) =>
		(parse(readFileSync(codexPath(home), "utf8")) as Record<string, unknown>)
			.mcp_servers;

	it("writes [mcp_servers.harnessforce] only when the MCP server is on, and removes it when turned off", async () => {
		const home = metadataHome();
		await loginIn(home);
		expect(mcpOf(home.home)).toBeUndefined();
		await loginIn(home, ["--mcp", "on"]);
		expect(mcpOf(home.home)).toEqual({
			harnessforce: { url: expect.stringMatching(/\/mcp$/) },
		});
		expect(readDevice(home.home).mcp).toBe(true);
		await loginIn(home, ["--mcp", "off"]);
		expect(mcpOf(home.home)).toBeUndefined();
	});
});

describe("harnessforce login on a machine without the content setting", () => {
	it("writes 0 for the four Claude Code variables and false for Codex, without the raw API bodies", async () => {
		const home = metadataHome();
		await loginIn(home);
		const { env } = JSON.parse(home.read() ?? "{}");
		expect(env).toMatchObject({
			OTEL_LOG_USER_PROMPTS: "0",
			OTEL_LOG_ASSISTANT_RESPONSES: "0",
			OTEL_LOG_TOOL_DETAILS: "0",
			OTEL_LOG_TOOL_CONTENT: "0",
		});
		expect(env).not.toHaveProperty("OTEL_LOG_RAW_API_BODIES");
		const codex = parse(readFileSync(codexPath(home.home), "utf8")) as {
			otel: Record<string, unknown>;
		};
		expect(codex.otel).toMatchObject({
			log_user_prompt: false,
			log_agent_responses: false,
		});
	});
});

describe("harnessforce login and the choices of this machine", () => {
	const PRESET_MISSING =
		"Choose what this machine sends before logging in: answer the question of `harnessforce login` in a terminal, or pass `--preset metadata|team` (with `--projects <key,...>` when the Workspace has more than one Project). Nothing was sent to Harnessforce\n";
	// 2026-09-28T01:00:00Zに切れるaccess tokenを、保存した後のloginでも使える時刻。
	const now = () => new Date("2026-09-28T00:00:00Z");
	const listed = (...projects: [key: string, repositories: string[]][]) => ({
		repositories: [
			{
				status: 200,
				body: {
					items: projects.flatMap(([key, repositories]) =>
						repositories.map((repository) => ({
							repository,
							project_id: `id-${key}`,
							project_key: key,
						})),
					),
					next_cursor: null,
				},
			},
		],
	});

	it("stops before logging in on a machine that cannot ask, and names the flags", async () => {
		const home = makeHome();
		mkdirSync(join(home.home, ".codex"));
		const { result, server } = await loginIn(home);
		expect(result).toEqual({ code: 1, out: "", err: PRESET_MISSING });
		expect(server.credentialRequests).toEqual([]);
		expect(readDevice(home.home)).toEqual({ format_version: 1 });
		expect(home.read()).toBeUndefined();
		expect(existsSync(codexPath(home.home))).toBe(false);
	});

	// client-collection-control.md「非対話の導入と、組織が配る構成」: 配られた構成と違う`--preset`では、認証の前に止まる。
	it("stops before logging in with a preset other than the one in managed.json", async () => {
		const home = makeHome();
		mkdirSync(join(home.home, ".codex"));
		const managedFile = join(home.home, "managed.json");
		writeFileSync(managedFile, JSON.stringify({ preset: "metadata" }));
		const server = await startCredentialsServer();
		const result = await runLogin(["--preset", "team"], {
			homeDir: home.home,
			defaultUrl: server.base,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			managedFile,
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain("allows only the preset");
		expect(server.credentialRequests).toEqual([]);
		expect(existsSync(codexPath(home.home))).toBe(false);
	});

	// client-collection-control.md「構成」: 構成の中身を項目ごとに展開し、名前と版を記録する。Projectが1つなら同意まで済ませる。
	it("expands the preset, consents to the only Project, and writes settings only for the agents found", async () => {
		const home = makeHome("{}");
		const server = await startCredentialsServer(
			listed(["WEB", ["github.com/acme/web", "github.com/acme/api"]]),
		);
		const { result } = await loginIn(home, ["--preset", "metadata"], {
			server,
		});
		expect(result.code).toBe(0);
		expect(readDevice(home.home)).toMatchObject({
			agents: ["claude_code"],
			preset: "metadata",
			preset_version: 2,
			send_content: false,
			send_recordings: false,
			mcp: false,
			session_context: "minimal",
			require_link: true,
			omit_config_and_usage: false,
			plugin_auto_update: false,
			include_projects: { ws1: ["id-WEB"] },
		});
		expect(home.read()).toContain("HARNESSFORCE_WORKSPACE_ID");
		// client-collection-control.md「端末の選択」: entryの無い端末では、loginが`plugin_auto_update`の値で自動更新を書く。
		expect(
			JSON.parse(home.read() ?? "{}").extraKnownMarketplaces[
				"harnessforce-agent"
			],
		).toMatchObject({ autoUpdate: false, source: { ref: expect.any(String) } });
		// Codexを使わない端末に`config.toml`を作らない。
		expect(existsSync(codexPath(home.home))).toBe(false);
	});

	it("keeps a restriction chosen before the first preset, and changes one value with a flag", async () => {
		const home = makeHome("{}");
		mergeDeviceConfig(home.home, { require_link: true });
		const { result } = await loginIn(home, [
			"--preset",
			"team",
			"--mcp",
			"off",
		]);
		expect(result.code).toBe(0);
		expect(readDevice(home.home)).toMatchObject({
			preset: "team",
			send_content: true,
			mcp: false,
			session_context: "full",
			require_link: true,
		});
	});

	it("records no agent on a machine where it finds none, so a later login can choose the agent installed after", async () => {
		const home = makeHome();
		const flags = ["--preset", "metadata"];
		const first = await loginIn(home, flags);
		expect(first.result.code).toBe(0);
		expect(readDevice(home.home)).not.toHaveProperty("agents");
		expect(home.read()).toBeUndefined();

		mkdirSync(join(home.home, ".claude"));
		const second = await loginIn(home, flags);
		expect(second.result.code).toBe(0);
		expect(readDevice(home.home)).toMatchObject({ agents: ["claude_code"] });
		expect(home.read()).toContain("HARNESSFORCE_WORKSPACE_ID");
	});

	// 選択も差分に含め、他のfileと一緒に書く。loginが途中で止まれば、選択も書かない。
	it("shows the choices in the diff and does not record them when the login stops before writing", async () => {
		const home = makeHome("{}");
		const server = await startCredentialsServer({
			credentials: { status: 500 },
		});
		const stopped = await runLogin(["--preset", "metadata"], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
		});
		expect(stopped.code).not.toBe(0);
		expect(readDevice(home.home)).not.toHaveProperty("preset");
		expect(readDevice(home.home)).not.toHaveProperty("agents");

		const { result } = await loginIn(home, ["--preset", "metadata"], {
			keepsDiff: true,
		});
		expect(result.code).toBe(0);
		expect(result.err).toContain('  + preset = "metadata"\n');
		expect(result.err).toContain('  + agents = ["claude_code"]\n');
	});

	// keyを保存した後に他のprocess（hook）がfileを書き換えても、その値を古い内容で戻さず、今の内容から書き直す。
	it("plans again from the current files when another process writes one during the login", async () => {
		const home = metadataHome({ model: "opus" });
		const settingsPath = join(home.home, ".claude", "settings.json");
		const fake = fakeKeychain();
		const save = fake.keychain.set;
		let isChanged = false;
		fake.keychain.set = async (account, secret) => {
			if (!isChanged) {
				isChanged = true;
				const current = JSON.parse(readFileSync(settingsPath, "utf8"));
				writeFileSync(
					settingsPath,
					JSON.stringify({ ...current, theme: "dark" }),
				);
			}
			return save(account, secret);
		};
		const server = await startCredentialsServer();
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fake.keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
		});
		expect(isChanged).toBe(true);
		expect(result.err).not.toContain("so no settings file was written");
		expect(result.err).toContain(
			"A settings file changed while logging in, so harnessforce login will write the following instead:",
		);
		expect(result.code).toBe(0);
		const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
		expect(settings.theme).toBe("dark");
		expect(settings.env.HARNESSFORCE_WORKSPACE_ID).toBe("ws1");
	});

	// 渡したflagは、この仕様より前の既定と同じ値でも利用者の選択である。選び直す手順を示さなくなる。
	it("records a flag equal to the default from before this spec as the user's choice", async () => {
		const home = metadataHome();
		mergeDeviceConfig(home.home, {
			send_content: true,
			include_projects: { ws1: "all" },
			legacy_defaults: ["send_content", "include_projects"],
		});
		const { result } = await loginIn(home, ["--send-content", "on"], {
			keepsDiff: true,
		});
		expect(result.code).toBe(0);
		expect(readDevice(home.home).legacy_defaults).toEqual(["include_projects"]);
		expect(readDevice(home.home).send_content).toBe(true);
	});

	// catch-layers.md「Weekly limit」: 利用枠の消費率を送るかはloginで本人が選び、選ばなければ送る。
	it("records --usage-limits and keeps it when a later login leaves it out", async () => {
		const home = metadataHome();
		await loginIn(home);
		expect(readDevice(home.home)).not.toHaveProperty("send_usage_limits");

		const off = await loginIn(home, ["--usage-limits", "off"], {
			keepsDiff: true,
		});
		expect(off.result.err).toContain("  + send_usage_limits = false\n");
		await loginIn(home);
		expect(readDevice(home.home).send_usage_limits).toBe(false);

		await loginIn(home, ["--usage-limits", "on"]);
		expect(readDevice(home.home).send_usage_limits).toBe(true);
	});

	it("records --usage-limits given with the preset asked after logging in", async () => {
		const home = makeHome("{}");
		const server = await startCredentialsServer();
		const result = await runLogin(["--usage-limits", "off"], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async () => "1",
		});
		expect(result.code).toBe(0);
		expect(readDevice(home.home).send_usage_limits).toBe(false);
	});

	it.each([
		[["--usage-limits"]],
		[["--usage-limits", "no"]],
		[["--usage-limits", "off", "--usage-limits", "off"]],
		[["--connect-only", "--usage-limits", "off"]],
		[["--agent", "codex", "--usage-limits", "off"]],
	])("rejects the arguments %j without logging in", async (argv) => {
		const home = makeHome("{}");
		const { result, server } = await loginIn(home, argv);
		expect(result.code).toBe(2);
		expect(result.err).toContain("Usage: harnessforce login");
		expect(server.metadataRequests()).toEqual([]);
	});

	// 接続した後に止まっても、発行したkeyと接続の記録は残し、次のloginは認証をやり直さない。
	it("keeps the new key when --projects names an unknown key, and the next login does not log in again", async () => {
		const home = makeHome("{}");
		const { keychain } = fakeKeychain();
		const server = await startCredentialsServer(
			listed(
				["WEB", ["github.com/acme/web"]],
				["API", ["github.com/acme/api"]],
			),
		);
		const run = (argv: string[]) =>
			runLogin(argv, {
				homeDir: home.home,
				defaultUrl: server.base,
				keychain,
				openBrowser: fakeBrowser().open,
				selectsAgents: false,
				now,
			});
		const unknown = await run(["--preset", "metadata", "--projects", "OPS"]);
		expect(unknown.code).toBe(1);
		expect(unknown.out).toContain("No Project has the key OPS.");
		expect(readDevice(home.home)).not.toHaveProperty("preset");
		const second = await run(["--preset", "metadata", "--projects", "WEB"]);
		expect(second.code).toBe(0);
		expect(server.credentialRequests).toHaveLength(1);
	});

	// client-collection-control.md「非対話の導入と、組織が配る構成」: 対話できる端末では、setupと同じ画面で聞く。
	it("asks for the preset on the screen in a terminal, then for the Projects when there are two", async () => {
		const home = makeHome("{}");
		const questions: string[] = [];
		const answers = ["maybe", "2", "API, NOPE", "API"];
		const server = await startCredentialsServer(
			listed(
				["WEB", ["github.com/acme/web"]],
				["API", ["github.com/acme/api"]],
			),
		);
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async (question) => {
				questions.push(question);
				return answers.shift();
			},
		});
		expect(result.code).toBe(0);
		expect(questions[0]).toMatch(
			/^Choose what this machine sends to Harnessforce\./,
		);
		expect(questions[0]).toContain("  1) metadata");
		expect(questions[0]).toContain("  2) team");
		expect(questions[0]).toContain("  0) Not now: nothing is sent");
		// 答えになっていなければ、問いだけを聞き直す。
		expect(questions[1]).toBe("Choose 1, 2 or 0: ");
		expect(questions[2]).toContain("  API  github.com/acme/api: 1 repository");
		expect(questions).toHaveLength(4);
		expect(readDevice(home.home)).toMatchObject({
			preset: "team",
			include_projects: { ws1: ["id-API"] },
		});
	});

	it("writes no agent settings when the answer is not now, and keeps the key", async () => {
		const home = makeHome("{}");
		const { keychain, items } = fakeKeychain();
		const server = await startCredentialsServer();
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async () => "0",
		});
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			"No preset was chosen, so this machine sends nothing.",
		);
		expect(readDevice(home.home)).not.toHaveProperty("preset");
		expect(home.read()).toBe("{}");
		expect(items.has("ws1:ingest-key")).toBe(true);
	});

	// stdinを閉じた（Ctrl-D）端末では答えが返らない。発行したkeyは保存し、flagを示して終える。
	it("stops asking once a question goes unanswered, keeps the key, and names the flags", async () => {
		const home = makeHome("{}");
		const questions: string[] = [];
		const { keychain, items } = fakeKeychain();
		const server = await startCredentialsServer();
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async (question) => {
				questions.push(question);
				return undefined;
			},
		});
		expect(result.code).toBe(1);
		expect(questions).toHaveLength(1);
		expect(result.out).toBe(PRESET_MISSING);
		expect(home.read()).toBe("{}");
		expect(items.has("ws1:ingest-key")).toBe(true);
	});

	it("does not ask for a preset already chosen", async () => {
		const home = metadataHome();
		const { result } = await loginIn(home);
		expect(result.code).toBe(0);
	});

	// 同「非対話の導入と、組織が配る構成」: Projectが2つ以上なら`--projects`が要る。接続は済ませ、次のloginは認証をやり直さない。
	it("asks for --projects without writing agent settings, and the next login uses the same connection", async () => {
		const home = makeHome("{}");
		const browser = fakeBrowser();
		const { keychain } = fakeKeychain();
		const server = await startCredentialsServer(
			listed(
				["WEB", ["github.com/acme/web"]],
				["API", ["github.com/acme/api"]],
			),
		);
		const run = (argv: string[]) =>
			runLogin(argv, {
				homeDir: home.home,
				defaultUrl: server.base,
				keychain,
				openBrowser: browser.open,
				selectsAgents: false,
				now,
			});
		const first = await run(["--preset", "metadata"]);
		expect(first).toMatchObject({
			code: 1,
			out: "This Workspace has more than one Project. Run `harnessforce login --preset <name> --projects <key,...>` with the keys of the Projects to send (API, WEB). Nothing is sent until you choose\n",
		});
		expect(home.read()).toBe("{}");
		expect(readDevice(home.home)).not.toHaveProperty("preset");

		const unknown = await run([
			"--preset",
			"metadata",
			"--projects",
			"WEB,OPS",
		]);
		expect(unknown.code).toBe(1);
		expect(unknown.out).toContain(
			"No Project has the key OPS. The Projects of this Workspace: API, WEB. No agent settings were written",
		);

		const second = await run(["--preset", "metadata", "--projects", "WEB"]);
		expect(second.code).toBe(0);
		expect(readDevice(home.home)).toMatchObject({
			preset: "metadata",
			include_projects: { ws1: ["id-WEB"] },
		});
		expect(home.read()).toContain("HARNESSFORCE_WORKSPACE_ID");
		// 認証は最初の1回だけである。
		expect(server.credentialRequests).toHaveLength(1);
		expect(browser.opened).toHaveLength(1);
	});

	// 同「setupが聞くこと」: setupは接続だけを済ませ、構成の画面を示してから聞く。
	it("connects with --connect-only, shows the screen, and the following login writes without logging in again", async () => {
		const home = makeHome("{}");
		const browser = fakeBrowser();
		const { keychain, items } = fakeKeychain();
		const server = await startCredentialsServer(
			listed(["WEB", ["github.com/acme/web", "github.com/acme/api"]]),
		);
		const run = (argv: string[]) =>
			runLogin(argv, {
				homeDir: home.home,
				defaultUrl: server.base,
				keychain,
				openBrowser: browser.open,
				selectsAgents: false,
				now,
			});
		const connected = await run(["--connect-only"]);
		expect(connected.code).toBe(0);
		expect(connected.out).toContain(
			"Connected to Harnessforce. No agent settings were written yet",
		);
		expect(connected.out).toContain(
			"  1) metadata  From Project WEB (github.com/acme/web, github.com/acme/api: 2 repositories),",
		);
		expect(items.has("ws1:ingest-key")).toBe(true);
		expect(home.read()).toBe("{}");
		expect(readDevice(home.home)).toMatchObject({ workspace_id: "ws1" });
		expect(readDevice(home.home)).not.toHaveProperty("preset");

		const applied = await run(["--preset", "team"]);
		expect(applied.code).toBe(0);
		expect(readDevice(home.home)).toMatchObject({
			preset: "team",
			include_projects: { ws1: ["id-WEB"] },
		});
		expect(home.read()).toContain("HARNESSFORCE_WORKSPACE_ID");
		expect(server.credentialRequests).toHaveLength(1);
		expect(browser.opened).toHaveLength(1);
		// 書いた後は記録を消し、次のloginは認証をやり直す。
		expect(existsSync(join(home.home, ".harnessforce", "connected.json"))).toBe(
			false,
		);
	});

	// setupは`--connect-only`の出力だけで2回目の質問を作り、答えは2回で済む。
	it("lists the Projects after the screen with --connect-only when there are two", async () => {
		const home = makeHome("{}");
		const server = await startCredentialsServer(
			listed(
				["WEB", ["github.com/acme/web"]],
				["API", ["github.com/acme/api", "github.com/acme/db"]],
			),
		);
		const { result } = await loginIn(home, ["--connect-only"], { server });
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			[
				"Send the repositories of which Projects? Answer with the Project keys, separated by commas.",
				"  API  github.com/acme/api, github.com/acme/db: 2 repositories",
				"  WEB  github.com/acme/web: 1 repository",
				"",
			].join("\n"),
		);
		const single = makeHome("{}");
		const one = await loginIn(single, ["--connect-only"], {
			server: await startCredentialsServer(
				listed(["WEB", ["github.com/acme/web"]]),
			),
		});
		expect(one.result.out).not.toContain("Send the repositories");
	});

	it("chooses only the preset in a Workspace without a Project, and sends nothing", async () => {
		const home = makeHome("{}");
		const server = await startCredentialsServer(listed());
		const { result } = await loginIn(home, ["--preset", "metadata"], {
			server,
		});
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			"This Workspace has no Project with a repository yet, so this machine sends nothing.",
		);
		expect(readDevice(home.home)).toMatchObject({
			preset: "metadata",
			include_projects: { ws1: [] },
		});
	});
});

describe("harnessforce login --dry-run", () => {
	// この仕様より前のloginは、Codexのexporterをingestへ直接向け、送信先をuser settingsの`env`にだけ書いた。
	// 発行される送信先を知らない`--dry-run`でも、それを自分の値として置き換える差分を示す。
	it("shows the replacement of the exporters an earlier login pointed at ingest", async () => {
		const ingest = "https://ingest.earlier.example.test";
		const home = metadataHome({
			env: {
				HARNESSFORCE_WORKSPACE_ID: "ws1",
				HARNESSFORCE_ENDPOINT: ingest,
			},
		});
		mkdirSync(join(home.home, ".codex"));
		writeFileSync(
			join(home.home, ".codex", "config.toml"),
			`[otel]\nlog_user_prompt = true\n\n[otel.exporter.otlp-http]\nendpoint = "${ingest}/v1/logs"\nprotocol = "binary"\n`,
		);
		const { result } = await loginIn(home, ["--dry-run"], { keepsDiff: true });
		expect(result.code).toBe(0);
		expect(result.out).not.toContain("not Harnessforce's");
		expect(result.out).toContain("~ otel.log_user_prompt: true -> false");
		expect(result.out).toContain("~ otel.exporter.otlp-http.endpoint");
	});

	it("prints the files, keys, and values it would write, and writes nothing", async () => {
		const home = metadataHome({ model: "opus" });
		const before = readFileSync(devicePath(home.home), "utf8");
		const { result, server } = await loginIn(home, ["--dry-run"], {
			keepsDiff: true,
		});
		expect(result.code).toBe(0);
		expect(result.err).toBe("");
		expect(result.out).toMatch(
			/^harnessforce login would write the following \(dry run, nothing was written\):\n/,
		);
		expect(result.out).toContain("~/.claude/settings.json\n");
		expect(result.out).toContain('  + env.OTEL_LOG_USER_PROMPTS = "0"\n');
		expect(result.out).toContain("~/.codex/config.toml\n");
		expect(result.out).toContain("  + otel.log_user_prompt = false\n");
		// 通信せず、何も書かない。
		expect(server.metadataRequests()).toEqual([]);
		expect(server.credentialRequests).toEqual([]);
		expect(home.read()).toBe('{"model":"opus"}');
		expect(existsSync(codexPath(home.home))).toBe(false);
		expect(readFileSync(devicePath(home.home), "utf8")).toBe(before);
	});

	it("does not record the choices passed with it", async () => {
		const home = makeHome("{}");
		mergeDeviceConfig(home.home, { agents: ["claude_code"] });
		const before = readFileSync(devicePath(home.home), "utf8");
		const { result } = await loginIn(home, [
			"--dry-run",
			"--preset",
			"team",
			"--mcp",
			"off",
		]);
		expect(result.code).toBe(0);
		expect(readFileSync(devicePath(home.home), "utf8")).toBe(before);
	});

	it("shows no change after a login with the same choices", async () => {
		const home = metadataHome();
		const server = await startCredentialsServer();
		await loginIn(home, [], { server });
		const { result } = await loginIn(home, ["--dry-run"], {
			keepsDiff: true,
			server,
		});
		expect(result.out).toContain("No settings change\n");
	});
	// 同「setupが聞くこと」: `harnessforce config preset`で構成だけを選んだ端末も、loginがProjectへの同意を済ませる。
	it("agrees to the only Project on a machine that chose its preset without a login", async () => {
		const home = metadataHome();
		const { result } = await loginIn(home);
		expect(result.code).toBe(0);
		expect(readDevice(home.home).include_projects).toEqual({
			ws1: ["p-web"],
		});
	});

	// 同「構成」: 過去のsessionを取り込むのはteamだけである。
	it("suggests importing past sessions with the team preset only", async () => {
		const metadata = await loginIn(makeHome(), ["--preset", "metadata"]);
		expect(metadata.result.code).toBe(0);
		expect(metadata.result.out).not.toContain("harnessforce import");
		const team = await loginIn(makeHome(), ["--preset", "team"]);
		expect(team.result.code).toBe(0);
		expect(team.result.out).toContain(
			"Next: run `harnessforce import` to send your past sessions\n",
		);
	});

	it("records the plugin auto-update the flag turns off, not the preset default", async () => {
		const home = makeHome();
		const { result } = await loginIn(home, [
			"--preset",
			"team",
			"--no-plugin-auto-update",
		]);
		expect(result.code).toBe(0);
		expect(readDevice(home.home).plugin_auto_update).toBe(false);
		const dryRun = await loginIn(makeHome(), [
			"--preset",
			"team",
			"--no-plugin-auto-update",
			"--dry-run",
		]);
		expect(dryRun.result.out).toContain("plugin_auto_update = false");
	});

	// 同「既存の端末の更新」: 移行が付けた既定をすべて選び直しても、この仕様より前の端末は構成を選んだ端末のままである。
	it("keeps a device from before this spec chosen after every default was chosen again", async () => {
		const home = makeHome();
		mergeDeviceConfig(home.home, {
			agents: ["claude_code"],
			send_content: false,
			mcp: false,
			include_projects: { ws1: "all" },
			legacy_defaults: [],
		});
		const { result } = await loginIn(home);
		expect(result.code).toBe(0);
	});
});
