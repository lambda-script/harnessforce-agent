import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	configDirOf,
	scopedDeviceSettings,
	scopeOfPreset,
	sendContentOf,
} from "../../src/config/scopes.js";

// client-collection-control.md「config directoryごとの設定」: scopeは端末の設定を狭めるだけで、広げない。
const DIR = "/work/.codex";
const ok = (value: Record<string, unknown>) => ({ kind: "ok" as const, value });

describe("scopedDeviceSettings", () => {
	it("narrows the device settings by the scope of the directory", () => {
		const device = {
			preset: "team",
			send_content: true,
			require_link: false,
			omit_config_and_usage: false,
			session_context: "full",
			scopes: { [DIR]: scopeOfPreset("metadata") },
		};
		const scoped = scopedDeviceSettings(ok(device), DIR);
		expect(scoped).toMatchObject({
			kind: "ok",
			value: {
				preset: "team",
				send_content: false,
				require_link: true,
				omit_config_and_usage: false,
				session_context: "minimal",
			},
		});
		expect(sendContentOf(scoped)).toBe(false);
	});

	it("narrows send-recordings and never widens it", () => {
		const recordingsOf = (device: boolean, name: "metadata" | "team") => {
			const scoped = scopedDeviceSettings(
				ok({ send_recordings: device, scopes: { [DIR]: scopeOfPreset(name) } }),
				DIR,
			);
			return scoped.kind === "ok" && scoped.value.send_recordings;
		};
		expect(recordingsOf(true, "team")).toBe(true);
		expect(recordingsOf(true, "metadata")).toBe(false);
		expect(recordingsOf(false, "team")).toBe(false);
	});

	it("never widens the device settings", () => {
		const device = {
			preset: "metadata",
			send_content: false,
			require_link: true,
			omit_config_and_usage: true,
			session_context: "none",
			scopes: { [DIR]: scopeOfPreset("team") },
		};
		expect(scopedDeviceSettings(ok(device), DIR)).toMatchObject({
			kind: "ok",
			value: {
				send_content: false,
				require_link: true,
				omit_config_and_usage: true,
				session_context: "none",
			},
		});
	});

	it("keeps the device settings for a directory without a scope", () => {
		const settings = ok({ send_content: true, scopes: { [DIR]: {} } });
		expect(scopedDeviceSettings(settings, "/other/.codex")).toBe(settings);
		expect(sendContentOf(scopedDeviceSettings(settings, DIR))).toBe(true);
	});

	it("reads a scope it cannot read as unreadable, which sends nothing", () => {
		expect(
			scopedDeviceSettings(ok({ scopes: { [DIR]: "metadata" } }), DIR),
		).toEqual({ kind: "unreadable" });
		expect(scopedDeviceSettings(ok({ scopes: [] }), DIR)).toEqual({
			kind: "unreadable",
		});
		// 送らない側の値以外は、送らない側として読む。
		expect(
			scopedDeviceSettings(
				ok({
					send_content: true,
					require_link: false,
					scopes: { [DIR]: { send_content: "yes", require_link: "no" } },
				}),
				DIR,
			),
		).toMatchObject({
			kind: "ok",
			value: { send_content: false, require_link: true },
		});
	});
});

describe("configDirOf", () => {
	const home = "/home/u";
	it("takes CODEX_HOME and CLAUDE_CONFIG_DIR, or the default directories", () => {
		// Windowsでは`resolve`がdriveを付けるため、期待値も`resolve`で作る。
		expect(configDirOf("codex", { CODEX_HOME: "/w/.codex/" }, home)).toBe(
			resolve("/w/.codex"),
		);
		expect(configDirOf("codex", { CODEX_HOME: "rel" }, home)).toBe(
			resolve(home, ".codex"),
		);
		expect(
			configDirOf("claude_code", { CLAUDE_CONFIG_DIR: "/w/.claude" }, home),
		).toBe(resolve("/w/.claude"));
		expect(configDirOf("claude_code", {}, home)).toBe(resolve(home, ".claude"));
	});
});
