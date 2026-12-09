import { createHash } from "node:crypto";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import type { AssignedRepository } from "../import/read-api.js";
import { ensureDir, readJsonFile, writeJsonFile } from "../insights/store.js";
import { forgetAssignedRequests } from "../link/records.js";

// client-collection-control.md「許可の正本と同意」「写しの鮮度」: `GET /api/v1/repositories`の一覧の、端末の写し。
// Workspaceごとに1つのfileを持つ。

// 写しの形の版。知っている版より大きい写しは使わず、許可していないものとして扱う。
export const COPY_FORMAT_VERSION = 1;

const HOUR_MS = 60 * 60 * 1000;
// 「写しの鮮度」: 取得から1時間を過ぎた写しは背景で取得し直し、7日を過ぎた写しは使わない。
export const COPY_REFRESH_AFTER_MS = HOUR_MS;
export const COPY_EXPIRES_AFTER_MS = 7 * 24 * HOUR_MS;

// 一覧の1要素。deploy前のserverはProjectの欄を返さないため、持たないものとして扱う。
export type AllowedRepository = AssignedRepository;

export type AllowCopy = {
	workspaceId: string;
	fetchedAtMs: number;
	// 鍵は正規化した名前。現在の名前と別名を区別せずに持つ。
	repositories: ReadonlyMap<string, AllowedRepository>;
};

export const allowDir = (homeDir: string) =>
	join(homeDir, ".harnessforce", "allow");
const copiesDir = (homeDir: string) => join(allowDir(homeDir), "copies");

// Workspaceのidをfileの名前に使える形だけで使う。それ以外はhashにして、directoryの外を指させない。
const FILE_SAFE = /^[A-Za-z0-9_-]{1,128}$/;
const fileNameOf = (workspaceId: string) =>
	FILE_SAFE.test(workspaceId)
		? `${workspaceId}.json`
		: `h-${createHash("sha256").update(workspaceId).digest("hex")}.json`;

const copyPath = (homeDir: string, workspaceId: string) =>
	join(copiesDir(homeDir), fileNameOf(workspaceId));

function parseRepository(value: unknown): AllowedRepository | undefined {
	if (!isObject(value) || typeof value.repository !== "string")
		return undefined;
	const { project_id: projectId, project_key: projectKey } = value;
	return {
		repository: value.repository,
		...(typeof projectId === "string" ? { projectId } : {}),
		...(typeof projectKey === "string" ? { projectKey } : {}),
	};
}

function parseCopy(value: unknown): AllowCopy | undefined {
	if (!isObject(value)) return undefined;
	const { workspace_id: workspaceId, fetched_at: fetchedAt } = value;
	if (value.format_version !== COPY_FORMAT_VERSION) return undefined;
	if (typeof workspaceId !== "string" || typeof fetchedAt !== "string")
		return undefined;
	const fetchedAtMs = Date.parse(fetchedAt);
	if (Number.isNaN(fetchedAtMs) || !Array.isArray(value.repositories))
		return undefined;
	const repositories = new Map<string, AllowedRepository>();
	for (const item of value.repositories) {
		const repository = parseRepository(item);
		if (!repository) return undefined;
		repositories.set(repository.repository, repository);
	}
	return { workspaceId, fetchedAtMs, repositories };
}

// 無い、読めない、形の違う、形の版を知らない写しはundefined。
export async function readCopy(
	homeDir: string,
	workspaceId: string,
): Promise<AllowCopy | undefined> {
	const copy = parseCopy(await readJsonFile(copyPath(homeDir, workspaceId)));
	return copy?.workspaceId === workspaceId ? copy : undefined;
}

// ingestが利用者用のkeyを401で拒否したWorkspaceの印。一覧の取得はApiTokenで通りうるため、印が無いと背景の更新が
// 写しを戻し、失効したkeyで送り続ける。`harnessforce login`が新しいkeyを保存するまで、写しを書かせない。
const rejectedDir = (homeDir: string) => join(allowDir(homeDir), "rejected");
const rejectedPath = (homeDir: string, workspaceId: string) =>
	join(rejectedDir(homeDir), fileNameOf(workspaceId));

export const isKeyRejected = (homeDir: string, workspaceId: string) =>
	stat(rejectedPath(homeDir, workspaceId)).then(
		() => true,
		() => false,
	);

/** ingestの401: 写しを消し、loginまで取得し直させない（client-collection-control.md「写しの鮮度」）。 */
export async function rejectCopy(
	homeDir: string,
	workspaceId: string,
): Promise<void> {
	await ensureDir(allowDir(homeDir));
	await ensureDir(rejectedDir(homeDir));
	await writeFile(rejectedPath(homeDir, workspaceId), "", { mode: 0o600 });
	await deleteCopy(homeDir, workspaceId);
}

/** `harnessforce login`が新しいkeyを保存した後に呼ぶ。 */
export const acceptCopies = (homeDir: string, workspaceId: string) =>
	rm(rejectedPath(homeDir, workspaceId), { force: true });

export async function writeCopy(
	homeDir: string,
	workspaceId: string,
	repositories: readonly AllowedRepository[],
	fetchedAtMs: number,
): Promise<void> {
	if (await isKeyRejected(homeDir, workspaceId)) return;
	await ensureDir(allowDir(homeDir));
	await ensureDir(copiesDir(homeDir));
	await writeJsonFile(copyPath(homeDir, workspaceId), {
		format_version: COPY_FORMAT_VERSION,
		workspace_id: workspaceId,
		fetched_at: new Date(fetchedAtMs).toISOString(),
		repositories: repositories.map((item) => ({
			repository: item.repository,
			...(item.projectId === undefined ? {} : { project_id: item.projectId }),
			...(item.projectKey === undefined
				? {}
				: { project_key: item.projectKey }),
		})),
	});
	// 「serverのAPI」: 写しに割り当てが現れたrepositoryの、送った依頼のidを消す。失敗しても写しは書けている。
	await forgetAssignedRequests(
		homeDir,
		workspaceId,
		new Set(repositories.map((item) => item.repository)),
	).catch(() => undefined);
}

export const deleteCopy = (homeDir: string, workspaceId: string) =>
	rm(copyPath(homeDir, workspaceId), { force: true });

// correlation.md「harnessforce logout」: すべてのWorkspaceの写しを消す。
export const deleteAllCopies = (homeDir: string) =>
	rm(copiesDir(homeDir), { recursive: true, force: true });

// 写しのあるWorkspaceのid。形の版を知らない写しも、Workspaceを読めれば含める（その写しは使えないものとして判定する）。
export async function listCopyWorkspaces(homeDir: string): Promise<string[]> {
	const names = await readdir(copiesDir(homeDir)).catch(() => []);
	const ids = await Promise.all(
		names
			.filter((name) => name.endsWith(".json"))
			.map(async (name) => {
				const value = await readJsonFile(join(copiesDir(homeDir), name));
				return isObject(value) && typeof value.workspace_id === "string"
					? value.workspace_id
					: undefined;
			}),
	);
	return ids.filter((id): id is string => id !== undefined).sort();
}

// 取得から7日を過ぎた写しは使わない。端末の時計が戻って取得時刻が未来になった写しは、過ぎていないものとして扱う。
export const isCopyExpired = (copy: AllowCopy, nowMs: number) =>
	nowMs - copy.fetchedAtMs > COPY_EXPIRES_AFTER_MS;

export const isCopyDueForRefresh = (copy: AllowCopy, nowMs: number) =>
	nowMs - copy.fetchedAtMs > COPY_REFRESH_AFTER_MS;
