import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentRun } from "../../src/shared/agent-plugins.js";
import { mergeDeviceConfig } from "../support/allow.js";
import {
	fakeKeychain,
	fakeLookup,
	PINNED_SHA,
	PINNED_VERSION,
} from "../support/cli.js";
import {
	fakeBrowser,
	makeHome,
	runLogin,
	startCredentialsServer,
} from "./harness.js";

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

// client-updates.md「Claude Codeのplugin」「Codexのplugin」、client-collection-control.md「版の固定」のloginの側。

const SOURCE = { source: "github", repo: "lambda-script/harnessforce-agent" };
const OTHER_SHA = "5028a6e1af908c7c7f5aa1c4812fc2f60ebd8c6b";
const AUTO_UPDATE_ON =
	"Automatic updates for the Harnessforce plugin are on. To turn them off, run `harnessforce config set plugin-auto-update off` or use /plugin";

type Options = {
	settings?: object;
	device?: Record<string, unknown>;
	args?: string[];
	claudeVersion?: string;
	run?: AgentRun;
	lookup?: Parameters<typeof fakeLookup>[0];
};

async function login(options: Options = {}) {
	const server = await startCredentialsServer();
	const home = makeHome(
		options.settings === undefined
			? undefined
			: JSON.stringify(options.settings),
	);
	mergeDeviceConfig(home.home, {
		preset: "team",
		agents: ["claude_code"],
		send_content: true,
		mcp: false,
		...options.device,
	});
	const result = await runLogin(options.args ?? [], {
		homeDir: home.home,
		defaultUrl: server.base,
		keychain: fakeKeychain().keychain,
		openBrowser: fakeBrowser().open,
		selectsAgents: false,
		agentVersion: async (agent) =>
			agent === "claude" ? options.claudeVersion : undefined,
		...(options.run ? { agentRun: options.run } : {}),
		lookupFetch: fakeLookup(options.lookup),
	});
	const content = home.read();
	return {
		result,
		home,
		entry:
			content === undefined
				? undefined
				: JSON.parse(content).extraKnownMarketplaces?.["harnessforce-agent"],
	};
}

