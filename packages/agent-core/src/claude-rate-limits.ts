import {
	mkdir,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { isToken, type TurnUsageLimit } from "@harnessforce/semconv";
import { isObject } from "./object.js";

// catch-layers.md「Weekly limit」: Claude Codeは窓ごとの消費率をstatusLineの入力だけに渡すため、`harnessforce status-line`が
// sessionごとのfileへ残し、turnを記録するhookが読む。

// statusLineの入力のrate_limitsの窓と、その長さ（分）。gatewayのspend_limitは利用枠の窓ではない。
const WINDOW_MINUTES = { five_hour: 300, seven_day: 10_080 } as const;
// 最も長い窓より古いfileは、どの窓もresetを過ぎている。
const KEEP_MS = 8 * 24 * 60 * 60 * 1000;
// session IDはfileの名前に使う。
const SESSION_ID = /^[A-Za-z0-9_-]+$/;

const directory = (homeDir: string) =>
	join(homeDir, ".harnessforce", "claude-rate-limits");
const isFileName = (sessionId: unknown): sessionId is string =>
	typeof sessionId === "string" &&
	SESSION_ID.test(sessionId) &&
	isToken(sessionId);

const isAhead = (limit: TurnUsageLimit, now: Date) =>
	Date.parse(limit.resets_at) > now.getTime();

function windowsOf(rateLimits: unknown, now: Date): TurnUsageLimit[] {
	if (!isObject(rateLimits)) return [];
	return Object.entries(WINDOW_MINUTES).flatMap(([name, minutes]) => {
		const window = rateLimits[name];
		if (!isObject(window)) return [];
		const { used_percentage: used, resets_at: resetsAt } = window;
		if (typeof used !== "number" || !(used >= 0 && used <= 100)) return [];
		// resets_atはUnix epochの秒。
		const reset = new Date(
			typeof resetsAt === "number" ? resetsAt * 1000 : Number.NaN,
		);
		if (Number.isNaN(reset.getTime()) || reset <= now) return [];
		return [
			{
				window_minutes: minutes,
				used_percent: used,
				resets_at: reset.toISOString(),
			},
		];
	});
}

async function removeOld(dir: string, now: Date): Promise<void> {
	for (const name of await readdir(dir)) {
		const path = join(dir, name);
		const { mtimeMs } = await stat(path);
		if (now.getTime() - mtimeMs > KEEP_MS) await rm(path, { force: true });
	}
}

/**
 * statusLineの入力から窓を読み、sessionのfileへ置き換えて書く。窓の無い入力（最初の応答より前、API keyのsession）は
 * 何も書かない。
 */
export async function saveClaudeRateLimits(
	homeDir: string,
	input: string,
	now: Date,
): Promise<void> {
	let value: unknown;
	try {
		value = JSON.parse(input);
	} catch {
		return;
	}
	if (!isObject(value) || !isFileName(value.session_id)) return;
	const windows = windowsOf(value.rate_limits, now);
	if (windows.length === 0) return;
	const dir = directory(homeDir);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await removeOld(dir, now);
	await writeFile(
		join(dir, `${value.session_id}.json`),
		JSON.stringify(windows),
		{ mode: 0o600 },
	);
}

/** sessionの、まだresetしていない窓。保存が無い、読めない場合は空。 */
export async function readClaudeRateLimits(
	homeDir: string,
	sessionId: string,
	now: Date,
): Promise<TurnUsageLimit[]> {
	if (!isFileName(sessionId)) return [];
	try {
		const saved: unknown = JSON.parse(
			await readFile(join(directory(homeDir), `${sessionId}.json`), "utf8"),
		);
		// このfileは`saveClaudeRateLimits`だけが書く。
		return (saved as TurnUsageLimit[]).filter((limit) => isAhead(limit, now));
	} catch {
		return [];
	}
}
