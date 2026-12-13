import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	EGRESS_SCENARIOS,
	type EgressScenario,
} from "@harnessforce/test-support/egress/scenarios";
import { describe, expect, it } from "vitest";
import { CONTEXT, type EgressDevice, egressDevice } from "./device.js";

// client-collection-control.md「config directoryごとの設定」: 同じ端末の2つのconfig directoryが、それぞれの構成で送る。
// 端末はteamを選び、`harnessforce login --agent <agent> --config-dir <dir> --preset metadata`で1つのdirectoryだけを狭める。
// metadataは`harnessforce link`したrepositoryだけを送るため、紐付けていないrepositoryのsessionはそのdirectoryからは何も出ない。
function teamScenario(): EgressScenario {
	const found = EGRESS_SCENARIOS.find((scenario) => scenario.name === "team");
	if (found === undefined) throw new Error("the team scenario is missing");
	return found;
}
const TEAM = teamScenario();

async function scopedDevice(agent: "claude_code" | "codex", dirName: string) {
	const device = await egressDevice(TEAM);
	const configDir = join(device.home, dirName);
	mkdirSync(configDir, { recursive: true });
	const login = await device.run([
		"login",
		"--agent",
		agent,
		"--config-dir",
		configDir,
		"--preset",
		"metadata",
	]);
	expect(login.code, login.err).toBe(0);
	return { device, configDir, before: device.hf.allIngestRequests().length };
}

const newIngestPaths = (device: EgressDevice, before: number) =>
	device.hf
		.allIngestRequests()
		.slice(before)
		.map((request) => request.path);

describe("egress of two config directories with different presets", () => {
	it("sends from the Codex hooks of each CODEX_HOME according to its own preset", async () => {
		const { device, configDir, before } = await scopedDevice(
			"codex",
			"work-codex",
		);
		const config = readFileSync(join(configDir, "config.toml"), "utf8");
		expect(config).toContain("log_user_prompt = false");
		expect(device.readHome(".codex", "config.toml")).toContain(
			"log_user_prompt = true",
		);
		expect(
			JSON.parse(device.readHome(".harnessforce", "config.json")),
		).toMatchObject({
			preset: "team",
			send_content: true,
			scopes: {
				[configDir]: {
					preset: "metadata",
					send_content: false,
					require_link: true,
				},
			},
		});

		const start = (sessionId: string, env: Record<string, string>) =>
			device.run(["hook", "session-start"], {
				stdin: {
					session_id: sessionId,
					cwd: device.sessionCwd,
					source: "startup",
					hook_event_name: "SessionStart",
				},
				env,
			});

		expect((await start("egress-scoped", { CODEX_HOME: configDir })).code).toBe(
			0,
		);
		expect(newIngestPaths(device, before)).toEqual([]);

		expect((await start("egress-device", {})).code).toBe(0);
		const sent = newIngestPaths(device, before);
		expect(sent).toContain("/v1/sessions");
		const sessionIds = device.hf
			.ingestRequests(CONTEXT.workspaceId)
			.filter((request) => request.path === "/v1/sessions")
			.map((request) => request.body);
		expect(sessionIds.join("\n")).toContain("egress-device");
		expect(sessionIds.join("\n")).not.toContain("egress-scoped");
	});

	it("gives the Claude Code helper and hook a key only for the CLAUDE_CONFIG_DIR whose preset sends", async () => {
		const { device, configDir } = await scopedDevice(
			"claude_code",
			"work-claude",
		);
		const key = device.hf.ingestKey(CONTEXT.workspaceId);
		const { env: scopedEnv } = JSON.parse(
			readFileSync(join(configDir, "settings.json"), "utf8"),
		) as { env: Record<string, string> };
		expect(scopedEnv.OTEL_LOG_USER_PROMPTS).toBe("0");
		const { env: deviceEnv } = JSON.parse(
			device.readHome(".claude", "settings.json"),
		) as { env: Record<string, string> };
		expect(deviceEnv.OTEL_LOG_USER_PROMPTS).toBe("1");

		const allow = (sessionId: string, env: Record<string, string>) =>
			device.run(
				[
					"allow",
					"--agent",
					"claude_code",
					"--session-start",
					"--session-id",
					sessionId,
					"--cwd",
					device.sessionCwd,
				],
				{ env },
			);

		const scoped = await allow("egress-claude-scoped", {
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(scoped.code).toBe(6);
		expect(scoped.out).not.toContain(key);
		const helper = await device.run(["otel-headers"], {
			env: { CLAUDE_CONFIG_DIR: configDir },
		});
		expect(helper.code).toBe(6);
		expect(helper.out).not.toContain(key);

		const sent = await allow("egress-claude-device", {});
		expect(sent.code).toBe(0);
		expect(JSON.parse(sent.out)).toMatchObject({
			authorization: `Bearer ${key}`,
		});
	});
});