describe("harnessforce login and the plugin version", () => {
	it("pins to the commit of the release tag when plugin auto-update is off", async () => {
		const { result, entry } = await login({
			device: { plugin_auto_update: false },
		});
		expect(result.code).toBe(0);
		expect(entry).toEqual({
			source: { ...SOURCE, ref: PINNED_SHA },
			autoUpdate: false,
		});
		expect(result.out).not.toContain(AUTO_UPDATE_ON);
	});

	it("turns updates on and shows it when plugin auto-update is on", async () => {
		const { result, entry } = await login({
			device: { plugin_auto_update: true },
		});
		expect(entry).toEqual({ source: SOURCE, autoUpdate: true });
		expect(result.out).toContain(AUTO_UPDATE_ON);
	});

	// client-collection-control.md「端末の選択」: 読めない値は、鍵が無い場合と同じに書かない。
	it.each([
		["no plugin_auto_update", {}],
		[
			"a plugin_auto_update that is not a boolean",
			{ plugin_auto_update: "off" },
		],
	])("writes no autoUpdate with %s", async (_, device) => {
		const { entry } = await login({ device });
		expect(entry).toEqual({ source: SOURCE });
	});

	// `/plugin`で切り替えた値を、loginの再実行で戻さない。
	it.each([true, false])(
		"keeps autoUpdate %s that is already there",
		async (autoUpdate) => {
			const settings = {
				extraKnownMarketplaces: {
					"harnessforce-agent": { source: SOURCE, autoUpdate },
				},
			};
			const { entry } = await login({
				settings,
				device: { plugin_auto_update: !autoUpdate },
			});
			expect(entry).toEqual({ source: SOURCE, autoUpdate });
		},
	);

	// 書いた固定を、Claude Codeが取得済みのmarketplaceの写しへ当て、`add`が消す`autoUpdate`を書き戻す。
	it("adds the marketplace again in Claude Code at the pin", async () => {
		const calls: string[] = [];
		const run: AgentRun = async (command, args) => {
			if (command !== "claude") return undefined;
			calls.push(args.join(" "));
			return { ok: true, stdout: args[1] === "list" ? "[]" : "" };
		};
		const { entry } = await login({
			device: { plugin_auto_update: false },
			run,
		});
		expect(calls).toContain(
			`plugin marketplace add lambda-script/harnessforce-agent@${PINNED_SHA}`,
		);
		expect(entry.autoUpdate).toBe(false);
	});

	// 構成を対話で選ぶ端末では、keyを発行する前の確かめの時点で`plugin_auto_update`がまだ無い。選んだ構成の値で書く。
	it("turns updates on for a preset chosen on the screen", async () => {
		const server = await startCredentialsServer();
		const home = makeHome("{}");
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async () => "2",
			lookupFetch: fakeLookup(),
		});
		expect(result.code).toBe(0);
		expect(
			JSON.parse(home.read() ?? "{}").extraKnownMarketplaces?.[
				"harnessforce-agent"
			],
		).toEqual({ source: SOURCE, autoUpdate: true });
		expect(result.out).toContain(AUTO_UPDATE_ON);
	});

	it("shows the pin without looking it up in --dry-run", async () => {
		const { result, home } = await login({
			device: { plugin_auto_update: false },
			args: ["--dry-run"],
			lookup: { shas: {} },
		});
		expect(result.code).toBe(0);
		expect(result.err + result.out).toContain(
			"<commit of @harnessforce/claude-code-plugin@<version>>",
		);
		expect(home.read()).toBeUndefined();
	});

	it("refuses in --dry-run a --plugin-version that the run would refuse", async () => {
		const { result, home } = await login({
			args: ["--dry-run", "--plugin-version", "0.9.0"],
			lookup: { shas: {} },
		});
		expect(result.code).not.toBe(0);
		expect(result.err + result.out).toContain(
			"Harnessforce plugin 0.9.0 cannot be pinned",
		);
		expect(result.err + result.out).not.toContain("<commit of");
		expect(home.read()).toBeUndefined();
	});

	it("says so when Claude Code does not take the marketplace again", async () => {
		const { result, entry } = await login({
			device: { plugin_auto_update: false },
			run: async (command, args) =>
				command !== "claude"
					? undefined
					: { ok: args[1] === "list", stdout: "[]" },
		});
		expect(result.code).toBe(0);
		expect(entry.autoUpdate).toBe(false);
		expect(result.err).toContain(
			"Wrote the Claude Code settings, but could not apply them to the copy of the Harnessforce marketplace Claude Code has",
		);
	});

	it("pins to the version that claude plugin list shows", async () => {
		const run: AgentRun = async (command, args) =>
			command === "claude" && args[1] === "list"
				? {
						ok: true,
						stdout: JSON.stringify([
							{ id: "harnessforce@harnessforce-agent", version: "0.11.0" },
						]),
					}
				: undefined;
		const { entry } = await login({
			device: { plugin_auto_update: false },
			run,
			lookup: {
				shas: { "@harnessforce/claude-code-plugin@0.11.0": OTHER_SHA },
			},
		});
		expect(entry.source.ref).toBe(OTHER_SHA);
	});

	// client-collection-control.md「版の固定」: 2.1.324より前は、動かせるtagの名前で固定し、そのことを示す。
	it("pins by the tag name on Claude Code older than 2.1.324", async () => {
		const { result, entry } = await login({
			device: { plugin_auto_update: false },
			claudeVersion: "2.1.300 (Claude Code)",
			run: async (command, args) =>
				command === "claude" && args[1] === "list"
					? {
							ok: true,
							stdout: JSON.stringify([
								{
									id: "harnessforce@harnessforce-agent",
									version: PINNED_VERSION,
								},
							]),
						}
					: undefined,
		});
		expect(entry.source.ref).toBe(
			`@harnessforce/claude-code-plugin@${PINNED_VERSION}`,
		);
		expect(result.out).toContain(
			`Claude Code 2.1.300 pins the Harnessforce plugin by the tag @harnessforce/claude-code-plugin@${PINNED_VERSION}, which can be moved to another commit. Update Claude Code to 2.1.324 or later to pin it to a commit\n`,
		);
	});

	// 構成が最初に展開した`plugin_auto_update: off`（metadata）では、固定できなくても構成を選ぶloginを止めない。
	// 固定せずに書き、固定するcommandを示す。
	const PIN_SKIPPED =
		"so its version is not pinned. Run `harnessforce config set plugin-auto-update off` to pin it once they can be reached";
	it("logs in without pinning when the metadata preset's first default cannot be pinned", async () => {
		const { result, home, entry } = await login({
			args: ["--preset", "metadata"],
			claudeVersion: "2.1.340 (Claude Code)",
			run: async () => ({ ok: false, stdout: "" }),
		});
		expect(result.code).toBe(0);
		expect(result.out + result.err).toContain(PIN_SKIPPED);
		expect(entry).toEqual({ source: SOURCE });
		expect(
			JSON.parse(
				readFileSync(join(home.home, ".harnessforce", "config.json"), "utf8"),
			),
		).toMatchObject({ preset: "metadata", plugin_auto_update: false });
	});

	it("saves the key when metadata is chosen on the screen and the plugin cannot be pinned", async () => {
		const server = await startCredentialsServer();
		const home = makeHome("{}");
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain().keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
			ask: async () => "1",
			agentVersion: async (agent) =>
				agent === "claude" ? "2.1.340 (Claude Code)" : undefined,
			agentRun: async () => ({ ok: false, stdout: "" }),
			lookupFetch: fakeLookup({ shas: {} }),
		});
		expect(result.code).toBe(0);
		expect(result.out + result.err).toContain(PIN_SKIPPED);
		expect(home.read()).toContain("HARNESSFORCE_WORKSPACE_ID");
	});

	// 導入済みの版を読めないまま最新版へ固定すると、reviewしていない版になる。
	it("changes nothing and fails when claude plugin list cannot be read", async () => {
		const { result, home } = await login({
			device: { plugin_auto_update: false },
			claudeVersion: "2.1.340 (Claude Code)",
			run: async () => ({ ok: false, stdout: "" }),
		});
		expect(result.code).not.toBe(0);
		expect(result.out + result.err).toContain(
			"Could not read the Harnessforce plugin version from `claude plugin list`, so nothing was changed",
		);
		expect(home.read()).toBeUndefined();
	});

	it("changes nothing and fails when the commit of the tag cannot be looked up", async () => {
		const { result, home } = await login({
			device: { plugin_auto_update: false },
			lookup: { shas: {} },
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			`Could not look up the commit of @harnessforce/claude-code-plugin@${PINNED_VERSION} on GitHub, so nothing was changed`,
		);
		expect(home.read()).toBeUndefined();
	});

	// 固定した端末で別の版へ移る。真偽値の`autoUpdate`があっても`source.ref`を書き直す。
	it("moves a pinned machine to the version of --plugin-version", async () => {
		const { result, entry } = await login({
			settings: {
				extraKnownMarketplaces: {
					"harnessforce-agent": {
						source: { ...SOURCE, ref: PINNED_SHA },
						autoUpdate: false,
					},
				},
			},
			device: { plugin_auto_update: false },
			args: ["--plugin-version", "0.11.0"],
			lookup: {
				shas: { "@harnessforce/claude-code-plugin@0.11.0": OTHER_SHA },
			},
		});
		expect(result.code).toBe(0);
		expect(entry).toEqual({
			source: { ...SOURCE, ref: OTHER_SHA },
			autoUpdate: false,
		});
	});

	// 自動更新の端末で`--plugin-version`を使うと固定になる。`config.json`も揃え、`config get`がonを示さないようにする。
	it("records plugin auto-update off when --plugin-version pins a machine that updated", async () => {
		const { result, entry, home } = await login({
			settings: {
				extraKnownMarketplaces: {
					"harnessforce-agent": { source: SOURCE, autoUpdate: true },
				},
			},
			device: { plugin_auto_update: true },
			args: ["--plugin-version", PINNED_VERSION],
		});
		expect(result.code).toBe(0);
		expect(entry).toEqual({
			source: { ...SOURCE, ref: PINNED_SHA },
			autoUpdate: false,
		});
		expect(
			JSON.parse(
				readFileSync(join(home.home, ".harnessforce", "config.json"), "utf8"),
			).plugin_auto_update,
		).toBe(false);
	});

	it.each([["1.2"], ["v1.2.3"], ["1.2.3/../x"]])(
		"refuses --plugin-version %s",
		async (version) => {
			const { result } = await login({ args: ["--plugin-version", version] });
			expect(result).toMatchObject({ code: 2 });
		},
	);
});

