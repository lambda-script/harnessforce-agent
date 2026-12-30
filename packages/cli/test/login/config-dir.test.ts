import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { mergeDeviceConfig } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import {
	fakeBrowser,
	makeHome,
	runLogin,
	startCredentialsServer,
} from "./harness.js";

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

// client-collection-control.md「config directoryごとの設定」: `harnessforce login --agent <agent> --config-dir <dir>`。

const readDevice = (home: string) =>
	JSON.parse(
		readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
	) as Record<string, unknown>;

async function loginIn(home: string, argv: string[], selectsAgents = true) {
	const server = await startCredentialsServer();
	return runLogin(argv, {
		homeDir: home,
		defaultUrl: server.base,
		keychain: fakeKeychain().keychain,
		openBrowser: fakeBrowser().open,
		selectsAgents,
	});
}

describe("harnessforce login --agent --config-dir", () => {
	it("writes only that agent's settings into the directory and records the directory's preset", async () => {
		const home = makeHome();
		const dir = join(home.home, "work-codex");
		const result = await loginIn(home.home, [
			"--agent",
			"codex",
			"--config-dir",
			dir,
			"--preset",
			"metadata",
		]);
		expect(result.code, result.err).toBe(0);
		expect(readFileSync(join(dir, "config.toml"), "utf8")).toContain(
			"log_user_prompt = false",
		);
		// 渡したagentの設定だけを書く。
		expect(existsSync(join(home.home, ".codex", "config.toml"))).toBe(false);
		expect(home.read()).toBeUndefined();
		// 端末の構成は変えず、directoryのscopeだけを足す。
		expect(readDevice(home.home)).toMatchObject({
			preset: "team",
			send_content: true,
			scopes: {
				[dir]: {
					preset: "metadata",
					preset_version: 2,
					send_content: false,
					send_recordings: false,
					session_context: "minimal",
					require_link: true,
					omit_config_and_usage: false,
				},
			},
		});
	});

	it("keeps the directory's preset when a later login of the directory omits --preset", async () => {
		const home = makeHome();
		const dir = join(home.home, "work-codex");
		const target = ["--agent", "codex", "--config-dir", dir];
		expect(
			(await loginIn(home.home, [...target, "--preset", "metadata"])).code,
		).toBe(0);
		const again = await loginIn(home.home, target);
		expect(again.code, again.err).toBe(0);
		expect(readDevice(home.home)).toMatchObject({
			scopes: { [dir]: { preset: "metadata", send_content: false } },
		});
	});

	it("does not widen the device: the team preset of a directory on a metadata machine sends no content", async () => {
		const home = makeHome();
		const dir = join(home.home, "work-claude");
		mergeDeviceConfig(home.home, {
			preset: "metadata",
			preset_version: 1,
			agents: ["claude_code", "codex"],
			send_content: false,
			mcp: false,
		});
		const result = await loginIn(
			home.home,
			["--agent", "claude_code", "--config-dir", dir, "--preset", "team"],
			false,
		);
		expect(result.code, result.err).toBe(0);
		const { env } = JSON.parse(
			readFileSync(join(dir, "settings.json"), "utf8"),
		) as { env: Record<string, string> };
		expect(env.OTEL_LOG_USER_PROMPTS).toBe("0");
		expect(readDevice(home.home)).toMatchObject({
			preset: "metadata",
			send_content: false,
		});
	});

	it("stops before logging in on a machine that has not chosen its preset", async () => {
		const home = makeHome();
		const dir = join(home.home, "work-codex");
		mergeDeviceConfig(home.home, { agents: ["codex"] });
		const result = await loginIn(
			home.home,
			["--agent", "codex", "--config-dir", dir, "--preset", "metadata"],
			false,
		);
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"Choose this machine's preset before logging in one agent",
		);
		expect(existsSync(join(dir, "config.toml"))).toBe(false);
		expect(readDevice(home.home)).not.toHaveProperty("scopes");
	});

	it("stops for an agent this machine does not send", async () => {
		const home = makeHome();
		mergeDeviceConfig(home.home, {
			preset: "team",
			preset_version: 1,
			agents: ["claude_code"],
			send_content: true,
			mcp: false,
		});
		const result = await loginIn(home.home, ["--agent", "codex"], false);
		expect(result.code).toBe(1);
		expect(result.err).toContain("This machine does not send this agent");
	});

	it.each([
		[["--config-dir", "/w/.codex"], '"--config-dir" needs "--agent"'],
		[
			["--agent", "codex", "--config-dir", "relative/.codex"],
			'"--config-dir" must be an absolute path',
		],
		[["--agent", "gemini"], '"--agent" must be claude_code or codex'],
		[
			["--agent", "codex", "--config-dir", "/w/.codex", "--send-content", "on"],
			'"--agent" cannot be used with "--send-content"',
		],
		[
			["--agent", "codex", "--connect-only"],
			'"--agent" cannot be used with "--connect-only"',
		],
		[
			["--agent", "codex", "--projects", "WEB"],
			'"--agent" cannot be used with "--projects"',
		],
		[
			["--agent", "codex", "--preset", "metadata"],
			'"--preset" with "--agent" needs "--config-dir"',
		],
	])("rejects %j", async (argv, message) => {
		const home = makeHome();
		const result = await runCli(["login", ...argv], { homeDir: home.home });
		expect(result.code).toBe(2);
		expect(result.err).toContain(message);
	});
});
