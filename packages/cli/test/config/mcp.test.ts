import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { AgentRun } from "../../src/shared/agent-plugins.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { runCli } from "../support/cli.js";

// client-collection-control.md「MCP serverの切り替え」: `harnessforce config set mcp on|off`は、その場でClaude CodeとCodexへ当てる。
// 通信もkeychainの読み出しもしない（`runCli`の既定のkeychainは使うと失敗する）。

const MCP = "harnessforce-mcp@harnessforce-agent";
// URL_Aはbuildの既定の接続先で、pluginの`.mcp.json`が指す。URL_Bはstagingのような別の接続先。
const URL_A = "https://app.example.test";
const URL_B = "https://b.example.test";
const REMOVE_SERVER = "claude mcp remove --scope user harnessforce";
const addServer = (url: string) =>
	`claude mcp add --scope user --transport http harnessforce ${url}`;
const MARKETPLACE = {
	source: { source: "github", repo: "lambda-script/harnessforce-agent" },
	autoUpdate: true,
};
const CODEX_CONFIG = `# keep this comment
model = "x"

[mcp_servers.other]
url = "https://other.example.test/mcp"
`;

type Json = Record<string, unknown>;

type Claude = {
	// `claude`が無い端末。
	missing?: boolean;
	installed?: boolean;
	// 端末が取得済みのmarketplaceの写しがあるか。
	hasMarketplace?: boolean;
	offline?: boolean;
	// user scopeのMCP server `harnessforce`のURL。無ければundefined。
	userServer?: string;
	mcpAddFails?: boolean;
};

const INSTALLING =
	"Installing the harnessforce-mcp plugin in Claude Code (up to 2 minutes)\n";

// 実物の`claude plugin`と同じく、installはuser settingsの値をtrueにし、marketplaceの追加は`autoUpdate`を落とす。
function fakeClaude(home: string, state: Claude) {
	const calls: string[] = [];
	const path = join(home, ".claude", "settings.json");
	let hasMarketplace = state.hasMarketplace ?? true;
	const edit = (change: (settings: Json) => Json) =>
		writeFileSync(
			path,
			JSON.stringify(change(JSON.parse(readFileSync(path, "utf8")))),
		);
	const run: AgentRun = async (command, args) => {
		if (state.missing) return undefined;
		calls.push([command, ...args].join(" "));
		const failed = { ok: false, stdout: "" };
		const ok = { ok: true, stdout: "" };
		if (args[0] === "mcp") {
			if (args[1] === "remove") {
				const existed = state.userServer !== undefined;
				state.userServer = undefined;
				return existed ? ok : failed;
			}
			if (state.mcpAddFails || state.userServer !== undefined) return failed;
			state.userServer = args.at(-1);
			return ok;
		}
		if (args[1] === "list")
			return {
				ok: true,
				stdout: JSON.stringify(
					state.installed ? [{ id: MCP, version: "0.12.0" }] : [],
				),
			};
		if (args[1] === "install") {
			if (!hasMarketplace) return failed;
			// 実物（2.1.348）は、取得に失敗しても有効にした値を残す。
			edit((settings) => ({
				...settings,
				enabledPlugins: { ...(settings.enabledPlugins as Json), [MCP]: true },
			}));
			return state.offline ? failed : ok;
		}
		if (state.offline) return failed;
		if (args[2] === "update") return hasMarketplace ? ok : failed;
		hasMarketplace = true;
		edit((settings) => ({
			...settings,
			extraKnownMarketplaces: {
				"harnessforce-agent": { source: MARKETPLACE.source },
			},
		}));
		return ok;
	};
	return { run, calls };
}