describe("harnessforce login, the plugin version and Codex", () => {
	const codexRun = (installed: string | undefined) => {
		const calls: string[] = [];
		const run: AgentRun = async (command, args) => {
			if (command !== "codex") return undefined;
			calls.push(args.join(" "));
			if (args[1] === "list")
				return {
					ok: true,
					stdout: JSON.stringify({
						installed:
							installed === undefined
								? []
								: [
										{
											pluginId: "harnessforce@harnessforce-agent",
											version: installed,
										},
									],
					}),
				};
			return { ok: true, stdout: "" };
		};
		return { run, calls };
	};
	const codexDevice = (pluginAutoUpdate: boolean) => ({
		agents: ["codex"],
		plugin_auto_update: pluginAutoUpdate,
	});
	const install = (ref: string) =>
		`run \`codex plugin marketplace add lambda-script/harnessforce-agent${ref}\` and \`codex plugin add harnessforce@harnessforce-agent\``;

	it("adds the --ref of the latest version to the install line when plugin auto-update is off", async () => {
		const codex = codexRun(undefined);
		const { result } = await login({
			device: codexDevice(false),
			run: codex.run,
			lookup: { latest: "0.9.3" },
		});
		expect(result.out).toContain(
			install(" --ref @harnessforce/claude-code-plugin@0.9.3"),
		);
		// loginは登録済みのmarketplaceを変えない。
		expect(codex.calls).toEqual([]);
	});

	it("leaves the install line without --ref when plugin auto-update is on", async () => {
		const { result } = await login({ device: codexDevice(true) });
		expect(result.out).toContain(install(""));
	});

	it("removes nothing from Codex when the tag of --plugin-version does not exist", async () => {
		const codex = codexRun(PINNED_VERSION);
		const { result } = await login({
			device: codexDevice(false),
			args: ["--plugin-version", "0.99.0"],
			run: codex.run,
		});
		expect(result.code).not.toBe(0);
		expect(result.out + result.err).toContain(
			"Could not look up the commit of @harnessforce/claude-code-plugin@0.99.0 on GitHub, so nothing was changed",
		);
		expect(codex.calls).not.toContainEqual(
			expect.stringContaining("marketplace remove"),
		);
	});

	it("adds the marketplace again at the tag of --plugin-version when the plugin is installed", async () => {
		const codex = codexRun(PINNED_VERSION);
		const { result } = await login({
			device: codexDevice(false),
			args: ["--plugin-version", "0.11.0"],
			run: codex.run,
			lookup: {
				shas: { "@harnessforce/claude-code-plugin@0.11.0": OTHER_SHA },
			},
		});
		expect(result.code).toBe(0);
		expect(codex.calls).toEqual([
			"plugin list --json",
			"plugin marketplace remove harnessforce-agent",
			"plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@0.11.0",
		]);
	});
});
