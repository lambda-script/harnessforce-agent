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
	hasLoginSettings,
	mergeUserSettings,
	readUserSettings,
	userSettingsPath,
	withoutHarnessforceSettings,
	withoutLoginSettings,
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

	const HELPER =
		"/home/u/.local/share/harnessforce/bin/harnessforce otel-headers";
	const merge = {
		isHarnessforceOrigin: (origin: string) =>
			origin === "https://ingest.example.test",
		isLoginHelper: (value: unknown) =>
			value === HELPER || value === "harnessforce otel-headers",
	};

	it("overwrites only its own keys and keeps the rest", () =>
		expect(
			mergeUserSettings(
				{
					model: "opus",
					otelHeadersHelper: "harnessforce otel-headers",
					env: { EDITOR: "vim", HARNESSFORCE_WORKSPACE_ID: "old" },
					enabledPlugins: { "other@market": false },
				},
				{ HARNESSFORCE_WORKSPACE_ID: "ws1" },
				HELPER,
				merge,
				false,
			),
		).toEqual({
			settings: {
				model: "opus",
				otelHeadersHelper: HELPER,
				env: { EDITOR: "vim", HARNESSFORCE_WORKSPACE_ID: "ws1" },
				enabledPlugins: {
					"other@market": false,
					"harnessforce@harnessforce-agent": true,
				},
			},
			userValues: [],
		}));

	it("keeps a destination and a helper the user set, and names what to write", () =>
		expect(
			mergeUserSettings(
				{
					otelHeadersHelper: "my-helper",
					env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" },
				},
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/base" },
				HELPER,
				merge,
				false,
			),
		).toEqual({
			settings: {
				otelHeadersHelper: "my-helper",
				env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" },
				enabledPlugins: { "harnessforce@harnessforce-agent": true },
			},
			userValues: [
				{
					key: "env.OTEL_EXPORTER_OTLP_ENDPOINT",
					expected: "https://ingest.example.test/base",
				},
				{ key: "otelHeadersHelper", expected: HELPER },
			],
		}));

	it("replaces a destination whose origin is Harnessforce's", () =>
		expect(
			mergeUserSettings(
				{
					env: {
						OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/old",
					},
				},
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/base" },
				HELPER,
				merge,
				false,
			).settings.env,
		).toEqual({
			OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/base",
		}));

	// SessionEndの予算は、利用者の自分のhookのために大きくした値を小さくしない。
	it.each([
		[undefined, "6000"],
		["3000", "6000"],
		["not a number", "6000"],
		["20000", "20000"],
	])("raises a SessionEnd budget of %s to at least 6000", (current, budget) => {
		const name = "CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS";
		expect(
			mergeUserSettings(
				{ env: current === undefined ? {} : { [name]: current } },
				{ [name]: "6000" },
				HELPER,
				merge,
				false,
			).settings.env,
		).toEqual({ [name]: budget });
	});

	// loginが書いた値と利用者の値は見分けられず、利用者の自分のhookにも使う上限なので、logoutは残す。
	it.each(["6000", "3000"])(
		"leaves a SessionEnd budget of %s at logout",
		(value) => {
			const settings = {
				env: { CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS: value },
			};
			expect(hasLoginSettings(settings, merge.isLoginHelper)).toBe(false);
			expect(withoutLoginSettings(settings, merge.isLoginHelper).env).toEqual(
				settings.env,
			);
		},
	);

	it("does not turn the plugin back on after the user turned it off", () =>
		expect(
			mergeUserSettings(
				{ enabledPlugins: { "harnessforce@harnessforce-agent": false } },
				{},
				HELPER,
				merge,
				false,
			).settings.enabledPlugins,
		).toEqual({ "harnessforce@harnessforce-agent": false }));

	// client-collection-control.md「MCP serverの切り替え」: MCP serverのpluginは端末の選択`mcp`に合わせる。
	describe("the harnessforce-mcp plugin", () => {
		const pluginsAfter = (
			enabledPlugins: Record<string, boolean>,
			mcp: boolean,
		) =>
			mergeUserSettings({ enabledPlugins }, {}, HELPER, merge, mcp).settings
				.enabledPlugins;

		it("turns it on when the MCP server is chosen and no entry or an enabled entry exists", () => {
			expect(pluginsAfter({}, true)).toEqual({
				"harnessforce@harnessforce-agent": true,
				"harnessforce-mcp@harnessforce-agent": true,
			});
		});

		it("keeps an entry /plugin turned off, because login itself never writes false", () =>
			expect(
				pluginsAfter({ "harnessforce-mcp@harnessforce-agent": false }, true),
			).toEqual({
				"harnessforce-mcp@harnessforce-agent": false,
				"harnessforce@harnessforce-agent": true,
			}));

		// 0.10.0と0.11.0のloginは、mcp offで`true`を`false`へ書いた。`/plugin`で外した`false`と見分けられないため、
		// `--mcp on`か`--preset`で選び直したloginだけが`true`へ戻す。
		it("turns an entry back on when this login chose the MCP server on its own", () =>
			expect(
				mergeUserSettings(
					{
						enabledPlugins: { "harnessforce-mcp@harnessforce-agent": false },
					},
					{},
					HELPER,
					merge,
					true,
					true,
				).settings.enabledPlugins,
			).toEqual({
				"harnessforce-mcp@harnessforce-agent": true,
				"harnessforce@harnessforce-agent": true,
			}));

		it("removes the entry when the MCP server is not chosen, so a later mcp on can tell /plugin from login", () => {
			expect(
				pluginsAfter({ "harnessforce-mcp@harnessforce-agent": true }, false),
			).toEqual({ "harnessforce@harnessforce-agent": true });
			expect(pluginsAfter({}, false)).toEqual({
				"harnessforce@harnessforce-agent": true,
			});
		});

		it("is a value login may change", () =>
			expect(
				withoutHarnessforceSettings(
					{ enabledPlugins: { "harnessforce-mcp@harnessforce-agent": true } },
					{ ...merge, includesStatusLine: false },
				),
			).toEqual({}));
	});

	describe("the part login must not change", () => {
		const strip = (settings: Record<string, unknown>) =>
			withoutHarnessforceSettings(settings, {
				...merge,
				includesStatusLine: false,
			});

		it("drops only Harnessforce's values", () =>
			expect(
				strip({
					model: "opus",
					env: {
						EDITOR: "vim",
						HARNESSFORCE_URL: "https://hf.example.test",
						OTEL_LOG_USER_PROMPTS: "0",
					},
					otelHeadersHelper: HELPER,
					enabledPlugins: {
						"harnessforce@harnessforce-agent": true,
						"other@market": true,
					},
					extraKnownMarketplaces: {
						"harnessforce-agent": { autoUpdate: true },
						other: { source: "x" },
					},
					hooks: { Stop: [] },
					permissions: { allow: ["Bash(ls)"] },
					statusLine: { type: "command", command: "mine" },
				}),
			).toEqual({
				model: "opus",
				env: { EDITOR: "vim" },
				enabledPlugins: { "other@market": true },
				extraKnownMarketplaces: { other: { source: "x" } },
				hooks: { Stop: [] },
				permissions: { allow: ["Bash(ls)"] },
				statusLine: { type: "command", command: "mine" },
			}));

		it("keeps a helper and a destination the user set, and the plugin turned off", () =>
			expect(
				strip({
					env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" },
					otelHeadersHelper: "my-helper",
					enabledPlugins: { "harnessforce@harnessforce-agent": false },
				}),
			).toEqual({
				env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" },
				otelHeadersHelper: "my-helper",
				enabledPlugins: { "harnessforce@harnessforce-agent": false },
			}));
	});

	// client-collection-control.md「loginが聞くこと、書くもの」: 利用者のcollectorへ送る端末では、そのOTLPの設定も利用者の値である。
	it("leaves the OTLP settings of the user's own collector alone, and the guard sees a change to them", () => {
		const settings = {
			env: {
				OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4317",
				OTEL_EXPORTER_OTLP_PROTOCOL: "grpc",
				OTEL_LOG_USER_PROMPTS: "1",
			},
		};
		const merged = mergeUserSettings(
			settings,
			{
				HARNESSFORCE_WORKSPACE_ID: "ws1",
				OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/base",
				OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
				OTEL_LOG_USER_PROMPTS: "0",
				CLAUDE_CODE_ENABLE_TELEMETRY: "1",
			},
			HELPER,
			merge,
			false,
		).settings;
		expect(merged.env).toEqual({
			...settings.env,
			HARNESSFORCE_WORKSPACE_ID: "ws1",
		});
		const strip = (value: Record<string, unknown>) =>
			withoutHarnessforceSettings(value, {
				...merge,
				includesStatusLine: false,
			});
		expect(
			strip({ env: { ...settings.env, OTEL_LOG_USER_PROMPTS: "0" } }),
		).not.toEqual(strip(settings));
	});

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
