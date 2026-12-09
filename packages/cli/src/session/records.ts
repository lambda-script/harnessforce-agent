import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { ensureDir, readJsonFile, writeJsonFile } from "../insights/store.js";

// client-collection-control.md「CLIで記録する」: `forbidden`、`conflict`、候補を示したことを、`agent_session_id`ごとに
// 端末へ記録する。record-sessionの規則（`conflict`の後に呼び直さない、1回だけ聞く）を、skillを読めないagentでも守るためである。

// 記録した`start`の結果。同じ`agent_session_id`の次の`start`は、serverへ送らずにこれを返す。
type RefusedStart = "forbidden" | "conflict";

export type SessionRecord = {
	refusedStart: RefusedStart | undefined;
	isAsked: boolean;
};

const EMPTY: SessionRecord = { refusedStart: undefined, isAsked: false };

const recordsDir = (homeDir: string) =>
	join(homeDir, ".harnessforce", "sessions");

// agentのsession IDは利用者の端末の外から来る値でありうるため、fileの名前にはhashだけを使う。
const recordPath = (homeDir: string, agentSessionId: string) =>
	join(
		recordsDir(homeDir),
		`${createHash("sha256").update(agentSessionId).digest("hex")}.json`,
	);

const isRefusedStart = (value: unknown): value is RefusedStart =>
	value === "forbidden" || value === "conflict";

// 無い、読めない記録は、何も記録していないものとして読む。
export async function readSessionRecord(
	homeDir: string,
	agentSessionId: string,
): Promise<SessionRecord> {
	const value = await readJsonFile(recordPath(homeDir, agentSessionId));
	if (!isObject(value)) return EMPTY;
	return {
		refusedStart: isRefusedStart(value.start) ? value.start : undefined,
		isAsked: value.asked === true,
	};
}

// 書けなくてもcommandの結果は変えない。次の呼び出しがserverへ送り、同じ結果を受けるだけである。
export async function updateSessionRecord(
	homeDir: string,
	agentSessionId: string,
	change: Partial<SessionRecord>,
): Promise<void> {
	const current = await readSessionRecord(homeDir, agentSessionId);
	const next = { ...current, ...change };
	await ensureDir(recordsDir(homeDir));
	await writeJsonFile(recordPath(homeDir, agentSessionId), {
		...(next.refusedStart === undefined ? {} : { start: next.refusedStart }),
		...(next.isAsked ? { asked: true } : {}),
	});
}

// 登録したSessionの`session_id`から、登録を送ったWorkspaceを引く。`complete`が同じWorkspaceへ送るためである。
const startedPath = (homeDir: string, sessionId: string) =>
	join(
		recordsDir(homeDir),
		`started-${createHash("sha256").update(sessionId).digest("hex")}.json`,
	);

export async function recordStartedWorkspace(
	homeDir: string,
	sessionId: string,
	workspaceId: string,
): Promise<void> {
	await ensureDir(recordsDir(homeDir));
	await writeJsonFile(startedPath(homeDir, sessionId), {
		workspace_id: workspaceId,
	});
}

export async function readStartedWorkspace(
	homeDir: string,
	sessionId: string,
): Promise<string | undefined> {
	const value = await readJsonFile(startedPath(homeDir, sessionId));
	return isObject(value) && typeof value.workspace_id === "string"
		? value.workspace_id
		: undefined;
}

// `harnessforce allow`の記録と同じく30日で消す。agentのsessionが30日続くことは想定しない。
const RECORD_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export async function pruneSessionRecords(
	homeDir: string,
	nowMs: number,
): Promise<void> {
	const dir = recordsDir(homeDir);
	const names = await readdir(dir).catch(() => []);
	await Promise.all(
		names.map(async (name) => {
			const path = join(dir, name);
			const info = await stat(path).catch(() => undefined);
			if (info && nowMs - info.mtimeMs > RECORD_KEEP_MS)
				await rm(path, { force: true }).catch(() => undefined);
		}),
	);
}
