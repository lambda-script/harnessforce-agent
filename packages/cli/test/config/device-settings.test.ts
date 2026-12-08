import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	updateDeviceSettings,
	withDeviceSettingsLock,
} from "../../src/config/device-settings.js";
import { DEVICE_SETTINGS_BUSY } from "../../src/shared/messages.js";
import { runCli } from "../support/cli.js";

// 端末の設定は、loginとhookが別のprocessから書く。読んでから書き終えるまでをlockで囲み、他が書いた値を古い内容で戻さない。

function machine() {
	const home = tempDir("hf-device-");
	const dir = join(home, ".harnessforce");
	mkdirSync(dir);
	const path = join(dir, "config.json");
	writeFileSync(path, JSON.stringify({ format_version: 1 }));
	const read = () => JSON.parse(readFileSync(path, "utf8"));
	return { home, dir, path, lock: `${path}.lock`, read };
}

// 終わったprocessのpid。
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid as number;

const until = async (condition: () => boolean) => {
	while (!condition()) await new Promise((resolve) => setTimeout(resolve, 5));
};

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

	it("waits for a writer holding the lock and computes from what it wrote", async () => {
		const m = machine();
		let release = () => {};
		const held = withDeviceSettingsLock(
			m.home,
			() =>
				new Promise<void>((resolve) => {
					release = () => {
						writeFileSync(
							m.path,
							JSON.stringify({ format_version: 1, workspace_id: "ws-new" }),
						);
						resolve();
					};
				}),
		);
		await until(() => existsSync(m.lock));
		let isDone = false;
		const update = updateDeviceSettings(m.home, (current) => ({
			...current,
			legacy_notices_shown: ["session_start"],
		})).finally(() => {
			isDone = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(isDone).toBe(false);
		release();
		await held;
		expect(await update).toBe("ok");
		expect(m.read()).toEqual({
			format_version: 1,
			workspace_id: "ws-new",
			legacy_notices_shown: ["session_start"],
		});
	});

	it("writes nothing and says busy while a live process keeps the lock", async () => {
		const m = machine();
		writeFileSync(m.lock, `${process.pid}:other`);
		expect(
			await updateDeviceSettings(m.home, (current) => ({ ...current, x: 1 })),
		).toBe("busy");
		expect(m.read()).toEqual({ format_version: 1 });
		// 他のprocessのlockは消さない。
		expect(readFileSync(m.lock, "utf8")).toBe(`${process.pid}:other`);
	});

	it("takes over at once a lock left by a process that was killed", async () => {
		const m = machine();
		writeFileSync(m.lock, `${deadPid()}:killed`);
		const startedAt = Date.now();
		expect(
			await updateDeviceSettings(m.home, (current) => ({ ...current, x: 1 })),
		).toBe("ok");
		expect(Date.now() - startedAt).toBeLessThan(1_000);
		expect(m.read().x).toBe(1);
		expect(existsSync(m.lock)).toBe(false);
	});

	it("takes over an old lock whose process cannot be told", async () => {
		const m = machine();
		writeFileSync(m.lock, "");
		const old = new Date(Date.now() - 60_000);
		utimesSync(m.lock, old, old);
		expect(
			await updateDeviceSettings(m.home, (current) => ({ ...current, x: 1 })),
		).toBe("ok");
	});

	it("tells the user to run the command again, not to fix the file, when it stays busy", async () => {
		const m = machine();
		writeFileSync(m.lock, `${process.pid}:other`);
		const result = await runCli(["config", "set", "require-link", "on"], {
			homeDir: m.home,
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain(DEVICE_SETTINGS_BUSY);
	});
});
