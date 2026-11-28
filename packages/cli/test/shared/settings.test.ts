import {
	chmodSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	mergeUserSettings,
	readUserSettings,
	userSettingsPath,
	writeUserSettings,
} from "../../src/shared/settings.js";

describe("user settings", () => {
	it("lives in ~/.claude unless CLAUDE_CONFIG_DIR is an absolute path", () => {
		expect(userSettingsPath({}, "/home/u")).toBe(
			join("/home/u", ".claude", "settings.json"),
		);
		expect(userSettingsPath({ CLAUDE_CONFIG_DIR: "/cfg" }, "/home/u")).toBe(
			join("/cfg", "settings.json"),
		);
		expect(userSettingsPath({ CLAUDE_CONFIG_DIR: "cfg" }, "/home/u")).toBe(
			join("/home/u", ".claude", "settings.json"),
		);
	});

	it("reads a missing file as empty settings", async () =>
		expect(
			await readUserSettings(join(tempDir("hf-settings-"), "settings.json")),
		).toEqual({
			kind: "ok",
			settings: {},
		}));

	it.each([
		["not JSON", "{"],
		["a JSON array", "[]"],
		["env that is not an object", '{"env":"x"}'],
		["enabledPlugins that is not an object", '{"enabledPlugins":[]}'],
	])("rejects %s", async (_, content) => {
		const path = join(tempDir("hf-settings-"), "settings.json");
		writeFileSync(path, content);
		expect(await readUserSettings(path)).toEqual({ kind: "invalid" });
	});

	it("rejects a path that cannot be read as a file", async () => {
		const path = join(tempDir("hf-settings-"), "settings.json");
		mkdirSync(path);
		expect(await readUserSettings(path)).toEqual({ kind: "invalid" });
	});

	it("overwrites only its own keys and keeps the rest", () =>
		expect(
			mergeUserSettings(
				{
					model: "opus",
					otelHeadersHelper: "old-helper",
					env: { EDITOR: "vim", HARNESSFORCE_WORKSPACE_ID: "old" },
					enabledPlugins: { "other@market": false },
				},
				{ HARNESSFORCE_WORKSPACE_ID: "ws1" },
				"/home/u/.local/share/harnessforce/bin/harnessforce otel-headers",
			),
		).toEqual({
			model: "opus",
			otelHeadersHelper:
				"/home/u/.local/share/harnessforce/bin/harnessforce otel-headers",
			env: { EDITOR: "vim", HARNESSFORCE_WORKSPACE_ID: "ws1" },
			enabledPlugins: {
				"other@market": false,
				"harnessforce@harnessforce-agent": true,
			},
		}));

	it("writes through a temporary file and creates the directory", async () => {
		const dir = join(tempDir("hf-settings-"), "nested");
		const path = join(dir, "settings.json");
		await writeUserSettings(path, { env: { A: "1" } });
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ env: { A: "1" } });
	});

	it.skipIf(process.platform === "win32")(
		"keeps the mode of an existing file and creates new files as 0600",
		async () => {
			const existing = join(tempDir("hf-settings-"), "settings.json");
			writeFileSync(existing, "{}");
			chmodSync(existing, 0o640);
			await writeUserSettings(existing, { env: {} });
			expect(statSync(existing).mode & 0o777).toBe(0o640);
			const created = join(tempDir("hf-settings-"), "settings.json");
			await writeUserSettings(created, {});
			expect(statSync(created).mode & 0o777).toBe(0o600);
		},
	);
});
