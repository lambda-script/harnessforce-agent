import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RepositoryRules } from "@harnessforce/semconv";
import { isObject } from "../object.js";

// catch-layers.md「L3」: 検出器の正規表現は端末に残し、送らない。
export type Detector = { rule: string; patterns: string[]; files?: string[] };

export type RulesState = {
	// 最後にagentを起動した入力のhash。同じ入力では起動し直さない。
	attempted_hash: string;
	// 検証を通った最後の規則。直近の起動が失敗しても残す。
	rules?: RepositoryRules;
	detectors?: Detector[];
};

// 設定のfileには書かない（correlation.md「端末に残るcommand」の`harnessforce rules build`）。
export const rulesStatePath = (homeDir: string, projectRoot: string) =>
	join(
		homeDir,
		".harnessforce",
		"rules",
		`${createHash("sha256").update(projectRoot).digest("hex")}.json`,
	);

export async function readRulesState(
	path: string,
): Promise<RulesState | undefined> {
	try {
		const value: unknown = JSON.parse(await readFile(path, "utf8"));
		return isObject(value) && typeof value.attempted_hash === "string"
			? (value as RulesState)
			: undefined;
	} catch {
		return undefined;
	}
}

export async function writeRulesState(
	path: string,
	state: RulesState,
): Promise<void> {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
	await rename(temporary, path);
}

// agentの起動の上限時間より長くする。止められたprocessのlockは、これを過ぎたら取り直す。
export const RULES_LOCK_STALE_MS = 15 * 60 * 1000;

/** 同じrepositoryで動いていればundefined。取れた場合は放す関数を返す。 */
export async function lockRules(
	statePath: string,
	now: Date,
): Promise<(() => Promise<void>) | undefined> {
	const lock = `${statePath}.lock`;
	await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
	const take = () =>
		writeFile(lock, "", { flag: "wx" }).then(
			() => true,
			() => false,
		);
	if (!(await take())) {
		const modified = await stat(lock).then(
			(stats) => stats.mtimeMs,
			() => undefined,
		);
		if (
			modified !== undefined &&
			now.getTime() - modified < RULES_LOCK_STALE_MS
		)
			return undefined;
		await rm(lock, { force: true });
		if (!(await take())) return undefined;
	}
	return () => rm(lock, { force: true });
}
