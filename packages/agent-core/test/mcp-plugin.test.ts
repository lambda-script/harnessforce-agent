import { readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	enableLegacyMcpPlugin,
	MCP_PLUGIN_ID,
	PLUGIN_ID,
	withLegacyMcpPlugin,
} from "../src/mcp-plugin.js";

// client-collection-control.md「既存の端末の更新」: `harnessforce`を有効にしていた端末では`harnessforce-mcp`も有効にする。
describe("withLegacyMcpPlugin", () => {
	it("enables harnessforce-mcp next to an enabled harnessforce", () =>
		expect(
			withLegacyMcpPlugin({
				env: { A: "1" },
				enabledPlugins: { [PLUGIN_ID]: true, "other@x": false },
			}),
		).toEqual({
			env: { A: "1" },
			enabledPlugins: {
				[PLUGIN_ID]: true,
				"other@x": false,
				[MCP_PLUGIN_ID]: true,
			},
		}));

	it.each([
		["harnessforce is off", { [PLUGIN_ID]: false }],
		["harnessforce is missing", {}],
		[
			"the user turned harnessforce-mcp off",
			{ [PLUGIN_ID]: true, [MCP_PLUGIN_ID]: false },
		],
		[
			"harnessforce-mcp is already on",
			{ [PLUGIN_ID]: true, [MCP_PLUGIN_ID]: true },
		],
	])("writes nothing when %s", (_, enabledPlugins) =>
		expect(withLegacyMcpPlugin({ enabledPlugins })).toBeUndefined(),
	);
});

describe("enableLegacyMcpPlugin", () => {
	const setup = async (device: unknown, settings: unknown) => {
		const homeDir = tempDir("hf-mcp-");
		const userSettingsPath = join(homeDir, ".claude", "settings.json");
		await mkdir(join(homeDir, ".claude"), { recursive: true });
		writeFileSync(userSettingsPath, JSON.stringify(settings));
		if (device !== undefined) {
			await mkdir(join(homeDir, ".harnessforce"), { recursive: true });
			writeFileSync(
				join(homeDir, ".harnessforce", "config.json"),
				typeof device === "string" ? device : JSON.stringify(device),
			);
		}
		const read = () => JSON.parse(readFileSync(userSettingsPath, "utf8"));
		return { options: { homeDir, userSettingsPath }, read };
	};
	const legacy = {
		env: { HARNESSFORCE_WORKSPACE_ID: "ws1" },
		enabledPlugins: { [PLUGIN_ID]: true },
	};

	it.each([
		["without config.json", undefined],
		["with a config.json without a format version", { send_content: true }],
	])(
		"enables harnessforce-mcp on a device from before this version %s",
		async (_, device) => {
			const { options, read } = await setup(device, legacy);
			expect(await enableLegacyMcpPlugin(options)).toBe(true);
			expect(read().enabledPlugins).toEqual({
				[PLUGIN_ID]: true,
				[MCP_PLUGIN_ID]: true,
			});
		},
	);

	// 新しいCLIが`config.json`を移した端末は、CLIが済ませた。新しく導入した端末は、loginが選択に従って書く。
	it.each([
		["the CLI moved config.json", { format_version: 1, mcp: false }, legacy],
		[
			"it has no trace of an earlier login",
			undefined,
			{ enabledPlugins: { [PLUGIN_ID]: true } },
		],
		["config.json cannot be read", "not json", legacy],
	])("changes nothing when %s", async (_, device, settings) => {
		const { options, read } = await setup(device, settings);
		expect(await enableLegacyMcpPlugin(options)).toBe(false);
		expect(read()).toEqual(settings);
	});
});
