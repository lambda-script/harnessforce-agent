import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { ensureDir, readJsonFile, writeJsonFile } from "../insights/store.js";
import { AGENTS, type Agent } from "./choices.js";
import { allowDir } from "./copy.js";
import type { Decision, DecisionResult } from "./decide.js";

// session-scope.md「帰属先」「端末での保留」: sessionごとの帰属先と、判定が後から`send`になりうる作業の保留を端末に持つ。
// 帰属先の無い保留と、保留から決まった帰属先だけをここに書く。開始時の判定が`send`のsessionの帰属先は、開始の判定の記録
// （records.ts）から読む。

/** 判定が後から`send`になりうる結果。この結果のrepositoryの作業は、捨てずに保留する。 */
export const HOLD_REASONS = [
	"workspace_ambiguous",
	"not_assigned",
	"assignment_requested",
	"not_consented",
	"not_linked",
	"fork_of_assigned",
	"copy_stale",
] as const satisfies readonly DecisionResult[];

export type HoldReason = (typeof HOLD_REASONS)[number];

// gitの外、remoteの無いrepositoryで始めたsessionは、開始の情報だけを保留する。作業位置とcommitはrepositoryを求められず保留しない。
type StartHoldReason = HoldReason | "unidentified";

export const isHoldReason = (result: DecisionResult): result is HoldReason =>
	(HOLD_REASONS as readonly string[]).includes(result);

const isStartHoldReason = (result: DecisionResult): result is StartHoldReason =>
	result === "unidentified" || isHoldReason(result);

/** 保留の期限。許可の写しを使える期限と同じ7日（session-scope.md「端末での保留」）。 */
export const HOLD_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** 端末全体で保留する件数の上限。超えたら最初に保留した時点の古いsessionの分から捨てる。 */
export const MAX_HELD_ITEMS = 1_000;

export type Attribution = {
	workspaceId: string;
	project: { id?: string; key?: string };
	repository: string;
};

/** 保留した作業の証拠。中身（作業位置とcommit）はhookがA2で足す。 */
type HeldEvidence =
	| { kind: "location"; branch: string; observedAt: string }
	| { kind: "commit"; sha: string; observedAt: string };

/** あるrepositoryについて保留したもの。repositoryが無いのは、gitの外で始めたsessionの開始の情報だけである。 */
type HeldRepository = {
	repository: string | undefined;
	reason: StartHoldReason;
	// sessionをこのrepositoryで始め、開始の情報を保留している。
	includesStart: boolean;
	evidence: HeldEvidence[];
};

export type SessionKey = { agent: Agent; sessionId: string };

export type SessionAttribution = SessionKey & {
	// sessionの開始の時刻（ISO 8601、UTC）。保留から送る登録の`started_at`になる。
	startedAt: string;
	attribution: Attribution | undefined;
	// 最初に保留した時刻。期限はここから数える。保留が無ければundefined。
	heldSince: string | undefined;
	held: HeldRepository[];
};

const FORMAT_VERSION = 1;

const attributionDir = (homeDir: string) =>
	join(allowDir(homeDir), "attribution");

// session IDは外から来る値のため、fileの名前にはhashを使う。
const attributionPath = (homeDir: string, { agent, sessionId }: SessionKey) =>
	join(
		attributionDir(homeDir),
		`${createHash("sha256").update(`${agent}\n${sessionId}`).digest("hex")}.json`,
	);

const optionalString = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

function parseEvidence(value: unknown): HeldEvidence | undefined {
	if (!isObject(value) || typeof value.observed_at !== "string")
		return undefined;
	const observedAt = value.observed_at;
	if (value.kind === "location" && typeof value.branch === "string")
		return { kind: "location", branch: value.branch, observedAt };
	if (value.kind === "commit" && typeof value.sha === "string")
		return { kind: "commit", sha: value.sha, observedAt };
	return undefined;
}

function parseHeld(value: unknown): HeldRepository | undefined {
	if (!isObject(value) || typeof value.reason !== "string") return undefined;
	const { reason } = value;
	if (!isStartHoldReason(reason as DecisionResult)) return undefined;
	const repository = optionalString(value.repository);
	const includesStart = value.includes_start === true;
	// repositoryの無い保留は、開始の情報だけを持つ。
	if (repository === undefined && (!includesStart || reason !== "unidentified"))
		return undefined;
	return {
		repository,
		reason: reason as StartHoldReason,
		includesStart,
		evidence: Array.isArray(value.evidence)
			? value.evidence.flatMap((item) => parseEvidence(item) ?? [])
			: [],
	};
}

