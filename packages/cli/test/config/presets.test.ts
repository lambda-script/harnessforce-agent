import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { presetAdditions, presetStatus } from "../../src/config/presets.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { runCli } from "../support/cli.js";

// client-collection-control.md「構成」: 構成を選ぶと中身を項目ごとに展開し、名前と版を記録する。

const configOf = (home: string) =>
	JSON.parse(
		readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
	) as Record<string, unknown>;

const config = (home: string, ...args: string[]) =>
	runCli(["config", ...args], {
		homeDir: home,
		fetch: async () => {
			throw new Error("must not fetch");
		},
	});

describe("presetAdditions", () => {
	it("fills the restrictions only on the first choice and keeps one the user chose", () => {
		expect(presetAdditions({ require_link: false }, "metadata")).toEqual({
			omit_config_and_usage: false,
			plugin_auto_update: false,
			send_content: false,
			send_recordings: false,
			mcp: false,
			session_context: "minimal",
			preset: "metadata",
			preset_version: 2,
		});
	});
});

describe("presetStatus", () => {
	it("is null on a machine without a preset", () => {
		expect(presetStatus({ send_content: true })).toBeNull();
	});

	it("names the values that differ from the preset and leaves out the absent ones", () => {
		expect(
			presetStatus({
				preset: "team",
				preset_version: 1,
				send_content: false,
				session_context: "full",
			}),
		).toEqual({
			name: "team",
			version: 1,
			latest_version: 2,
			differences: [{ option: "send-content", value: false, preset: true }],
			first_choice: {
				"require-link": false,
				"omit-config-and-usage": false,
				"plugin-auto-update": true,
			},
			first_choice_differences: [],
		});
	});

	it("names the choices that differ from what the preset sets when first chosen", () => {
		expect(
			presetStatus({
				preset: "metadata",
				preset_version: 1,
				require_link: false,
				plugin_auto_update: false,
			}),
		).toMatchObject({
			first_choice: {
				"require-link": true,
				"omit-config-and-usage": false,
				"plugin-auto-update": false,
			},
			first_choice_differences: [
				{ option: "require-link", value: false, preset: true },
			],
		});
	});

	it("does not name a choice the user narrowed beyond the preset", () => {
		expect(
			presetStatus({
				preset: "team",
				preset_version: 1,
				require_link: true,
				omit_config_and_usage: true,
				plugin_auto_update: false,
			})?.first_choice_differences,
		).toEqual([]);
	});
});

describe("presetAdditions by preset", () => {
	it("turns require-link on and plugin-auto-update off for metadata, and the reverse for team", () => {
		expect(presetAdditions({}, "metadata")).toMatchObject({
			require_link: true,
			omit_config_and_usage: false,
			plugin_auto_update: false,
		});
		expect(presetAdditions({}, "team")).toMatchObject({
			require_link: false,
			omit_config_and_usage: false,
			plugin_auto_update: true,
		});
	});
});

describe("harnessforce config preset", () => {
	it("says no preset is chosen, then expands the chosen one and keeps the restrictions", async () => {
		const fresh = tempDir("hf-preset-home-");
		mergeDeviceConfig(fresh, { omit_config_and_usage: true });
		expect(await config(fresh, "preset")).toEqual({
			code: 0,
			out: "No preset is chosen on this machine, so it sends nothing. Choose one with `harnessforce config preset metadata|team`\n",
			err: "",
		});
		// client-collection-control.md「既存の端末の更新」: この仕様より前の端末は、構成の名前を持たないまま従来どおり送る。
		const home = tempDir("hf-preset-home-");
		mergeDeviceConfig(home, {
			omit_config_and_usage: true,
			legacy_defaults: ["send_content", "include_projects"],
		});
		expect(await config(home, "preset")).toEqual({
			code: 0,
			out: "No preset is chosen on this machine, so it sends as it did before presets. Choose one with `harnessforce config preset metadata|team`\n",
			err: "",
		});
		expect(await config(home, "preset", "metadata")).toEqual({
			code: 0,
			out: "Preset metadata is chosen: send-content off, send-recordings off, mcp off, session-context minimal\nRun `harnessforce login` to apply it to the agent settings\n",
			err: "",
		});
		expect(configOf(home)).toMatchObject({
			preset: "metadata",
			preset_version: 2,
			send_content: false,
			send_recordings: false,
			mcp: false,
			session_context: "minimal",
			// metadataは、この端末で`harnessforce link`したrepositoryだけを送り、pluginを確かめた版に留める。
			require_link: true,
			plugin_auto_update: false,
			omit_config_and_usage: true,
			legacy_defaults: ["include_projects"],
		});
	});

	it("shows a value changed after choosing the preset, and an older version", async () => {
		const home = tempDir("hf-preset-home-");
		await config(home, "preset", "team");
		await config(home, "set", "mcp", "off");
		expect((await config(home, "preset")).out).toBe(
			"preset: team (version 2)\nmcp is off on this machine (preset team: on)\nPreset team sets these when first chosen: require-link off, omit-config-and-usage off, plugin-auto-update on\n",
		);
		mergeDeviceConfig(home, {});
		const older = tempDir("hf-preset-home-");
		mergeDeviceConfig(older, { preset: "metadata", preset_version: 0 });
		expect((await config(older, "preset")).out).toBe(
			"preset: metadata (version 0)\nPreset metadata is now version 2 (send-content off, send-recordings off, mcp off, session-context minimal). Run `harnessforce config preset metadata` to choose it again\nPreset metadata sets these when first chosen: require-link on, omit-config-and-usage off, plugin-auto-update off\n",
		);
	});

	it("rejects a name that is not a preset", async () => {
		const home = tempDir("hf-preset-home-");
		const result = await config(home, "preset", "full");
		expect(result.code).toBe(2);
	});
});

describe("harnessforce config get|set agents and mcp", () => {
	it("saves the agents and the MCP server choice for the next login", async () => {
		const home = tempDir("hf-preset-home-");
		expect((await config(home, "get", "agents")).out).toBe(
			"all agents found on this machine\n",
		);
		expect(await config(home, "set", "agents", "codex,claude_code")).toEqual({
			code: 0,
			out: "agents is codex,claude_code\nRun `harnessforce login` to apply it to the agent settings\n",
			err: "",
		});
		expect(configOf(home).agents).toEqual(["codex", "claude_code"]);
		expect((await config(home, "set", "agents", "cursor")).code).toBe(2);
		expect((await config(home, "set", "mcp", "off")).code).toBe(0);
		expect(configOf(home).mcp).toBe(false);
		expect((await config(home, "get", "mcp")).out).toBe("off\n");
	});
});
