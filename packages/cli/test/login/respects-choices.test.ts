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
		expect(JSON.parse(home.read() ?? "{}")).toMatchObject(settings);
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
	const NEW_MACHINE_LINE =
		"Choose what this machine sends before logging in: answer the questions of `harnessforce login` in a terminal, or pass `--send-content on|off` and `--mcp on|off`. Nothing was sent to Harnessforce. Only the choices you passed or answered and the agents found on this machine were recorded\n";

	it("stops before logging in on a machine that cannot ask, and names the flags", async () => {
		const home = makeHome();
		mkdirSync(join(home.home, ".codex"));
		const { result, server } = await loginIn(home);
		expect(result).toEqual({ code: 1, out: "", err: NEW_MACHINE_LINE });
		expect(server.credentialRequests).toEqual([]);
		// 見つかったagentだけを対象にする。
		expect(readDevice(home.home)).toMatchObject({ agents: ["codex"] });
		expect(home.read()).toBeUndefined();
		expect(existsSync(codexPath(home.home))).toBe(false);
	});

	it("writes the choices passed as flags and names only the rest", async () => {
		const home = makeHome();
		const { result } = await loginIn(home, ["--send-content", "off"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain("pass `--mcp on|off`.");
		expect(readDevice(home.home)).toMatchObject({ send_content: false });
	});

	it("logs in with every choice passed as flags and writes settings only for the agents found", async () => {
		const home = makeHome("{}");
		const { result } = await loginIn(home, [
			"--send-content",
			"off",
			"--mcp",
			"off",
		]);
		expect(result.code).toBe(0);
		expect(readDevice(home.home)).toMatchObject({
			agents: ["claude_code"],
			send_content: false,
			mcp: false,
		});
		expect(home.read()).toContain("HARNESSFORCE_WORKSPACE_ID");
		// Codexを使わない端末に`config.toml`を作らない。
		expect(existsSync(codexPath(home.home))).toBe(false);
	});

	it("records no agent on a machine where it finds none, so a later login can choose the agent installed after", async () => {
		const home = makeHome();
		const flags = ["--send-content", "off", "--mcp", "off"];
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
		const stopped = await runLogin(["--send-content", "off", "--mcp", "off"], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
		});
		expect(stopped.code).not.toBe(0);
		expect(readDevice(home.home)).not.toHaveProperty("send_content");
		expect(readDevice(home.home)).not.toHaveProperty("agents");

		const { result } = await loginIn(
			home,
			["--send-content", "off", "--mcp", "off"],
			{
				keepsDiff: true,
			},
		);
		expect(result.code).toBe(0);
		expect(result.err).toContain("  + send_content = false\n");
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
			legacy_defaults: ["send_content", "include_projects"],
		});
		const { result } = await loginIn(home, ["--send-content", "on"], {
			keepsDiff: true,
		});
		expect(result.code).toBe(0);
		expect(readDevice(home.home).legacy_defaults).toEqual(["include_projects"]);
		expect(readDevice(home.home).send_content).toBe(true);
	});

	it("asks for the choices it lacks in a terminal and records the answers", async () => {
		const home = makeHome("{}");
		const questions: string[] = [];
		const answers = ["maybe", "off", "on"];
		const server = await startCredentialsServer();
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
		// 答えが`on`か`off`でなければ聞き直す。
		expect(questions).toHaveLength(3);
		expect(questions[0]).toMatch(/^Send content/);
		expect(questions[2]).toMatch(/MCP server/);
		expect(readDevice(home.home)).toMatchObject({
			send_content: false,
			mcp: true,
		});
	});

	// stdinを閉じた（Ctrl-D）端末では答えが返らない。残りの項目を聞かずに、flagを示して終える。
	it("stops asking once a question goes unanswered, and names the flags", async () => {
		const home = makeHome("{}");
		const questions: string[] = [];
		const server = await startCredentialsServer();
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async (question) => {
				questions.push(question);
				return undefined;
			},
		});
		expect(result.code).toBe(1);
		expect(questions).toHaveLength(1);
		expect(result.err).toContain("`--send-content on|off` and `--mcp on|off`");
		expect(server.metadataRequests()).toEqual([]);
	});

	it("does not ask for a choice already made", async () => {
		const home = metadataHome();
		const { result } = await loginIn(home);
		expect(result.code).toBe(0);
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
			"--send-content",
			"on",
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
});