function parseAttribution(value: unknown): Attribution | undefined {
	if (
		!isObject(value) ||
		typeof value.workspace_id !== "string" ||
		typeof value.repository !== "string"
	)
		return undefined;
	const id = optionalString(value.project_id);
	const key = optionalString(value.project_key);
	return {
		workspaceId: value.workspace_id,
		repository: value.repository,
		project: {
			...(id === undefined ? {} : { id }),
			...(key === undefined ? {} : { key }),
		},
	};
}

function parseRecord(value: unknown): SessionAttribution | undefined {
	if (!isObject(value) || value.format_version !== FORMAT_VERSION)
		return undefined;
	const { agent, session_id: sessionId, started_at: startedAt } = value;
	if (
		!(AGENTS as readonly unknown[]).includes(agent) ||
		typeof sessionId !== "string" ||
		typeof startedAt !== "string"
	)
		return undefined;
	return {
		agent: agent as Agent,
		sessionId,
		startedAt,
		attribution: parseAttribution(value.attribution),
		heldSince: optionalString(value.held_since),
		held: Array.isArray(value.held)
			? value.held.flatMap((item) => parseHeld(item) ?? [])
			: [],
	};
}

const serializeEvidence = (evidence: HeldEvidence) =>
	evidence.kind === "location"
		? {
				kind: "location",
				branch: evidence.branch,
				observed_at: evidence.observedAt,
			}
		: { kind: "commit", sha: evidence.sha, observed_at: evidence.observedAt };

const serialize = (record: SessionAttribution) => ({
	format_version: FORMAT_VERSION,
	agent: record.agent,
	session_id: record.sessionId,
	started_at: record.startedAt,
	...(record.attribution === undefined
		? {}
		: {
				attribution: {
					workspace_id: record.attribution.workspaceId,
					repository: record.attribution.repository,
					...(record.attribution.project.id === undefined
						? {}
						: { project_id: record.attribution.project.id }),
					...(record.attribution.project.key === undefined
						? {}
						: { project_key: record.attribution.project.key }),
				},
			}),
	...(record.heldSince === undefined ? {} : { held_since: record.heldSince }),
	held: record.held.map((held) => ({
		...(held.repository === undefined ? {} : { repository: held.repository }),
		reason: held.reason,
		includes_start: held.includesStart,
		evidence: held.evidence.map(serializeEvidence),
	})),
});

/** 記録が無い、形が違う、形の版を知らない場合はundefined。 */
export const readSessionAttribution = async (
	homeDir: string,
	key: SessionKey,
): Promise<SessionAttribution | undefined> =>
	parseRecord(await readJsonFile(attributionPath(homeDir, key)));

// 帰属先も保留も無くなった記録は、fileごと消す。
async function writeRecord(
	homeDir: string,
	record: SessionAttribution,
): Promise<void> {
	const path = attributionPath(homeDir, record);
	if (record.attribution === undefined && record.held.length === 0) {
		await rm(path, { force: true });
		return;
	}
	await ensureDir(allowDir(homeDir));
	await ensureDir(attributionDir(homeDir));
	await writeJsonFile(path, serialize(record));
}

export const attributionOf = (decision: Decision): Attribution | undefined =>
	decision.result === "send" &&
	decision.workspaceId !== undefined &&
	decision.repository !== undefined
		? {
				workspaceId: decision.workspaceId,
				project: { ...decision.project },
				repository: decision.repository,
			}
		: undefined;

/**
 * sessionの開始の判定を、帰属先か保留として記録する。開始の判定が`send`のsessionは、開始の判定の記録が帰属先を持つため書かない。
 * 保留の理由でない結果（`excluded`、login していない、選んでいないagentなど）は、利用者が送らないと選んだか、送る構成を
 * 持たない端末のため保留しない。すでに記録のあるsession（再開）は書き換えない。
 */
