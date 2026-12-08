import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { migrateDeviceSettings } from "../../src/allow/migrate.js";
import {
	codexMigrationNotice,
	migrateCodexConfig,
} from "../../src/allow/migrate-codex.js";
import { readDeviceSettings } from "../../src/config/device-settings.js";
import { forwardEligibility } from "../../src/forward/config.js";
import { forwardPaths } from "../../src/forward/store.js";
import { runCli } from "../support/cli.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前のloginがCodexへ書いた`[otel]`は、新しいCLIの最初の実行で
// 転送口へ向ける値に置き換わる。OSへの登録は作らない。

// biome-ignore lint/suspicious/noExplicitAny: parserが返す任意の形のtableを深く辿る。
type Config = Record<string, any>;

const INGEST = "https://ingest.example.test/base";
const OS = process.platform === "win32" ? "win32" : "linux";
// runCliはLinuxの端末として動かす。Windowsでは置き場所の権限をLinuxの方法で確かめられないため、commandを通す確かめは
// Linuxとmacで行い、移行そのものはどのOSでも上のtestで確かめる。
const itOnPosix = it.skipIf(process.platform === "win32");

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

[hooks]
SessionStart = [ { hooks = [ { type = "command", command = "harnessforce hook session-start", timeout = 10 } ] } ]

[mcp_servers.harnessforce]
url = "https://hf.example.test/mcp"

