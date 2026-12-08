import { readFile } from "node:fs/promises";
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

/**
 * 今の値からupdateが返した値へ書き換える。知らない鍵を消さないよう、updateは受け取った値を広げて返す
 * （client-collection-control.md「設定のfileの形」）。updateがundefinedを返せば書かない。書くときは形の版を必ず持たせる。
 */
export async function updateDeviceSettings(
	homeDir: string,
	update: (
		current: Readonly<Record<string, unknown>>,
	) => Record<string, unknown> | undefined,
): Promise<DeviceSettingsWrite> {
	const path = deviceSettingsPath(homeDir);
	// 読んでから書くまでの間に他のprocess（loginとhook）が書いた値を、古い内容で戻さない。書く直前に読み直し、
	// 変わっていれば今の内容から求め直す。
	for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt += 1) {
		const read = await rawContent(path);
		const settings = await readDeviceSettings(homeDir);
		if (settings.kind === "unreadable") return "unreadable";
		const next = update(settings.value);
		if (next === undefined) return "ok";
		if ((await rawContent(path)) !== read) continue;
		try {
			await ensureDir(dirname(path));
			await writeJsonFile(path, withFormatVersion(next));
			return "ok";
		} catch {
			return "writeFailed";
		}
	}
	return "writeFailed";
}

const UPDATE_ATTEMPTS = 3;

const rawContent = (path: string): Promise<string | null> =>
	readFile(path, "utf8").catch(() => null);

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