export async function holdSessionStart(
	homeDir: string,
	key: SessionKey,
	decision: Decision,
	nowMs: number,
): Promise<void> {
	if (!isStartHoldReason(decision.result)) return;
	if (await readSessionAttribution(homeDir, key)) return;
	const now = new Date(nowMs).toISOString();
	await writeRecord(homeDir, {
		...key,
		startedAt: now,
		attribution: undefined,
		heldSince: now,
		held: [
			{
				// GitHubでないremoteの名前は判定に使えないため、gitの外と同じく持たない。
				repository:
					decision.result === "unidentified" ? undefined : decision.repository,
				reason: decision.result,
				includesStart: true,
				evidence: [],
			},
		],
	});
}

/**
 * 保留から決まった帰属先、または帰属先の記録が無いsessionに名指しで決めた帰属先を記録する。一度決めた帰属先は変えない
 * （session-scope.md「帰属先」）。
 */
export async function recordAttribution(
	homeDir: string,
	key: SessionKey,
	attribution: Attribution,
	nowMs: number,
): Promise<void> {
	const recorded = await readSessionAttribution(homeDir, key);
	if (recorded?.attribution) return;
	await writeRecord(homeDir, {
		...key,
		startedAt: recorded?.startedAt ?? new Date(nowMs).toISOString(),
		heldSince: recorded?.heldSince,
		held: recorded?.held ?? [],
		attribution,
	});
}

async function listSessionAttributions(
	homeDir: string,
): Promise<SessionAttribution[]> {
	const names = await readdir(attributionDir(homeDir)).catch(() => []);
	const records = await Promise.all(
		names
			.filter((name) => name.endsWith(".json"))
			.map((name) => readJsonFile(join(attributionDir(homeDir), name))),
	);
	return records.flatMap((value) => parseRecord(value) ?? []);
}

/** 1つの保留の件数。開始の情報と、作業の証拠の1つずつを1件と数える。 */
const heldItemCount = (held: HeldRepository): number =>
	(held.includesStart ? 1 : 0) + held.evidence.length;

const isExpired = (record: SessionAttribution, nowMs: number) =>
	record.heldSince !== undefined &&
	nowMs - Date.parse(record.heldSince) >= HOLD_KEEP_MS;

/** 判定を当て直した結果、`send`になった保留。送る口へ渡す。 */
export type ReleasedHold = SessionKey & {
	startedAt: string;
	held: HeldRepository & { repository: string };
	decision: Decision & { result: "send"; workspaceId: string };
};

/**
 * 保留から`send`になったものを送る口。送れたらtrueを返し、保留から外す。falseなら保留に残し、次の当て直しで送り直す。
 * 送る中身（登録、作業位置、commit）は、作業の証拠を観測するhookと同じ関数で作る。
 */
export type ReleaseHeld = (released: ReleasedHold) => Promise<boolean>;

export type ReapplyResult = {
	// 送る口が送れた保留の件数と、そのrepository。
	sent: { repository: string; items: number }[];
	// 期限か上限で捨てた件数。
	discarded: number;
};

const isSendDecision = (
	decision: Decision,
): decision is Decision & { result: "send"; workspaceId: string } =>
	decision.result === "send" && decision.workspaceId !== undefined;

async function reapplySession(
	homeDir: string,
	record: SessionAttribution,
	decideFor: (agent: Agent, repository: string) => Decision,
	release: ReleaseHeld,
	sent: ReapplyResult["sent"],
): Promise<void> {
	let { attribution } = record;
	const held: HeldRepository[] = [];
	for (const entry of record.held) {
		const { repository } = entry;
		// gitの外で始めたsessionの開始の情報は、作業の証拠を観測したhookが帰属先を決めた時点で送る。当て直しでは変わらない。
		if (repository === undefined) {
			held.push(entry);
			continue;
		}
		const decision = decideFor(record.agent, repository);
		if (isSendDecision(decision)) {
			const isSent = await release({
				agent: record.agent,
				sessionId: record.sessionId,
				startedAt: record.startedAt,
				held: { ...entry, repository },
				decision,
			}).catch(() => false);
			if (isSent) {
				sent.push({ repository, items: heldItemCount(entry) });
				// 帰属先の無いsessionは、最初に作業の証拠を観測した同意済みのrepository（保留の並びの先頭）が帰属先になる。
				attribution ??= attributionOf(decision);
				continue;
			}
			held.push(entry);
			continue;
		}
		// 利用者が外した、login を外したなど、後から`send`にならない結果に変わった保留は捨てる。
		if (isHoldReason(decision.result))
			held.push({ ...entry, reason: decision.result });
	}
	await writeRecord(homeDir, {
		...record,
		attribution,
		held,
		heldSince: held.length === 0 ? undefined : record.heldSince,
	});
}

