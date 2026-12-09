import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { AgentRun } from "../../src/shared/agent-plugins.js";
import { mergeDeviceConfig } from "../support/allow.js";
import {
	fakeLookup,
	PINNED_SHA,
	PINNED_VERSION,
	runCli,
} from "../support/cli.js";

// client-collection-control.md「端末の選択」: `harnessforce config set plugin-auto-update on|off`は、loginを待たずにその場で当てる。

const SOURCE = { source: "github", repo: "lambda-script/harnessforce-agent" };
const TAG = `@harnessforce/claude-code-plugin@${PINNED_VERSION}`;

const configOf = (home: string) =>
	JSON.parse(
		readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
	) as Record<string, unknown>;
const settingsPath = (home: string) => join(home, ".claude", "settings.json");
const entryOf = (home: string) =>
	JSON.parse(readFileSync(settingsPath(home), "utf8")).extraKnownMarketplaces?.[
		"harnessforce-agent"
	];

function machine(
	options: { agents?: string[]; entry?: object | null; settings?: string } = {},
) {
	const home = tempDir("hf-pin-home-");
	mergeDeviceConfig(home, {
		agents: options.agents ?? ["claude_code"],
		plugin_auto_update: true,
	});
	mkdirSync(join(home, ".claude"));
	const entry =
		options.entry === undefined
			? { source: SOURCE, autoUpdate: true }
			: options.entry;
	writeFileSync(
		settingsPath(home),
		options.settings ??
			JSON.stringify({
				model: "opus",
				...(entry === null
					? {}
					: { extraKnownMarketplaces: { "harnessforce-agent": entry } }),
			}),
	);
	return home;
}

// `codex`の答え。installedがundefinedならpluginが入っていない。
function fakeCodex(
	options: { installed?: string; addFails?: boolean; listFails?: boolean } = {},
) {
	const calls: string[] = [];
	const run: AgentRun = async (command, args) => {
		if (command !== "codex") return undefined;
		calls.push(args.join(" "));
		if (args[1] === "list")
			return options.listFails
				? { ok: false, stdout: "" }
				: {
						ok: true,
						stdout: JSON.stringify({
							installed:
								options.installed === undefined
									? []
									: [
											{
												pluginId: "harnessforce@harnessforce-agent",
												version: options.installed,
											},
										],
						}),
					};
		if (args[2] === "add" && options.addFails) return { ok: false, stdout: "" };
		return { ok: true, stdout: "" };
	};
	return { run, calls };
}

const pluginAutoUpdate = (
	home: string,
	value: string,
	deps: Parameters<typeof runCli>[1] = {},
) =>
	runCli(["config", "set", "plugin-auto-update", value], {
		homeDir: home,
		fetch: async () => {
			throw new Error("must not send to Harnessforce");
		},
		lookupFetch: fakeLookup(),
		...deps,
	});

