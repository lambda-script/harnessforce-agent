import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { migrateDeviceSettings } from "../../src/allow/migrate.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前の端末は、更新だけで送るものが変わらない。

const configPath = (home: string) => join(home, ".harnessforce", "config.json");
const configOf = (home: string) =>
	JSON.parse(readFileSync(configPath(home), "utf8")) as Record<string, unknown>;

// 以前の`harnessforce login`は、user settingsの`env`へWorkspaceを必ず書いた。
function loggedInBefore(
	options: {
		config?: string;
		codex?: string;
		enabledPlugins?: Record<string, boolean>;
	} = {},
) {
	const home = tempDir("hf-migrate-");
	mkdirSync(join(home, ".claude"));
	writeFileSync(
		join(home, ".claude", "settings.json"),
		JSON.stringify({
			env: { HARNESSFORCE_WORKSPACE_ID: "ws1" },
			...(options.enabledPlugins && { enabledPlugins: options.enabledPlugins }),
		}),
	);
	if (options.config !== undefined) {
		mkdirSync(join(home, ".harnessforce"));
		writeFileSync(configPath(home), options.config);
	}
	if (options.codex !== undefined) {
		mkdirSync(join(home, ".codex"));
		writeFileSync(join(home, ".codex", "config.toml"), options.codex);
	}
	return home;
}

const CODEX_LOGIN = `[otel]
exporter = { otlp-http = { endpoint = "https://ingest.example.test/v1/logs", protocol = "binary" } }
headers_helper = ["harnessforce", "otel-headers", "--agent", "codex"]
`;

const settingsOf = (home: string) =>
	JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));

describe("migrateDeviceSettings", () => {
	// 自動更新でpluginが分かれた時点で、MCP serverが消えないようにする。
	it("enables the harnessforce-mcp plugin where the harnessforce plugin was on", async () => {
		const home = loggedInBefore({
			enabledPlugins: { "harnessforce@harnessforce-agent": true },
		});
		await migrateDeviceSettings({}, home);
		expect(settingsOf(home).enabledPlugins).toEqual({
			"harnessforce@harnessforce-agent": true,
			"harnessforce-mcp@harnessforce-agent": true,
		});
	});

	it.each([
		[{ "harnessforce@harnessforce-agent": false }],
		[
			{
				"harnessforce@harnessforce-agent": true,
				"harnessforce-mcp@harnessforce-agent": false,
			},
		],
	])("leaves the plugins the user turned off: %j", async (enabledPlugins) => {
		const home = loggedInBefore({ enabledPlugins });
		await migrateDeviceSettings({}, home);
		expect(settingsOf(home).enabledPlugins).toEqual(enabledPlugins);
	});

	// 移すのは最初の1回だけであり、後で利用者が外したpluginを戻さない。
	it("does not enable harnessforce-mcp after the first run moved config.json", async () => {
		const home = loggedInBefore({
			config: JSON.stringify({ format_version: 1 }),
			enabledPlugins: { "harnessforce@harnessforce-agent": true },
		});
		await migrateDeviceSettings({}, home);
		expect(settingsOf(home).enabledPlugins).toEqual({
			"harnessforce@harnessforce-agent": true,
		});
	});

	it("records what the machine sent before as the defaults from before", async () => {
		const home = loggedInBefore();
		await migrateDeviceSettings({}, home);
		expect(configOf(home)).toEqual({
			format_version: 1,
			send_content: true,
			agents: ["claude_code"],
			include_projects: { ws1: "all" },
			require_link: false,
			omit_config_and_usage: false,
			// 以前のloginはusing-harnessforceの全文を注入し、MCP serverを書いていた。
			session_context: "full",
			mcp: true,
			legacy_defaults: [
				"send_content",
				"agents",
				"include_projects",
				"require_link",
				"omit_config_and_usage",
				"session_context",
				"mcp",
			],
		});
	});

	it("keeps a value the user chose and does not record it as a default", async () => {
		const home = loggedInBefore({ config: '{"send_content":false,"x":1}' });
		await migrateDeviceSettings({}, home);
		expect(configOf(home)).toMatchObject({
			send_content: false,
			x: 1,
			agents: ["claude_code"],
		});
		expect(configOf(home).legacy_defaults).not.toContain("send_content");
	});

	it("selects Codex when the earlier login wrote its config.toml", async () => {
		const home = loggedInBefore({ codex: CODEX_LOGIN });
		await migrateDeviceSettings({}, home);
		expect(configOf(home).agents).toEqual(["claude_code", "codex"]);
	});

	it("does not select Codex for a config.toml the login did not write", async () => {
		const home = loggedInBefore({ codex: 'model = "gpt-5.5"\n' });
		await migrateDeviceSettings({}, home);
		expect(configOf(home).agents).toEqual(["claude_code"]);
	});

	// 痕跡の無い端末は、新しく導入した端末である。loginが形の版を書く。
	it("writes nothing on a machine without a trace of an earlier login", async () => {
		const home = tempDir("hf-migrate-");
		await migrateDeviceSettings({}, home);
		expect(existsSync(configPath(home))).toBe(false);
	});

	it("changes nothing once the config has a format version", async () => {
		const text = '{"format_version":1,"agents":[]}';
		const home = loggedInBefore({ config: text });
		await migrateDeviceSettings({}, home);
		expect(readFileSync(configPath(home), "utf8")).toBe(text);
	});

	it("does not touch a config.json it cannot read", async () => {
		const home = loggedInBefore({ config: "{" });
		await migrateDeviceSettings({}, home);
		expect(readFileSync(configPath(home), "utf8")).toBe("{");
	});

	it("is the same after a second run", async () => {
		const home = loggedInBefore();
		await migrateDeviceSettings({}, home);
		const first = readFileSync(configPath(home), "utf8");
		await migrateDeviceSettings({}, home);
		expect(readFileSync(configPath(home), "utf8")).toBe(first);
	});
});
