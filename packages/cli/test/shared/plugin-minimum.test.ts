import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { AgentRun } from "../../src/shared/agent-plugins.js";
import {
	MINIMUM_PLUGIN_VERSION,
	stalePluginLine,
} from "../../src/shared/plugin-minimum.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { runCli } from "../support/cli.js";

// client-updates.md「pluginが必要とするCLIの版」の逆向き: CLIが受け付けるpluginの最小の版。

const AUTO = "`claude plugin update harnessforce@harnessforce-agent`";
const PINNED = "`harnessforce login --plugin-version <version>`";
const line = (version: string, command: string) =>
	`Harnessforce plugin ${version} is older than ${MINIMUM_PLUGIN_VERSION}, the oldest version this CLI supports. Update it: ${command}`;

function machine(options: { recorded?: string; pinned?: boolean } = {}) {
	const home = tempDir("hf-plugin-minimum-");
	if (options.recorded !== undefined) {
		mkdirSync(join(home, ".harnessforce", "allow"), { recursive: true });
		writeFileSync(
			join(home, ".harnessforce", "allow", "plugin-version.json"),
			JSON.stringify({ version: options.recorded }),
		);
	}
	if (options.pinned) {
		mkdirSync(join(home, ".claude"));
		writeFileSync(
			join(home, ".claude", "settings.json"),
			JSON.stringify({
				extraKnownMarketplaces: {
					"harnessforce-agent": {
						source: {
							source: "github",
							repo: "lambda-script/harnessforce-agent",
							ref: "f1172af134c58f0daa1733ac0ab93a1957990658",
						},
						autoUpdate: false,
					},
				},
			}),
		);
	}
	return home;
}

const listing =
	(version: string | undefined): AgentRun =>
	async () => ({
		ok: true,
		stdout: JSON.stringify(
			version === undefined
				? []
				: [{ id: "harnessforce@harnessforce-agent", version }],
		),
	});

describe("stalePluginLine", () => {
	it("names the plugin update for a plugin older than the minimum", async () =>
		expect(
			await stalePluginLine({
				env: {},
				homeDir: machine({ recorded: "0.9.0" }),
			}),
		).toBe(line("0.9.0", AUTO)));

	it("names harnessforce login --plugin-version on a pinned machine", async () =>
		expect(
			await stalePluginLine({
				env: {},
				homeDir: machine({ recorded: "0.9.0", pinned: true }),
			}),
		).toBe(line("0.9.0", PINNED)));

	it.each([[MINIMUM_PLUGIN_VERSION], ["9.0.0"], ["not a version"]])(
		"says nothing for %s",
		async (recorded) =>
			expect(
				await stalePluginLine({ env: {}, homeDir: machine({ recorded }) }),
			).toBeUndefined(),
	);

	// 版を渡さない古いpluginは、`claude plugin list`の版で判定する。
	it("reads claude plugin list when no hook passed a version", async () => {
		const homeDir = machine();
		expect(
			await stalePluginLine({ env: {}, homeDir, agentRun: listing("0.8.1") }),
		).toBe(line("0.8.1", AUTO));
		expect(
			await stalePluginLine({ env: {}, homeDir, agentRun: listing(undefined) }),
		).toBeUndefined();
		expect(await stalePluginLine({ env: {}, homeDir })).toBeUndefined();
	});
});

describe("the line after a command", () => {
	it("follows a command run on a machine whose plugin is too old", async () => {
		const homeDir = machine({ recorded: "0.9.0" });
		mergeDeviceConfig(homeDir, { agents: [] });
		const result = await runCli(["config", "set", "plugin-auto-update", "on"], {
			homeDir,
		});
		expect(result.code).toBe(0);
		expect(result.err).toBe(`${line("0.9.0", AUTO)}\n`);
	});
});