// 期限を過ぎた保留を捨て、上限を超えた分を最初に保留した時点の古いsessionから捨てる。残った記録を返す。
async function discardOverdue(
	homeDir: string,
	records: readonly SessionAttribution[],
	nowMs: number,
): Promise<{ kept: SessionAttribution[]; discarded: number }> {
	let discarded = 0;
	const drop = async (record: SessionAttribution) => {
		discarded += record.held.reduce((sum, h) => sum + heldItemCount(h), 0);
		await writeRecord(homeDir, {
			...record,
			held: [],
			heldSince: undefined,
		});
	};
	const withHolds = records.filter((record) => record.held.length > 0);
	const fresh: SessionAttribution[] = [];
	for (const record of withHolds)
		if (isExpired(record, nowMs)) await drop(record);
		else fresh.push(record);
	// 新しい順に数え、上限を超えたsessionの保留を捨てる。
	const newestFirst = [...fresh].sort(
		(a, b) => Date.parse(b.heldSince ?? "") - Date.parse(a.heldSince ?? ""),
	);
	const kept: SessionAttribution[] = [];
	let count = 0;
	for (const record of newestFirst) {
		count += record.held.reduce((sum, h) => sum + heldItemCount(h), 0);
		if (count > MAX_HELD_ITEMS) await drop(record);
		else kept.push(record);
	}
	return { kept, discarded };
}

/**
 * 保留した作業に判定を当て直す（session-scope.md「端末での保留」）。`send`になったものを送る口へ渡し、後から`send`に
 * ならない結果になったもの、期限を過ぎたもの、上限を超えたものを捨てる。hookの実行、`harnessforce status`、
 * `harnessforce link`、許可の写しの更新が呼ぶ。
 */
export async function reapplyHolds(
	homeDir: string,
	decideFor: (agent: Agent, repository: string) => Decision,
	release: ReleaseHeld,
	nowMs: number,
): Promise<ReapplyResult> {
	const { kept, discarded } = await discardOverdue(
		homeDir,
		await listSessionAttributions(homeDir),
		nowMs,
	);
	const sent: ReapplyResult["sent"] = [];
	for (const record of kept)
		await reapplySession(homeDir, record, decideFor, release, sent);
	return { sent, discarded };
}

export type HoldSummary = {
	reason: StartHoldReason;
	items: number;
	sessions: number;
	// この理由の保留のうち、最も早く期限を迎えるものの期限（ISO 8601、UTC）。
	expiresAt: string;
};

/** `harnessforce status`が示す、理由ごとの保留の件数。理由の並びはHOLD_REASONSの順で、開始の情報だけの保留を最後に置く。 */
export async function summarizeHolds(
	homeDir: string,
	nowMs: number,
): Promise<HoldSummary[]> {
	const records = (await listSessionAttributions(homeDir)).filter(
		(record) => record.held.length > 0 && !isExpired(record, nowMs),
	);
	const order: readonly StartHoldReason[] = [...HOLD_REASONS, "unidentified"];
	return order.flatMap((reason) => {
		const matching = records.filter((record) =>
			record.held.some((held) => held.reason === reason),
		);
		if (matching.length === 0) return [];
		const items = matching.reduce(
			(sum, record) =>
				sum +
				record.held
					.filter((held) => held.reason === reason)
					.reduce((inner, held) => inner + heldItemCount(held), 0),
			0,
		);
		const earliest = Math.min(
			...matching.map((record) => Date.parse(record.heldSince ?? "")),
		);
		return [
			{
				reason,
				items,
				sessions: matching.length,
				expiresAt: new Date(earliest + HOLD_KEEP_MS).toISOString(),
			},
		];
	});
}

/** あるrepositoryについて、まだ保留している件数。 */
export async function countHeldItems(
	homeDir: string,
	repository: string,
): Promise<number> {
	return (await listSessionAttributions(homeDir))
		.flatMap((record) => record.held)
		.filter((held) => held.repository === repository)
		.reduce((sum, held) => sum + heldItemCount(held), 0);
}