[mcp_servers.other]
url = "https://other.example.test/mcp"
`;

function machine(
	options: {
		codex?: string;
		device?: object;
		env?: object;
		isPortFree?: (port: number) => Promise<boolean>;
	} = {},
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
	const migrate = async () => {
		// どのcommandでも、`config.json`の移行が先に走る（src/main.ts）。
		await migrateDeviceSettings({}, home);
		return migrateCodexConfig({
			env: {},
			homeDir: home,
			// 転送口の置き場所の権限は、実際のOSの方法で確かめる。
			platform: OS,
			now: () => new Date("2026-12-08T00:00:00Z"),
			isPortFree: options.isPortFree ?? (async () => true),
			context: { platform: "linux", env: {}, homeDir: home },
		});
	};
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

	itOnPosix("runs on the first command, and not before logout", async () => {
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

	it("records the destination so the forwarder starts after the update", async () => {
		const m = machine();
		await m.migrate();
		expect(m.device()).toMatchObject({
			url: "https://hf.example.test",
			ingest_endpoint: INGEST,
			workspace_id: "ws1",
		});
		expect(forwardEligibility(await readDeviceSettings(m.home))).toEqual({
			kind: "ok",
			port: m.device().forward_port,
		});
	});

	it("writes the metrics exporter, the refresh interval and the CA of the forwarder", async () => {
		const m = machine();
		await m.migrate();
		const otel = (parse(m.codexText()) as Config).otel;
		const port = m.device().forward_port as number;
		const caCert = forwardPaths(m.home).caCert;
		for (const [key, signal] of [
			["exporter", "logs"],
			["trace_exporter", "traces"],
			["metrics_exporter", "metrics"],
		] as const)
			expect(otel[key]["otlp-http"]).toMatchObject({
				endpoint: `https://127.0.0.1:${port}/v1/${signal}`,
				tls: { "ca-certificate": caCert },
			});
		expect(otel.headers_helper_refresh_interval_ms).toBe(60000);
	});

	it("replaces only [otel], and leaves the hooks and the MCP server to the next login", async () => {
		const m = machine();
		await m.migrate();
		const after = parse(m.codexText()) as Config;
		const before = parse(EARLIER) as Config;
		expect(after.hooks).toEqual(before.hooks);
		expect(after.mcp_servers).toEqual(before.mcp_servers);
	});

	it("replaces an exporter with a plaintext key and no helper", async () => {
		const m = machine({
			codex: EARLIER.replace(
				'headers_helper = "harnessforce otel-headers --agent codex"\n',
				"",
			),
		});
		expect(await m.migrate()).toBe("migrated");
		expect(m.codexText()).not.toContain("hf_ik_ws1_old");
		expect((parse(m.codexText()) as Config).otel.headers_helper).toMatch(
			/otel-headers --local$/,
		);
	});

	it("does nothing on a machine that does not send Codex", async () => {
		const m = machine({
			device: {
				format_version: 1,
				agents: ["claude_code"],
				legacy_defaults: ["agents"],
			},
		});
		expect(await m.migrate()).toBe("skipped");
		expect(m.codexText()).toBe(EARLIER);
	});

	it("records the port on the next run when an earlier run stopped after writing config.toml", async () => {
		const m = machine();
		await m.migrate();
		const migrated = m.codexText();
		const { forward_port: _port, ...stopped } = m.device();
		writeFileSync(
			join(m.home, ".harnessforce", "config.json"),
			JSON.stringify(stopped),
		);
		expect(await m.migrate()).toBe("migrated");
		expect(Number.isInteger(m.device().forward_port)).toBe(true);
		expect(m.codexText()).toBe(migrated);
	});

	itOnPosix("says so once at the next Codex session start", async () => {
		const m = machine();
		await runCli(["status", "--json"], { homeDir: m.home });
		const start = () =>
			runCli(["hook", "session-start"], {
				homeDir: m.home,
				hookTmpDir: join(m.home, "tmp"),
				readStdin: async () =>
					Buffer.from(
						JSON.stringify({
							session_id: "s1",
							cwd: m.home,
							hook_event_name: "SessionStart",
							source: "startup",
						}),
					),
			});
		const notice = codexMigrationNotice(
			{ hadRetiredHelper: true, hadPlaintextKey: true },
			join(m.home, ".codex", "config.toml"),
		);
		const first = await start();
		expect(first.out).toContain(notice);
		const second = await start();
		expect(second.out).not.toContain("now sends through the local forwarder");
	});

	it("says what happens to running sessions and to the key from what it replaced", () => {
		const path = "/home/u/.codex/config.toml";
		const helperOnly = codexMigrationNotice(
			{ hadRetiredHelper: true, hadPlaintextKey: false },
			path,
		);
		expect(helperOnly).toContain("stop sending when they next refresh");
		expect(helperOnly).not.toContain("ingest key");
		const keyOnly = codexMigrationNotice(
			{ hadRetiredHelper: false, hadPlaintextKey: true },
			path,
		);
		expect(keyOnly).toContain("keep sending as before until they end");
		expect(keyOnly).toContain(
			`The ingest key an earlier login wrote into ${path}`,
		);
	});

	it("keeps the forwarder's port when it finishes a move that stopped before recording it", async () => {
		// 既定の番号が使われていて、1回目は別の番号を選ぶ。
		const m = machine({ isPortFree: async (port) => port !== 14318 });
		await m.migrate();
		const first = m.device().forward_port as number;
		expect(first).not.toBe(14318);
		const { forward_port: _port, ...stopped } = m.device();
		writeFileSync(
			join(m.home, ".harnessforce", "config.json"),
			JSON.stringify(stopped),
		);
		await m.migrate();
		expect(m.device().forward_port).toBe(first);
		expect(
			(parse(m.codexText()) as Config).otel.exporter["otlp-http"].endpoint,
		).toBe(`https://127.0.0.1:${first}/v1/logs`);
	});

	it("keeps an exporter the user pointed at their own collector", async () => {
		const mine = "https://collector.example.test/v1/metrics";
		const m = machine({
			codex: `${EARLIER}
[otel.metrics_exporter.otlp-http]
endpoint = "${mine}"
protocol = "binary"
`.replace(/\[mcp_servers\.other\][\s\S]*?\n\n/, ""),
		});
		expect(await m.migrate()).toBe("migrated");
		const otel = (parse(m.codexText()) as Config).otel;
		expect(otel.metrics_exporter["otlp-http"].endpoint).toBe(mine);
		expect(otel.exporter["otlp-http"].endpoint).toMatch(
			/^https:\/\/127\.0\.0\.1:/,
		);
	});
});
