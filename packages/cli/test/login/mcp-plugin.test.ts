import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { AgentRun } from "../../src/shared/agent-plugins.js";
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

// client-collection-control.md「MCP serverの切り替え」: MCP serverを有効にする操作で、利用者が打つcommandを増やさない。

const MCP = "harnessforce-mcp@harnessforce-agent";
const FAILED =
	"The MCP server is on, but the harnessforce-mcp plugin could not be installed in Claude Code, so Claude Code has no MCP tools yet. Claude Code downloads the plugin from GitHub and npm. Check the network and proxy of this machine, then run `harnessforce config set mcp on`";
const CLAUDE_STEPS = "Next, in Claude Code:\n  1. Run /reload-plugins";
const REMOVE_SERVER = "claude mcp remove --scope user harnessforce";

function fakeClaude(options: { listed?: object[]; installs?: boolean }) {
	const calls: string[] = [];
	const run: AgentRun = async (command, args) => {
		calls.push([command, ...args].join(" "));
		if (args[1] === "list")
			return { ok: true, stdout: JSON.stringify(options.listed ?? []) };
		if (args[1] === "marketplace") return { ok: true, stdout: "" };
		return { ok: options.installs ?? true, stdout: "" };
	};
	return { run, calls };
}

// defaultUrlを与えると、buildの既定の接続先をそれにし、`--url`で受け口へloginする（stagingへloginした端末）。
async function login(mcp: boolean, run: AgentRun, defaultUrl?: string) {
	const server = await startCredentialsServer();
	const home = makeHome();
	mergeDeviceConfig(home.home, {
		preset: mcp ? "team" : "metadata",
		agents: ["claude_code"],
		send_content: mcp,
		mcp,
	});
	const result = await runLogin(defaultUrl ? ["--url", server.base] : [], {
		homeDir: home.home,
		defaultUrl: defaultUrl ?? server.base,
		keychain: fakeKeychain().keychain,
		openBrowser: fakeBrowser().open,
		selectsAgents: false,
		agentRun: run,
	});
	const settings = JSON.parse(readFileSync(home.path, "utf8"));
	return { result, settings, server: server.base };
}

describe("harnessforce login and the harnessforce-mcp plugin", () => {
	it("enables the plugin and installs it when Claude Code does not have it", async () => {
		const claude = fakeClaude({});
		const { result, settings } = await login(true, claude.run);
		expect(result.code).toBe(0);
		expect(settings.enabledPlugins[MCP]).toBe(true);
		expect(claude.calls).toEqual([
			REMOVE_SERVER,
			"claude plugin list --json",
			`claude plugin install ${MCP}`,
		]);
		expect(result.out).not.toContain(FAILED);
		expect(result.out).toContain(CLAUDE_STEPS);
	});

	it("does not install it again", async () => {
		const claude = fakeClaude({ listed: [{ id: MCP, version: "0.9.0" }] });
		await login(true, claude.run);
		expect(claude.calls).toEqual([REMOVE_SERVER, "claude plugin list --json"]);
	});

	// 接続と鍵の保存は済んでいるため、loginは失敗にしない。使えないagentの残りの手順は示さない。
	it("names the command when the install fails, and still succeeds", async () => {
		const { result } = await login(true, fakeClaude({ installs: false }).run);
		expect(result.code).toBe(0);
		expect(result.out).toContain(`${FAILED}\n`);
		expect(result.out).not.toContain("Next, in Claude Code:");
	});

	// pluginの`.mcp.json`はbuildの接続先を変数なしで書くため、別の接続先へloginした端末ではuser scopeのserverで指す。
	it("adds a user scope server for a connection the plugin does not point to, instead of the plugin", async () => {
		const claude = fakeClaude({});
		const { result, settings, server } = await login(
			true,
			claude.run,
			"https://app.example.test",
		);
		expect(result.code).toBe(0);
		expect(settings.env.HARNESSFORCE_URL).toBe(server);
		expect(settings.enabledPlugins).not.toHaveProperty(MCP);
		expect(claude.calls).toEqual([
			REMOVE_SERVER,
			`claude mcp add --scope user --transport http harnessforce ${server}/mcp`,
		]);
		expect(result.out).toContain(
			`Claude Code: added the MCP server harnessforce for ${server}/mcp to the user scope`,
		);
		expect(result.out).toContain(
			"Next, in Claude Code:\n  1. Restart Claude Code\n  2. Log in to the MCP server: run /mcp and choose harnessforce, or run `claude mcp login harnessforce` in a terminal",
		);
	});

	it("installs nothing when the MCP server is off", async () => {
		const claude = fakeClaude({});
		const { result, settings } = await login(false, claude.run);
		expect(result.out).not.toContain("MCP server");
		expect(settings.enabledPlugins).not.toHaveProperty(MCP);
		expect(claude.calls).toEqual([]);
	});
});