describe("harnessforce config set plugin-auto-update", () => {
	it("pins Claude Code to the commit of the installed version at once", async () => {
		const home = machine();
		const result = await pluginAutoUpdate(home, "off");
		expect(result.code).toBe(0);
		expect(result.out).toBe(
			"plugin-auto-update is off\nNot applied to Codex, which is not a chosen agent on this machine\n",
		);
		expect(entryOf(home)).toEqual({
			source: { ...SOURCE, ref: PINNED_SHA },
			autoUpdate: false,
		});
		expect(configOf(home).plugin_auto_update).toBe(false);
		// 書く前に差分を示す。
		expect(result.err).toContain(
			"  ~ extraKnownMarketplaces.harnessforce-agent.autoUpdate: true -> false",
		);
	});

	// `/plugin`で切った後に`on`を実行すると、`autoUpdate`は`true`に戻る。値が前と同じでも当てる。
	it("turns updates back on and removes the pin, even when the value is the same", async () => {
		const home = machine({
			entry: { source: { ...SOURCE, ref: PINNED_SHA }, autoUpdate: false },
		});
		const result = await pluginAutoUpdate(home, "on");
		expect(result.code).toBe(0);
		expect(entryOf(home)).toEqual({ source: SOURCE, autoUpdate: true });
		expect(configOf(home).plugin_auto_update).toBe(true);
		expect(JSON.parse(readFileSync(settingsPath(home), "utf8")).model).toBe(
			"opus",
		);
	});

	it("pins by the tag name on Claude Code older than 2.1.324 and says so", async () => {
		const home = machine();
		const result = await pluginAutoUpdate(home, "off", {
			agentVersion: async () => "2.1.200 (Claude Code)",
			agentRun: async (command, args) =>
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
		expect(entryOf(home).source.ref).toBe(TAG);
		expect(result.out).toContain(
			`Claude Code 2.1.200 pins the Harnessforce plugin by the tag ${TAG}, which can be moved to another commit`,
		);
	});

	it("records the choice only and says why when there is nothing to apply it to", async () => {
		const home = machine({ entry: null, agents: ["claude_code", "codex"] });
		const before = readFileSync(settingsPath(home), "utf8");
		const result = await pluginAutoUpdate(home, "off");
		expect(result.code).toBe(0);
		expect(result.out).toBe(
			[
				"plugin-auto-update is off",
				"Not applied to Claude Code yet: `harnessforce login` has not registered the Harnessforce marketplace. The next `harnessforce login` applies it",
				"Not applied to Codex: the `codex` command is not found. The install command `harnessforce login` shows applies it",
				"",
			].join("\n"),
		);
		expect(readFileSync(settingsPath(home), "utf8")).toBe(before);
		expect(configOf(home).plugin_auto_update).toBe(false);
	});

	it.each([
		[
			"the commit of the tag cannot be looked up",
			{ lookupFetch: fakeLookup({ shas: {} }) },
			"",
		],
		["the user settings cannot be read", {}, "{"],
	])("changes nothing and fails when %s", async (_, deps, settings) => {
		const home = machine(settings === "" ? {} : { settings });
		const before = readFileSync(settingsPath(home), "utf8");
		const result = await pluginAutoUpdate(home, "off", deps);
		expect(result.code).toBe(1);
		expect(readFileSync(settingsPath(home), "utf8")).toBe(before);
		expect(configOf(home).plugin_auto_update).toBe(true);
	});

	it("adds the Codex marketplace again at the tag of the installed version", async () => {
		const home = machine({ agents: ["codex"] });
		const codex = fakeCodex({ installed: PINNED_VERSION });
		const off = await pluginAutoUpdate(home, "off", { agentRun: codex.run });
		expect(off.code).toBe(0);
		expect(off.out).toBe(
			"plugin-auto-update is off\nNot applied to Claude Code, which is not a chosen agent on this machine\n",
		);
		expect(codex.calls).toEqual([
			"plugin list --json",
			"plugin marketplace remove harnessforce-agent",
			`plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@${PINNED_VERSION}`,
		]);
		codex.calls.length = 0;
		await pluginAutoUpdate(home, "on", { agentRun: codex.run });
		expect(codex.calls.at(-1)).toBe(
			"plugin marketplace add lambda-script/harnessforce-agent",
		);
	});

	it("names the add command to run again when it fails after the remove", async () => {
		const home = machine({ agents: ["codex"] });
		const result = await pluginAutoUpdate(home, "off", {
			agentRun: fakeCodex({ installed: PINNED_VERSION, addFails: true }).run,
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			`Could not add the Harnessforce marketplace back to Codex. Run \`codex plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@${PINNED_VERSION}\``,
		);
		expect(configOf(home).plugin_auto_update).toBe(true);
	});

	it("puts the Claude Code settings and config.json back when Codex fails", async () => {
		const home = machine({ agents: ["claude_code", "codex"] });
		const settingsBefore = readFileSync(settingsPath(home), "utf8");
		const codex = fakeCodex({ installed: PINNED_VERSION, addFails: true });
		const result = await pluginAutoUpdate(home, "off", {
			agentRun: async (command, args, timeoutMs) =>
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
					: codex.run(command, args, timeoutMs),
		});
		expect(result.code).toBe(1);
		expect(JSON.parse(readFileSync(settingsPath(home), "utf8"))).toEqual(
			JSON.parse(settingsBefore),
		);
		expect(configOf(home).plugin_auto_update).toBe(true);
	});

	// 固定する版を問い合わせる間にClaude Code（`/plugin`）が書いた値を、読んだ時の内容で上書きしない。
	it("changes nothing when the Claude Code settings change meanwhile", async () => {
		const home = machine({ agents: ["claude_code", "codex"] });
		const codex = fakeCodex({ installed: PINNED_VERSION });
		const lookup = fakeLookup();
		const result = await pluginAutoUpdate(home, "off", {
			agentRun: async (command, args, timeoutMs) =>
				command === "claude" && args[1] === "list"
					? { ok: true, stdout: "[]" }
					: codex.run(command, args, timeoutMs),
			// Claude Codeの固定の問い合わせ（npmの最新版）の間に書き換える。
			lookupFetch: async (url, init) => {
				if (url.host === "registry.npmjs.org")
					writeFileSync(
						settingsPath(home),
						JSON.stringify({ model: "sonnet" }),
					);
				return lookup(url, init);
			},
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"The Claude Code settings changed while harnessforce config was running, so nothing was changed",
		);
		expect(readFileSync(settingsPath(home), "utf8")).toBe(
			JSON.stringify({ model: "sonnet" }),
		);
		expect(codex.calls).toEqual(["plugin list --json"]);
		expect(configOf(home).plugin_auto_update).toBe(true);
	});

	// 0.9.0までのtagの`marketplace.json`は版を持たず、固定してもnpmの最新版が入る。外してから失敗しないよう、先に確かめる。
	it("changes nothing for a version released before pinning worked", async () => {
		const home = machine({ agents: ["codex"] });
		const codex = fakeCodex({ installed: "0.9.0" });
		const result = await pluginAutoUpdate(home, "off", { agentRun: codex.run });
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"Harnessforce plugin 0.9.0 cannot be pinned, because its release does not name the version to install. Pin 0.10.0 or later, so nothing was changed",
		);
		expect(codex.calls).toEqual(["plugin list --json"]);
		expect(configOf(home).plugin_auto_update).toBe(true);
	});

	it("changes nothing when codex plugin list fails", async () => {
		const home = machine({ agents: ["codex"] });
		const codex = fakeCodex({ listFails: true });
		const result = await pluginAutoUpdate(home, "off", { agentRun: codex.run });
		expect(result.code).toBe(1);
		expect(codex.calls).toEqual(["plugin list --json"]);
		expect(configOf(home).plugin_auto_update).toBe(true);
	});

	it("tells the plugin is not installed in Codex", async () => {
		const home = machine({ agents: ["codex"] });
		const result = await pluginAutoUpdate(home, "off", {
			agentRun: fakeCodex().run,
		});
		expect(result.out).toContain(
			"Not applied to Codex: the Harnessforce plugin is not installed",
		);
	});
});

// Claude Code 2.1.340は、取得済みのmarketplaceの写しの`ref`をsettingsで変えても写しを変えず、`claude plugin marketplace add`は
// settingsのentryから`autoUpdate`を消した。
describe("harnessforce config set plugin-auto-update and the copy Claude Code has", () => {
	function fakeClaude(home: string, addOk = true) {
		const calls: string[] = [];
		const run: AgentRun = async (command, args) => {
			if (command !== "claude") return undefined;
			calls.push(args.join(" "));
			if (args[1] === "list")
				return {
					ok: true,
					stdout: JSON.stringify([
						{ id: "harnessforce@harnessforce-agent", version: PINNED_VERSION },
					]),
				};
			if (!addOk) return { ok: false, stdout: "" };
			const settings = JSON.parse(readFileSync(settingsPath(home), "utf8"));
			delete settings.extraKnownMarketplaces["harnessforce-agent"].autoUpdate;
			writeFileSync(settingsPath(home), JSON.stringify(settings));
			return { ok: true, stdout: "" };
		};
		return { run, calls };
	}

	it("adds the marketplace again at the pin and writes autoUpdate back", async () => {
		const home = machine();
		const claude = fakeClaude(home);
		const off = await pluginAutoUpdate(home, "off", { agentRun: claude.run });
		expect(off.code).toBe(0);
		expect(claude.calls).toEqual([
			"plugin list --json",
			`plugin marketplace add lambda-script/harnessforce-agent@${PINNED_SHA}`,
		]);
		expect(entryOf(home)).toEqual({
			source: { ...SOURCE, ref: PINNED_SHA },
			autoUpdate: false,
		});

		claude.calls.length = 0;
		await pluginAutoUpdate(home, "on", { agentRun: claude.run });
		expect(claude.calls).toEqual([
			"plugin marketplace add lambda-script/harnessforce-agent",
		]);
		expect(entryOf(home)).toEqual({ source: SOURCE, autoUpdate: true });
	});

	it("says so when Claude Code does not take the marketplace again", async () => {
		const home = machine();
		const result = await pluginAutoUpdate(home, "off", {
			agentRun: fakeClaude(home, false).run,
		});
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			"Wrote the Claude Code settings, but could not apply them to the copy of the Harnessforce marketplace Claude Code has. Run `harnessforce config set plugin-auto-update` again",
		);
		expect(entryOf(home).autoUpdate).toBe(false);
	});

	// 利用者が別のmarketplaceへ向けたentryは、`autoUpdate`だけを変え、写しを付け直さない。
	it("leaves a source the user chose alone", async () => {
		const own = { source: "directory", path: "/opt/market" };
		const home = machine({ entry: { source: own, autoUpdate: true } });
		const claude = fakeClaude(home);
		await pluginAutoUpdate(home, "off", { agentRun: claude.run });
		expect(entryOf(home)).toEqual({ source: own, autoUpdate: false });
		expect(claude.calls).not.toContainEqual(
			expect.stringContaining("marketplace add"),
		);
	});
});

describe("harnessforce config get plugin-auto-update", () => {
	it.each([
		[true, "on"],
		[false, "off"],
		[undefined, "on"],
	])("prints %s as %s", async (value, printed) => {
		const home = tempDir("hf-pin-home-");
		mergeDeviceConfig(home, { plugin_auto_update: value });
		const result = await runCli(["config", "get", "plugin-auto-update"], {
			homeDir: home,
		});
		expect(result).toEqual({ code: 0, out: `${printed}\n`, err: "" });
	});
});