function device(
	options: {
		device?: Json;
		claude?: Json;
		claudeEnv?: Json;
		codex?: string;
		isLoggedIn?: boolean;
	} = {},
) {
	const home = tempDir("hf-mcp-home-");
	mkdirSync(join(home, ".claude"));
	mkdirSync(join(home, ".codex"));
	const isLoggedIn = options.isLoggedIn ?? true;
	mergeDeviceConfig(home, {
		agents: ["claude_code", "codex"],
		mcp: false,
		...(isLoggedIn ? { url: URL_A } : {}),
		...options.device,
	});
	const paths = {
		claude: join(home, ".claude", "settings.json"),
		codex: join(home, ".codex", "config.toml"),
		device: join(home, ".harnessforce", "config.json"),
	};
	writeFileSync(
		paths.claude,
		JSON.stringify({
			permissions: { allow: ["Bash"] },
			...(isLoggedIn ? { env: { HARNESSFORCE_URL: URL_A } } : {}),
			...(options.claudeEnv ? { env: options.claudeEnv } : {}),
			extraKnownMarketplaces: { "harnessforce-agent": MARKETPLACE },
			enabledPlugins: {},
			...options.claude,
		}),
	);
	writeFileSync(paths.codex, options.codex ?? CODEX_CONFIG);
	const read = () => ({
		claude: JSON.parse(readFileSync(paths.claude, "utf8")) as Json,
		codex: parse(readFileSync(paths.codex, "utf8")) as {
			mcp_servers?: Record<string, { url: string }>;
		},
		device: JSON.parse(readFileSync(paths.device, "utf8")) as Json,
	});
	const texts = () =>
		Object.values(paths).map((path) => readFileSync(path, "utf8"));
	const set = (value: "on" | "off", run: AgentRun, env = {}) =>
		runCli(["config", "set", "mcp", value], {
			homeDir: home,
			env,
			agentRun: run,
			fetch: async () => {
				throw new Error("must not fetch");
			},
		});
	return { home, paths, read, texts, set };
}

