import { open, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { ensureDir, writeJsonFile } from "../insights/store.js";

// correlation.md「端末の本文の送信の設定」とimprovement-loop.md「端末の設定」が使う端末の設定のfile。
export const deviceSettingsPath = (homeDir: string) =>
	join(homeDir, ".harnessforce", "config.json");

const isMissing = (error: unknown) =>
	(error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

export type DeviceSettings =
	| { kind: "ok"; value: Record<string, unknown> }
	| { kind: "unreadable" };

// client-collection-control.md「設定のfileの形」: `config.json`の形の版。この版で、送信を決める鍵と宛先の鍵を足した。
const CONFIG_FORMAT_VERSION = 1;

// fileが無ければ空のobject。読めない、JSONのobjectでないfileはunreadable。
export async function readDeviceSettings(
	homeDir: string,
): Promise<DeviceSettings> {
	let text: string;
	try {
		text = await readFile(deviceSettingsPath(homeDir), "utf8");
	} catch (error) {
		return isMissing(error)
			? { kind: "ok", value: {} }
			: { kind: "unreadable" };
	}
	try {
		const value: unknown = JSON.parse(text);
		return isObject(value) ? { kind: "ok", value } : { kind: "unreadable" };
	} catch {
		return { kind: "unreadable" };
	}
}

// 一度も選んでいない端末（fileか`send_content`が無い）は送る。真偽値でない値は、送らない指示を読み損ねて送らないよう読めないものとする。
export async function readSendContent(
	homeDir: string,
): Promise<boolean | "unreadable"> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable") return "unreadable";
	if (!("send_content" in settings.value)) return true;
	const sendContent = settings.value.send_content;
	return typeof sendContent === "boolean" ? sendContent : "unreadable";
}

export type DeviceSettingsWrite = "ok" | "unreadable" | "writeFailed";

// `config.json`を書く処理（loginと、hookを含む他のcommand）が持つlock。読んでから書き終えるまでを囲み、他のprocessが書いた値を
// 古い内容で戻さない。持ったprocessが殺された場合に残るfileは、STALE_AFTER_MSで捨てる。
const LOCK_LIMIT_MS = 2_000;
const LOCK_POLL_MS = 20;
const STALE_AFTER_MS = 10_000;

/** `config.json.lock`を排他で取り、fnを実行して放す。上限までに取れなければ"busy"を返し、fnを実行しない。 */
export async function withDeviceSettingsLock<T>(
	homeDir: string,
	fn: () => Promise<T>,
): Promise<T | "busy"> {
	const lock = `${deviceSettingsPath(homeDir)}.lock`;
	await ensureDir(dirname(lock));
	const until = Date.now() + LOCK_LIMIT_MS;
	for (;;) {
		try {
			await (await open(lock, "wx", 0o600)).close();
			break;
		} catch {
			const info = await stat(lock).catch(() => undefined);
			if (info && Date.now() - info.mtimeMs > STALE_AFTER_MS)
				await rm(lock, { force: true });
			if (Date.now() >= until) return "busy";
			await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
		}
	}
	try {
		return await fn();
	} finally {
		await rm(lock, { force: true });
	}
}

/**
 * 今の値からupdateが返した値へ書き換える。知らない鍵を消さないよう、updateは受け取った値を広げて返す
 * （client-collection-control.md「設定のfileの形」）。updateがundefinedを返せば書かない。書くときは形の版を必ず持たせる。
 * 読んでから書き終えるまでを`config.json`のlockで囲む。lockを取れなければ書けなかったものとする。
 */
export async function updateDeviceSettings(
	homeDir: string,
	update: (
		current: Readonly<Record<string, unknown>>,
	) => Record<string, unknown> | undefined,
): Promise<DeviceSettingsWrite> {
	const result = await withDeviceSettingsLock(
		homeDir,
		async (): Promise<DeviceSettingsWrite> => {
			const settings = await readDeviceSettings(homeDir);
			if (settings.kind === "unreadable") return "unreadable";
			const next = update(settings.value);
			if (next === undefined) return "ok";
			const path = deviceSettingsPath(homeDir);
			try {
				await writeJsonFile(path, withFormatVersion(next));
				return "ok";
			} catch {
				return "writeFailed";
			}
		},
	).catch(() => "writeFailed" as const);
	return result === "busy" ? "writeFailed" : result;
}

// 新しい版のCLIが書いた、より大きい形の版は下げない。
export function withFormatVersion(
	value: Record<string, unknown>,
): Record<string, unknown> {
	const current = value.format_version;
	const isNewer =
		typeof current === "number" &&
		Number.isInteger(current) &&
		current > CONFIG_FORMAT_VERSION;
	return isNewer ? value : { ...value, format_version: CONFIG_FORMAT_VERSION };
}

// 他の鍵は残して`send_content`だけを書き換える。
export const writeSendContent = (
	homeDir: string,
	sendContent: boolean,
): Promise<DeviceSettingsWrite> =>
	updateDeviceSettings(homeDir, (current) => ({
		...current,
		send_content: sendContent,
	}));
