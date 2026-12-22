import { randomBytes } from "node:crypto";
import { link, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { ensureDir, writeJsonFile } from "../insights/store.js";

// correlation.md「端末の本文の送信の設定」とimprovement-loop.md「端末の設定」が使う端末の設定のfile。
export const deviceSettingsPath = (homeDir: string) =>
	join(homeDir, ".harnessforce", "config.json");

const isMissing = (error: unknown) =>
	(error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

export type DeviceSettings =
	{ kind: "ok"; value: Record<string, unknown> } | { kind: "unreadable" };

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

// 判定が送ると決めたsessionに本文を付けるか。`send_content`の無い端末は付けると読むが、構成を選んでいない端末は判定（`no_preset`）で
// 止まり、何も送らない。端末が実際に送るかを示すには`send-content.ts`を使う。真偽値でない値は、送らない指示を読み損ねて送らないよう読めないものとする。
export async function readSendContent(
	homeDir: string,
): Promise<boolean | "unreadable"> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable") return "unreadable";
	if (!("send_content" in settings.value)) return true;
	const sendContent = settings.value.send_content;
	return typeof sendContent === "boolean" ? sendContent : "unreadable";
}

// catch-layers.md「Weekly limit」: 利用枠の消費率は、選んでいない端末は送る。送らない指示を読み損ねて送らないよう、
// 読めないfileと真偽値でない値は送らない。
export async function readSendUsageLimits(homeDir: string): Promise<boolean> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable") return false;
	if (!("send_usage_limits" in settings.value)) return true;
	return settings.value.send_usage_limits === true;
}

// busy: 他のharnessforceのprocessが書いている間に、待てる上限を過ぎた。fileは壊れていない。
export type DeviceSettingsWrite = "ok" | "unreadable" | "writeFailed" | "busy";

// `config.json`を書く処理（loginと、hookを含む他のcommand）が持つlock。読んでから書き終えるまでを囲み、他のprocessが書いた値を
// 古い内容で戻さない。lockのfileには持ち主のpidとtokenを書く。持ち主のprocessが終わったlock（hookは時間切れで殺される）は
// すぐに引き取り、pidを確かめられないlockはSTALE_AFTER_MSで引き取る。lockは入れ子にできない: 持ったままupdateDeviceSettingsを
// 呼ぶと、自分を待って"busy"になる。
const LOCK_LIMIT_MS = 2_000;
const LOCK_POLL_MS = 20;
const STALE_AFTER_MS = 10_000;

const lockPathOf = (homeDir: string) => `${deviceSettingsPath(homeDir)}.lock`;

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: 他の利用者のprocessとして生きている。
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

async function isAbandoned(lock: string, content: string): Promise<boolean> {
	const info = await stat(lock).catch(() => undefined);
	if (info === undefined) return false;
	if (Date.now() - info.mtimeMs > STALE_AFTER_MS) return true;
	const pid = Number(content.split(":")[0]);
	return Number.isInteger(pid) && pid > 0 && !isProcessAlive(pid);
}

// 持ち主のいないlockを引き取る。別名へ移してから中身を確かめ、見たlockと違えば（その間に他のprocessが取り直した）元へ戻す。
async function takeOver(lock: string, seen: string, token: string) {
	const moved = `${lock}.${token}`;
	try {
		await rename(lock, moved);
	} catch {
		return;
	}
	const content = await readFile(moved, "utf8").catch(() => undefined);
	if (content !== seen) await link(moved, lock).catch(() => undefined);
	await rm(moved, { force: true }).catch(() => undefined);
}

async function release(lock: string, content: string): Promise<void> {
	// 自分のlockだけを消す。消せなくても書いた結果は変えない（Windowsでは閉じた直後のfileを消せないことがある）。
	if ((await readFile(lock, "utf8").catch(() => undefined)) !== content) return;
	await rm(lock, { force: true, maxRetries: 5, retryDelay: 20 }).catch(
		() => undefined,
	);
}

const isHeld = (error: unknown) => {
	const code = (error as NodeJS.ErrnoException).code;
	// Windowsでは、消しかけのfileを作ろうとするとEPERMになる。
	return (
		code === "EEXIST" || (process.platform === "win32" && code === "EPERM")
	);
};

/** `config.json.lock`を排他で取り、fnを実行して放す。上限までに取れなければ"busy"を返し、fnを実行しない。 */
export async function withDeviceSettingsLock<T>(
	homeDir: string,
	fn: () => Promise<T>,
): Promise<T | "busy"> {
	const lock = lockPathOf(homeDir);
	await ensureDir(dirname(lock));
	const token = randomBytes(8).toString("hex");
	const content = `${process.pid}:${token}`;
	const until = Date.now() + LOCK_LIMIT_MS;
	for (;;) {
		try {
			await writeFile(lock, content, { flag: "wx", mode: 0o600 });
			break;
		} catch (error) {
			if (!isHeld(error)) throw error;
			const seen = await readFile(lock, "utf8").catch(() => undefined);
			if (seen !== undefined && (await isAbandoned(lock, seen))) {
				await takeOver(lock, seen, token);
				continue;
			}
			if (Date.now() >= until) return "busy";
			await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
		}
	}
	try {
		return await fn();
	} finally {
		await release(lock, content);
	}
}

/**
 * 今の値からupdateが返した値へ書き換える。知らない鍵を消さないよう、updateは受け取った値を広げて返す
 * （client-collection-control.md「設定のfileの形」）。updateがundefinedを返せば書かない。書くときは形の版を必ず持たせる。
 * 読んでから書き終えるまでを`config.json`のlockで囲む。lockを取れなければ"busy"を返し、何も書かない。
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
	return result;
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

export const writeSendRecordings = (
	homeDir: string,
	sendRecordings: boolean,
): Promise<DeviceSettingsWrite> =>
	updateDeviceSettings(homeDir, (current) => ({
		...current,
		send_recordings: sendRecordings,
	}));