describe("harnessforce config set mcp on", () => {
	it("applies to Claude Code and Codex at once and lists the remaining steps per agent", async () => {
		const machine = device();
		const claude = fakeClaude(machine.home, {});
		const result = await machine.set("on", claude.run);
		expect(result).toEqual({
			code: 0,
			out: [
				"mcp is on",
				`Claude Code: installed and turned on the harnessforce-mcp plugin for ${URL_A}/mcp`,
				`Codex: wrote the harnessforce MCP server ${URL_A}/mcp in ~/.codex/config.toml`,
				"The login and the ingest key of this machine did not change",
				"Each agent connects to the MCP server when it starts, in any repository, and does not send the repository's name",
				"Next, in Claude Code:",
				"  1. Run /reload-plugins in an open session, or restart Claude Code",
				"  2. Log in to the MCP server: run /mcp and choose harnessforce, or run `claude mcp login plugin:harnessforce-mcp:harnessforce` in a terminal",
				"  3. In the browser, choose the Workspace and the one Project the tools read",
				"Next, in Codex:",
				"  1. Log in to the MCP server: run `codex mcp login harnessforce` in a terminal",
				"  2. In the browser, choose the Workspace and the one Project the tools read",
				"  3. Restart Codex",
				"",
			].join("\n"),
			err: INSTALLING,
		});
		const after = machine.read();
		expect(after.device.mcp).toBe(true);
		expect(after.claude).toEqual({
			permissions: { allow: ["Bash"] },
			env: { HARNESSFORCE_URL: URL_A },
			extraKnownMarketplaces: { "harnessforce-agent": MARKETPLACE },
			enabledPlugins: { [MCP]: true },
		});
		expect(after.codex.mcp_servers).toEqual({
			other: { url: "https://other.example.test/mcp" },
			harnessforce: { url: `${URL_A}/mcp` },
		});
		expect(readFileSync(machine.paths.codex, "utf8")).toContain(
			"# keep this comment",
		);
		expect(claude.calls).toEqual([
			"claude plugin list --json",
			`claude plugin install ${MCP}`,
			REMOVE_SERVER,
		]);
	});

	it("turns on a plugin turned off in /plugin without installing it again", async () => {
		const machine = device({
			device: { mcp: true },
			claude: { enabledPlugins: { [MCP]: false } },
		});
		const claude = fakeClaude(machine.home, { installed: true });
		expect((await machine.set("on", claude.run)).code).toBe(0);
		expect(machine.read().claude.enabledPlugins).toEqual({ [MCP]: true });
		expect(claude.calls).toEqual(["claude plugin list --json", REMOVE_SERVER]);
	});

	it("writes nothing again when it is already on", async () => {
		const machine = device();
		await machine.set("on", fakeClaude(machine.home, {}).run);
		const before = machine.texts();
		const result = await machine.set(
			"on",
			fakeClaude(machine.home, { installed: true }).run,
		);
		expect(result.out).toContain(
			`Codex: already has the harnessforce MCP server ${URL_A}/mcp`,
		);
		expect(machine.texts()).toEqual(before);
	});

	// 新しい端末では、loginが書いたmarketplaceをClaude Codeがまだ取得していない。
	it("adds the marketplace Claude Code has not fetched, and keeps its autoUpdate", async () => {
		const machine = device();
		const claude = fakeClaude(machine.home, { hasMarketplace: false });
		expect((await machine.set("on", claude.run)).code).toBe(0);
		expect(claude.calls.slice(-3, -1)).toEqual([
			"claude plugin marketplace add lambda-script/harnessforce-agent",
			`claude plugin install ${MCP}`,
		]);
		expect(machine.read().claude.extraKnownMarketplaces).toEqual({
			"harnessforce-agent": MARKETPLACE,
		});
	});

	it.each([
		["the marketplace is fetched", true],
		["the marketplace is not fetched", false],
	])(
		"changes nothing and says what to do when the plugin cannot be installed and %s",
		async (_, hasMarketplace) => {
			const machine = device();
			const before = machine.read();
			const result = await machine.set(
				"on",
				fakeClaude(machine.home, { offline: true, hasMarketplace }).run,
			);
			expect(result).toEqual({
				code: 1,
				out: "",
				err: `${INSTALLING}Could not install the harnessforce-mcp plugin in Claude Code, so nothing was changed: mcp is still off\nClaude Code downloads the plugin from GitHub and npm. Check the network and proxy of this machine, then run \`harnessforce config set mcp on\` again\n`,
			});
			expect(machine.read()).toEqual(before);
		},
	);

	it("says which agent has no tools when the install fails on a machine where mcp was on", async () => {
		const machine = device({ device: { mcp: true } });
		const result = await machine.set(
			"on",
			fakeClaude(machine.home, { offline: true }).run,
		);
		expect(result.code).toBe(1);
		expect(result.err).toContain("mcp is still on\n");
		expect(result.err).toContain(
			"Claude Code has no MCP tools of Harnessforce until the plugin is installed. Codex is not affected",
		);
	});

	it("leaves the install to Claude Code when the claude command is not found", async () => {
		const machine = device();
		const result = await machine.set(
			"on",
			fakeClaude(machine.home, { missing: true }).run,
		);
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			"It is not installed yet: Claude Code installs it when it starts\n",
		);
		expect(result.out).toContain(
			"  1. Start Claude Code so that it installs the plugin, then restart it\n",
		);
		expect(machine.read().claude.enabledPlugins).toEqual({ [MCP]: true });
	});

	// stagingのように、loginした接続先をpluginが指さない端末。pluginの`.mcp.json`は変数を持たないため、user scopeのserverで指す。
	it("adds a user scope server for a connection the plugin does not point to, instead of the plugin", async () => {
		const machine = device({
			device: { url: URL_B, agents: ["claude_code"] },
			claudeEnv: { HARNESSFORCE_URL: URL_B },
			claude: { enabledPlugins: { [MCP]: true } },
		});
		const state: Claude = {};
		const claude = fakeClaude(machine.home, state);
		expect(await machine.set("on", claude.run)).toEqual({
			code: 0,
			out: [
				"mcp is on",
				`Claude Code: added the MCP server harnessforce for ${URL_B}/mcp to the user scope, because the harnessforce-mcp plugin connects only to ${URL_A}/mcp`,
				"Claude Code: turned off the harnessforce-mcp plugin",
				"The login and the ingest key of this machine did not change",
				"Each agent connects to the MCP server when it starts, in any repository, and does not send the repository's name",
				"Next, in Claude Code:",
				"  1. Restart Claude Code",
				"  2. Log in to the MCP server: run /mcp and choose harnessforce, or run `claude mcp login harnessforce` in a terminal",
				"  3. In the browser, choose the Workspace and the one Project the tools read",
				"",
			].join("\n"),
			err: "",
		});
		expect(state.userServer).toBe(`${URL_B}/mcp`);
		expect(claude.calls).toEqual([REMOVE_SERVER, addServer(`${URL_B}/mcp`)]);
		expect(machine.read().claude.enabledPlugins).toEqual({});
		expect(machine.read().device.mcp).toBe(true);
	});

	it("points the user scope server at the connection of the last login", async () => {
		const machine = device({
			device: { url: URL_B },
			claudeEnv: { HARNESSFORCE_URL: URL_B },
		});
		const state: Claude = { userServer: "https://old.example.test/mcp" };
		await machine.set("on", fakeClaude(machine.home, state).run);
		expect(state.userServer).toBe(`${URL_B}/mcp`);
	});

	it("removes the user scope server when the connection comes back to the plugin's", async () => {
		const machine = device();
		const state: Claude = { userServer: `${URL_B}/mcp` };
		const result = await machine.set("on", fakeClaude(machine.home, state).run);
		expect(result.out).toContain(
			`Claude Code: installed and turned on the harnessforce-mcp plugin for ${URL_A}/mcp\nClaude Code: removed the MCP server harnessforce that this command added to the user scope for another endpoint\n`,
		);
		expect(state.userServer).toBeUndefined();
		expect(machine.read().claude.enabledPlugins).toEqual({ [MCP]: true });
	});

	it.each([
		[
			"`claude mcp add` fails",
			{ mcpAddFails: true },
			"`claude mcp add` failed. Check that `claude mcp list` works, then run `harnessforce config set mcp on` again",
		],
		[
			"the claude command is not found",
			{ missing: true },
			"`claude` was not found. Install Claude Code, then run `harnessforce config set mcp on` again",
		],
	])(
		"changes nothing and says what to do when %s for the user scope server",
		async (_, state, next) => {
			const machine = device({
				device: { url: URL_B },
				claudeEnv: { HARNESSFORCE_URL: URL_B },
			});
			const before = machine.texts();
			expect(
				await machine.set("on", fakeClaude(machine.home, state).run),
			).toEqual({
				code: 1,
				out: "",
				err: `Could not add the MCP server harnessforce for ${URL_B}/mcp to Claude Code, so nothing was changed: mcp is still off\n${next}\n`,
			});
			expect(machine.texts()).toEqual(before);
		},
	);

	it("follows the connection that the last login saved", async () => {
		const machine = device({
			device: { url: URL_B },
			claudeEnv: { HARNESSFORCE_URL: URL_B },
			codex: `[mcp_servers.harnessforce]\nurl = "${URL_A}/mcp"\nstartup_timeout_sec = 30\n`,
		});
		const result = await machine.set("on", fakeClaude(machine.home, {}).run, {
			HARNESSFORCE_URL: URL_A,
		});
		expect(result.out).not.toContain(`for ${URL_A}/mcp`);
		expect(machine.read().codex.mcp_servers).toEqual({
			harnessforce: { url: `${URL_B}/mcp`, startup_timeout_sec: 30 },
		});
	});

	it("applies only to the agents this machine chose", async () => {
		const machine = device({ device: { agents: ["codex"] } });
		const claude = fakeClaude(machine.home, {});
		const result = await machine.set("on", claude.run);
		expect(result.out).not.toContain("Claude Code");
		expect(claude.calls).toEqual([]);
		expect(machine.read().claude.enabledPlugins).toEqual({});
		expect(machine.read().codex.mcp_servers).toHaveProperty("harnessforce");
	});

	it("saves the choice and points to login on a machine that is not logged in", async () => {
		const machine = device({ isLoggedIn: false });
		const claude = fakeClaude(machine.home, {});
		const before = machine.texts();
		expect(await machine.set("on", claude.run)).toEqual({
			code: 0,
			out: "mcp is on\nSaved, but not applied: this machine is not logged in to Harnessforce. Run `harnessforce login --mcp on`\n",
			err: "",
		});
		expect(machine.read().device.mcp).toBe(true);
		expect(machine.texts().slice(0, 2)).toEqual(before.slice(0, 2));
		expect(claude.calls).toEqual([]);
	});

	it("says that login has not set up Claude Code, and still applies to Codex", async () => {
		const machine = device({ claudeEnv: {} });
		const result = await machine.set("on", fakeClaude(machine.home, {}).run);
		expect(result.out).toContain(
			"Claude Code: not applied, because `harnessforce login` has not set it up yet. Run `harnessforce login --mcp on`\n",
		);
		expect(result.out).not.toContain("Next, in Claude Code:");
		expect(machine.read().codex.mcp_servers).toHaveProperty("harnessforce");
	});

	it.each([
		["claude", "{", "Cannot read the Claude Code user settings"],
		["codex", "= broken", "Cannot update the Codex configuration"],
		["device", "[]", "Cannot read the device settings"],
	] as const)(
		"installs and writes nothing when the %s settings cannot be read",
		async (file, text, message) => {
			const machine = device();
			writeFileSync(machine.paths[file], text);
			const before = machine.texts();
			const claude = fakeClaude(machine.home, {});
			const result = await machine.set("on", claude.run);
			expect(result.code).toBe(1);
			expect(result.err).toContain(message);
			expect(machine.texts()).toEqual(before);
			expect(claude.calls).toEqual([]);
		},
	);

	// 導入は済んだが、続く書き込みができない。導入のcommandが書いたentryも戻す。
	it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
		"puts the plugin entry back when the other settings cannot be written",
		async () => {
			const machine = device();
			const before = machine.read();
			const codexDir = join(machine.home, ".codex");
			chmodSync(codexDir, 0o500);
			try {
				const result = await machine.set(
					"on",
					fakeClaude(machine.home, {}).run,
				);
				expect(result.code).toBe(1);
				expect(result.err).toContain("so nothing was changed");
			} finally {
				chmodSync(codexDir, 0o700);
			}
			const after = machine.read();
			expect(after.device).toEqual(before.device);
			expect(after.codex).toEqual(before.codex);
			expect(after.claude.enabledPlugins).toEqual({});
		},
	);

	it("names a config directory that has its own settings", async () => {
		const machine = device({ device: { scopes: { "/work/.claude": {} } } });
		const result = await machine.set("on", fakeClaude(machine.home, {}).run);
		expect(result.out).toContain(
			"Not applied to /work/.claude, which has its own settings. Run the command again with CLAUDE_CONFIG_DIR or CODEX_HOME set to it\n",
		);
	});
});

