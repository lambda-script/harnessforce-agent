import { stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import { type Keychain, urlOriginAccount } from "../credentials/keychain.js";
import { resolveCliDestinations } from "../destinations.js";
import { listAssignedRepositories } from "../import/read-api.js";
import { ensureDir } from "../insights/store.js";
import { userSettingsPath } from "../shared/settings.js";
import { allowDir, deleteCopy, writeCopy } from "./copy.js";
import { pruneRecords } from "./records.js";
import { loggedInWorkspaceIds } from "./state.js";

// client-collection-control.md「写しの鮮度」: 許可の写しの取得。

export type RefreshDeps = {
	env: Env;
	homeDir: string;
	defaultUrl: string;
	keychain: Keychain;
	fetch: Fetch;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
};

// `unauthorized`は写しを消した。`failed`（通信の失敗、ApiTokenが無い、接続先を決められない）は最後の写しを残す。
export type RefreshOutcome = "ok" | "unauthorized" | "failed";

// ApiTokenは、`harnessforce login`が使った接続先のoriginへだけ送る。解決した接続先が違えば、固定したoriginを使う。
export async function readBaseOf(
	workspaceId: string,
	deps: Pick<RefreshDeps, "env" | "homeDir" | "defaultUrl" | "keychain">,
): Promise<URL | undefined> {
	const pinnedOrigin = await deps.keychain.get(urlOriginAccount(workspaceId));
	if (!pinnedOrigin) return undefined;
	const { readApiUrl } = await resolveCliDestinations(
		deps.env,
		userSettingsPath(deps.env, deps.homeDir),
		deps.defaultUrl,
		deps.homeDir,
	);
	const resolved = parseAllowedUrl(readApiUrl);
	return resolved?.origin === pinnedOrigin
		? resolved
		: parseAllowedUrl(pinnedOrigin);
}

async function refreshCopy(
	workspaceId: string,
	deps: RefreshDeps,
): Promise<RefreshOutcome> {
	try {
		if (!(await deps.keychain.isAvailable())) return "failed";
		const readBase = await readBaseOf(workspaceId, deps);
		if (!readBase) return "failed";
		const outcome = await createApiTokenSession({
			keychain: deps.keychain,
			workspaceId,
			readBase,
			fetch: deps.fetch,
			now: deps.now,
			sleep: deps.sleep,
			homeDir: deps.homeDir,
		}).withTokenOrFailure(
			(accessToken) =>
				listAssignedRepositories(readBase, accessToken, deps.fetch),
			(result) => result.kind === "unauthorized",
		);
		// 本人によるApiTokenの失効とMembershipの削除を区別できないため、401では写しを消して送らない。
		if (outcome.kind === "expired") {
			await deleteCopy(deps.homeDir, workspaceId);
			return "unauthorized";
		}
		if (outcome.kind !== "ok" || outcome.value.kind !== "ok") return "failed";
		await writeCopy(deps.homeDir, workspaceId, outcome.value.value, deps.now());
		return "ok";
	} catch {
		return "failed";
	}
}

export const refreshCopies = (
	workspaceIds: readonly string[],
	deps: RefreshDeps,
): Promise<RefreshOutcome[]> =>
	Promise.all(workspaceIds.map((id) => refreshCopy(id, deps)));

// 背景で起動される取得（`harnessforce allow --refresh`）。login済みのすべてのWorkspaceの写しを取得し、古い記録を消す。
export async function refreshAllCopies(deps: RefreshDeps): Promise<void> {
	const ids = await loggedInWorkspaceIds(deps.env, deps.homeDir);
	await refreshCopies(ids, deps);
	await pruneRecords(deps.homeDir, deps.now()).catch(() => undefined);
}

// 背景の取得を起動する間隔の下限。serverの障害やオフラインの間、hookのたびにprocessを起動しない。
const ATTEMPT_INTERVAL_MS = 5 * 60 * 1000;
const attemptPath = (homeDir: string) =>
	join(allowDir(homeDir), "refresh-attempt");

// 最後に背景の取得を起動した時刻。起動していなければundefined。
export async function readRefreshAttemptMs(
	homeDir: string,
): Promise<number | undefined> {
	return (await stat(attemptPath(homeDir)).catch(() => undefined))?.mtimeMs;
}

// 前の起動から間隔が空いていれば、起動の時刻を記録して真を返す。
export async function claimRefreshAttempt(
	homeDir: string,
	nowMs: number,
): Promise<boolean> {
	const path = attemptPath(homeDir);
	try {
		const last = await stat(path).catch(() => undefined);
		if (last && Math.abs(nowMs - last.mtimeMs) < ATTEMPT_INTERVAL_MS)
			return false;
		await ensureDir(allowDir(homeDir));
		await writeFile(path, "", { mode: 0o600 });
		await utimes(path, new Date(nowMs), new Date(nowMs));
		return true;
	} catch {
		return false;
	}
}
