import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	updateDeviceSettings,
	withDeviceSettingsLock,
} from "../../src/config/device-settings.js";

// 端末の設定は、loginとhookが別のprocessから書く。読んでから書き終えるまでをlockで囲み、他が書いた値を古い内容で戻さない。

function machine() {
	const home = tempDir("hf-device-");
	const dir = join(home, ".harnessforce");
	mkdirSync(dir);
	const path = join(dir, "config.json");
	writeFileSync(path, JSON.stringify({ format_version: 1 }));
	const read = () => JSON.parse(readFileSync(path, "utf8"));
	return { home, path, lock: `${path}.lock`, read };
}

describe("updating config.json", () => {
	it("keeps every key when writers run at the same time", async () => {
		const m = machine();
		const keys = Array.from({ length: 8 }, (_, i) => `key_${i}`);
		await Promise.all(
			keys.map((key) =>
				updateDeviceSettings(m.home, (current) => ({
					...current,
					[key]: true,
				})),
			),
		);
		for (const key of keys) expect(m.read()[key]).toBe(true);
	});

	it("computes from what a writer holding the lock wrote", async () => {
		const m = machine();
		let release = () => {};
		const held = withDeviceSettingsLock(
			m.home,
			() =>
				new Promise<void>((resolve) => {
					release = () => {
						// loginが書き終える。
						writeFileSync(
							m.path,
							JSON.stringify({ format_version: 1, workspace_id: "ws-new" }),
						);
						resolve();
					};
				}),
		);
		await new Promise((resolve) => setTimeout(resolve, 30));
		const update = updateDeviceSettings(m.home, (current) => ({
			...current,
			legacy_notices_shown: ["session_start"],
		}));
		await new Promise((resolve) => setTimeout(resolve, 60));
		release();
		await held;
		expect(await update).toBe("ok");
		expect(m.read()).toEqual({
			format_version: 1,
			workspace_id: "ws-new",
			legacy_notices_shown: ["session_start"],
		});
	});

	it("writes nothing when another process keeps the lock", async () => {
		const m = machine();
		writeFileSync(m.lock, "");
		expect(
			await updateDeviceSettings(m.home, (current) => ({ ...current, x: 1 })),
		).toBe("writeFailed");
		expect(m.read()).toEqual({ format_version: 1 });
	});

	it("takes over a lock left by a process that was killed", async () => {
		const m = machine();
		writeFileSync(m.lock, "");
		const old = new Date(Date.now() - 60_000);
		utimesSync(m.lock, old, old);
		expect(
			await updateDeviceSettings(m.home, (current) => ({ ...current, x: 1 })),
		).toBe("ok");
		expect(m.read().x).toBe(1);
	});
});