describe("harnessforce config set mcp off", () => {
	const onMachine = (extra: Json = {}) =>
		device({
			device: { mcp: true, ...extra },
			claude: { enabledPlugins: { [MCP]: true, "other@x": true } },
			codex: `${CODEX_CONFIG}\n[mcp_servers.harnessforce]\nurl = "${URL_A}/mcp"\n`,
		});

	it("removes it from both agents at once", async () => {
		const machine = onMachine();
		const claude = fakeClaude(machine.home, { installed: true });
		expect(await machine.set("off", claude.run)).toEqual({
			code: 0,
			out: [
				"mcp is off",
				"Claude Code: turned off the harnessforce-mcp plugin. Run /reload-plugins in an open session, or restart Claude Code",
				"Codex: removed the harnessforce MCP server from ~/.codex/config.toml. Restart Codex",
				"The login and the ingest key of this machine did not change",
				"",
			].join("\n"),
			err: "",
		});
		const after = machine.read();
		expect(after.device.mcp).toBe(false);
		expect(after.claude.enabledPlugins).toEqual({ "other@x": true });
		expect(after.codex.mcp_servers).toEqual({
			other: { url: "https://other.example.test/mcp" },
		});
		expect(claude.calls).toEqual([REMOVE_SERVER]);
	});

	it("removes the user scope server added for another connection", async () => {
		const machine = onMachine({ url: URL_B });
		const state: Claude = { userServer: `${URL_B}/mcp` };
		const result = await machine.set(
			"off",
			fakeClaude(machine.home, state).run,
		);
		expect(result.out).toContain(
			"Claude Code: removed the MCP server harnessforce that this command added to the user scope for another endpoint\n",
		);
		expect(state.userServer).toBeUndefined();
	});

	// 対象から外したagentと、logoutした端末にも、前に書いた値が残りうる。
	it("removes what is left in an agent this machine no longer chooses", async () => {
		const machine = onMachine({ agents: ["claude_code"], url: "" });
		await machine.set("off", fakeClaude(machine.home, {}).run);
		expect(machine.read().codex.mcp_servers).not.toHaveProperty("harnessforce");
	});

	it("does not create agent settings on a machine without them", async () => {
		const home = tempDir("hf-mcp-home-");
		const result = await runCli(["config", "set", "mcp", "off"], {
			homeDir: home,
		});
		expect(result.code).toBe(0);
		expect(result.out).toContain("was already off");
		expect(existsSync(join(home, ".claude"))).toBe(false);
		expect(existsSync(join(home, ".codex"))).toBe(false);
	});
});
