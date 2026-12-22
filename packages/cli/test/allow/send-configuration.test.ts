import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	dueLegacyNotice,
	legacyNotice,
	markLegacyNoticeShown,
} from "../../src/allow/legacy-notice.js";
import { readSendConfiguration } from "../../src/allow/send-configuration.js";

const homeWith = (config: object | string) => {
	const home = tempDir("hf-send-configuration-");
	mkdirSync(join(home, ".harnessforce"));
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		typeof config === "string" ? config : JSON.stringify(config),
	);
	return home;
};

// client-collection-control.md「metadataだけの構成」: registrationの送信の構成は、端末の選択から書く。
describe("readSendConfiguration", () => {
	it("says the content is sent when this machine sends content", async () => {
		const home = homeWith({ send_content: true, omit_config_and_usage: false });
		expect(await readSendConfiguration(home, "codex", {})).toEqual({
			otlp: { logs: true, traces: true, metrics: true },
			content: { prompts: true, model_and_tools: true },
			config_and_usage: true,
		});
	});

	it("says only metadata is sent on a machine that sends no content and omits the config and usage", async () => {
		const home = homeWith({ send_content: false, omit_config_and_usage: true });
		expect(await readSendConfiguration(home, "codex", {})).toEqual({
			otlp: { logs: true, traces: true, metrics: true },
			content: { prompts: false, model_and_tools: false },
			config_and_usage: false,
		});
	});

	// agent-coverage.md「Grok Build」: 本文を送る端末でも、Terminal UIのsessionはOTLPと本文を送らないと名乗る。
	it("says a Grok Build session sends no telemetry and no content", async () => {
		const home = homeWith({ send_content: true, omit_config_and_usage: false });
		expect(await readSendConfiguration(home, "grok_build", {})).toEqual({
			otlp: { logs: false, traces: false, metrics: false },
			content: { prompts: false, model_and_tools: false },
			config_and_usage: true,
		});
	});

	// agent-coverage.md「Claude CodeとCodexに対して持たない機能」: Antigravityはtokenと本文を持たない。
	it("says an Antigravity session sends no telemetry and no content", async () => {
		const home = homeWith({ send_content: true, omit_config_and_usage: false });
		expect(await readSendConfiguration(home, "antigravity", {})).toEqual({
			otlp: { logs: false, traces: false, metrics: false },
			content: { prompts: false, model_and_tools: false },
			config_and_usage: true,
		});
	});

	it("narrows the configuration by the scope of the session's config directory", async () => {
		const scoped = "/work/.codex";
		const home = homeWith({
			send_content: true,
			omit_config_and_usage: false,
			scopes: {
				// scopeの鍵は`login --config-dir`と同じく`resolve`した形。Windowsではdriveが付く。
				[resolve(scoped)]: { send_content: false, omit_config_and_usage: true },
			},
		});
		expect(
			await readSendConfiguration(home, "codex", { CODEX_HOME: scoped }),
		).toMatchObject({
			content: { prompts: false, model_and_tools: false },
			config_and_usage: false,
		});
		expect(await readSendConfiguration(home, "codex", {})).toMatchObject({
			content: { prompts: true, model_and_tools: true },
			config_and_usage: true,
		});
	});

	it("does not claim content or the config and usage when the choices cannot be read", async () => {
		const home = homeWith("{not json");
		expect(await readSendConfiguration(home, "codex", {})).toMatchObject({
			content: { prompts: false, model_and_tools: false },
			config_and_usage: false,
		});
	});
});

// client-collection-control.md「既存の端末の更新」: 選び直す手順は、示した場所ごとに1回だけ示す。
describe("legacy notice", () => {
	const legacyHome = (sendContent: boolean) =>
		homeWith({
			send_content: sendContent,
			legacy_defaults: ["send_content", "include_projects"],
		});

	it("is due until it is marked as shown, separately for status and the session start", async () => {
		const home = legacyHome(true);
		expect(await dueLegacyNotice(home, "status")).toBe(
			legacyNotice(true, true),
		);
		expect(await dueLegacyNotice(home, "status")).toBeDefined();
		await markLegacyNoticeShown(home, "status");
		expect(await dueLegacyNotice(home, "status")).toBeUndefined();
		expect(await dueLegacyNotice(home, "session_start")).toBeDefined();
		await markLegacyNoticeShown(home, "session_start");
		expect(await dueLegacyNotice(home, "session_start")).toBeUndefined();
	});

	it("says content is off on a machine where the user turned it off with an earlier CLI", async () => {
		const home = homeWith({
			send_content: false,
			legacy_defaults: ["include_projects"],
		});
		const notice = await dueLegacyNotice(home, "status");
		expect(notice).toContain("content off, and every Project");
	});

	it("is not due on a machine whose choices were made after this spec", async () => {
		const home = homeWith({ send_content: false, legacy_defaults: ["agents"] });
		expect(await dueLegacyNotice(home, "status")).toBeUndefined();
	});
});
