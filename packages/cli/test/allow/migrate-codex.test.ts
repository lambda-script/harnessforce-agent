import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { migrateCodexConfig } from "../../src/allow/migrate-codex.js";
import { forwardPaths } from "../../src/forward/store.js";
import { runCli } from "../support/cli.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前のloginがCodexへ書いた`[otel]`は、新しいCLIの最初の実行で
// 転送口へ向ける値に置き換わる。OSへの登録は作らない。

// biome-ignore lint/suspicious/noExplicitAny: parserが返す任意の形のtableを深く辿る。
type Config = Record<string, any>;

const INGEST = "https://ingest.example.test/base";

// 以前のloginが書いた`config.toml`: ingestを直接指すexporterと、平文のkey、退役したhelper、本文の区分、MCP server。
const EARLIER = `model = "gpt-5"

[otel]
environment = "prod"
log_user_prompt = true
log_agent_responses = false
headers_helper = "harnessforce otel-headers --agent codex"

[otel.exporter.otlp-http]
endpoint = "${INGEST}/v1/logs"
protocol = "binary"

[otel.exporter.otlp-http.headers]
Authorization = "Bearer hf_ik_ws1_old"

[otel.trace_exporter.otlp-http]
endpoint = "${INGEST}/v1/traces"
protocol = "binary"

[mcp_servers.harnessforce]
url = "https://hf.example.test/mcp"

[mcp_servers.other]
url = "https://other.example.test/mcp"
`;

function machine(
	options: { codex?: string; device?: object; env?: object } = {},
) {
	const home = tempDir("hf-migrate-codex-");
	mkdirSync(join(home, ".claude"));
	writeFileSync(
		join(home, ".claude", "settings.json"),
		JSON.stringify({
			env: options.env ?? {
				HARNESSFORCE_WORKSPACE_ID: "ws1",
				HARNESSFORCE_URL: "https://hf.example.test",
				HARNESSFORCE_ENDPOINT: INGEST,
			},
		}),
	);
	mkdirSync(join(home, ".codex"));
	writeFileSync(join(home, ".codex", "config.toml"), options.codex ?? EARLIER);
	if (options.device) {
		mkdirSync(join(home, ".harnessforce"));
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify(options.device),
		);
	}
	const migrate = () =>
		migrateCodexConfig({
			env: {},
			homeDir: home,
			platform: "linux",
			now: () => new Date("2026-12-08T00:00:00Z"),
			isPortFree: async () => true,
			context: { platform: "linux", env: {}, homeDir: home },
		});
	const codexText = () =>
		readFileSync(join(home, ".codex", "config.toml"), "utf8");
	const device = () =>
		JSON.parse(
			readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
		) as Record<string, unknown>;
	return { home, migrate, codexText, device };
}

describe("migrating the Codex configuration of a machine from before this spec", () => {
	it("points the exporters at the forwarder, drops the plaintext key, and keeps the user's values", async () => {
		const m = machine();
		expect(await m.migrate()).toBe("migrated");
		const text = m.codexText();
		expect(text).not.toContain("hf_ik_ws1_old");
		expect(text).not.toContain("--agent codex");
		const config = parse(text) as Config;
		const port = m.device().forward_port as number;
		expect(Number.isInteger(port)).toBe(true);
		expect(config.otel.exporter["otlp-http"].endpoint).toBe(
			`https://127.0.0.1:${port}/v1/logs`,
		);
		expect(config.otel.trace_exporter["otlp-http"].endpoint).toBe(
			`https://127.0.0.1:${port}/v1/traces`,
		);
		expect(config.otel.headers_helper).toMatch(/otel-headers --local$/);
		// 本文の区分は以前の値のまま。更新だけで送るものを変えない。
		expect(config.otel.log_user_prompt).toBe(true);
		expect(config.otel.log_agent_responses).toBe(false);
		// Harnessforceの値以外は変えない。
		expect(config.model).toBe("gpt-5");
		expect(config.otel.environment).toBe("prod");
		expect(config.mcp_servers.other).toEqual({
			url: "https://other.example.test/mcp",
		});
		expect(config.mcp_servers.harnessforce).toBeDefined();
		// 転送口のCAを用意する。
		expect(existsSync(forwardPaths(m.home).caCert)).toBe(true);
	});

	it("does nothing on the second run", async () => {
		const m = machine();
		await m.migrate();
		const after = m.codexText();
		expect(await m.migrate()).toBe("skipped");
		expect(m.codexText()).toBe(after);
	});

	it("does not add the MCP server when the earlier login did not write it", async () => {
		const m = machine({
			codex: EARLIER.replace(
				'[mcp_servers.harnessforce]\nurl = "https://hf.example.test/mcp"\n\n',
				"",
			),
		});
		expect(await m.migrate()).toBe("migrated");
		expect((parse(m.codexText()) as Config).mcp_servers.harnessforce).toBe(
			undefined,
		);
	});

	it("does nothing on a machine whose config.toml has no Harnessforce items", async () => {
		const mine = '[otel]\nenvironment = "prod"\n';
		const m = machine({ codex: mine });
		expect(await m.migrate()).toBe("skipped");
		expect(m.codexText()).toBe(mine);
	});

	// `harnessforce config set send-content`は本文の区分だけを書く。以前のloginのexporterが無ければ置き換えない。
	it("does nothing when [otel] holds only the content settings", async () => {
		const mine =
			"[otel]\nlog_user_prompt = true\nlog_agent_responses = false\n";
		const m = machine({ codex: mine });
		expect(await m.migrate()).toBe("skipped");
		expect(m.codexText()).toBe(mine);
	});

	it("runs on the first command, and not before logout", async () => {
		const m = machine();
		const logout = await runCli(["logout"], {
			homeDir: m.home,
			fetch: async () => {
				throw new TypeError("fetch failed");
			},
		});
		expect(logout.code).not.toBe(0);
		expect(m.codexText()).toBe(EARLIER);
		await runCli(["status", "--json"], { homeDir: m.home });
		expect(m.codexText()).not.toContain("hf_ik_ws1_old");
	});

	it("does nothing on a machine that already chose the forwarder's port", async () => {
		const m = machine({ device: { format_version: 1, forward_port: 14318 } });
		expect(await m.migrate()).toBe("skipped");
		expect(m.codexText()).toBe(EARLIER);
	});

	it("does nothing when the destination cannot be read", async () => {
		const m = machine({ env: { HARNESSFORCE_WORKSPACE_ID: "ws1" } });
		expect(await m.migrate()).toBe("skipped");
		expect(m.codexText()).toBe(EARLIER);
	});
});
