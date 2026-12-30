import { createHash } from "node:crypto";
import { open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { ensureDir, readJsonFile, writeJsonFile } from "../insights/store.js";
import { SESSION_AGENTS, type SessionAgent } from "./choices.js";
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
const MAX_HELD_ITEMS = 1_000;

export type Attribution = {
	workspaceId: string;
	project: { id?: string; key?: string };
	repository: string;
};

/** 保留した作業の証拠。作業位置のbranchと、commitのSHA。 */
export type HeldEvidence =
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

export type SessionKey = { agent: SessionAgent; sessionId: string };

export type SessionAttribution = SessionKey & {
	// sessionの開始の時刻（ISO 8601、UTC）。保留から送る登録の`started_at`になる。
	startedAt: string;
	attribution: Attribution | undefined;
	// 最初に保留した時刻。期限はここから数える。保留が無ければundefined。
	heldSince: string | undefined;
	held: HeldRepository[];
	// この端末が、開始の登録とは別にこのsessionの登録を送った、または`harnessforce session start`で登録したWorkspace
	// （session-scope.md「別のWorkspace」）。同じWorkspaceへ登録を重ねて送らない。後の登録がIssueを上書きするためである。
	registered: string[];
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
		!(SESSION_AGENTS as readonly unknown[]).includes(agent) ||
		typeof sessionId !== "string" ||
		typeof startedAt !== "string" ||
		Number.isNaN(Date.parse(startedAt))
	)
		return undefined;
	const held = Array.isArray(value.held)
		? value.held.flatMap((item) => parseHeld(item) ?? [])
		: [];
	const heldSince = optionalString(value.held_since);
	const registered = Array.isArray(value.registered_workspaces)
		? value.registered_workspaces.filter(
				(item): item is string => typeof item === "string",
			)
		: [];
	// 保留は、期限を数える時刻を持たなければ使えない。
	if (
		held.length > 0 &&
		(heldSince === undefined || Number.isNaN(Date.parse(heldSince)))
	)
		return undefined;
	return {
		agent: agent as SessionAgent,
		sessionId,
		startedAt,
		attribution: parseAttribution(value.attribution),
		heldSince: held.length > 0 ? heldSince : undefined,
		held,
		registered,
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
	...(record.registered.length === 0
		? {}
		: { registered_workspaces: record.registered }),
});

/** 記録が無い、形が違う、形の版を知らない場合はundefined。 */
export const readSessionAttribution = async (
	homeDir: string,
	key: SessionKey,
): Promise<SessionAttribution | undefined> =>
	parseRecord(await readJsonFile(attributionPath(homeDir, key)));

// 記録の書き換えの排他。hookは並んで走るため、読んでから書くまでの間に別のprocessが書いた値を上書きしない。
// hookを待たせないよう、短く待って取れなければ書き換えを諦める（次のhookが当て直す）。
const LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_MS = 20;
// 更新時刻からこれを過ぎたlockは、終わらなかったprocessが残したものとみなす。
const STALE_LOCK_MS = 10_000;

const isAlreadyExists = (error: unknown) =>
	(error as NodeJS.ErrnoException | undefined)?.code === "EEXIST";

async function withLock<T>(homeDir: string, fn: () => Promise<T>): Promise<T> {
	await ensureDir(allowDir(homeDir));
	await ensureDir(attributionDir(homeDir));
	const path = join(attributionDir(homeDir), ".lock");
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			const handle = await open(path, "wx", 0o600);
			await handle.close();
			break;
		} catch (error) {
			if (!isAlreadyExists(error)) throw error;
		}
		const current = await stat(path).catch(() => undefined);
		if (current && Date.now() - current.mtimeMs > STALE_LOCK_MS)
			await rm(path, { force: true });
		if (Date.now() >= deadline)
			throw new Error("the attribution records are busy");
		await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
	}
	try {
		return await fn();
	} finally {
		await rm(path, { force: true });
	}
}

const isSameRecord = (
	a: SessionAttribution | undefined,
	b: SessionAttribution | undefined,
) => JSON.stringify(a && serialize(a)) === JSON.stringify(b && serialize(b));

/**
 * 記録を、排他の中で読み直した今の値に対して書き換える。updateがundefinedを返すか、帰属先も保留も無くなればfileを消す。
 * 変わらなければ書かない。
 */
async function updateRecord(
	homeDir: string,
	key: SessionKey,
	update: (
		current: SessionAttribution | undefined,
	) => SessionAttribution | undefined,
): Promise<void> {
	await withLock(homeDir, async () => {
		const current = await readSessionAttribution(homeDir, key);
		const next = update(current);
		const isEmpty =
			next === undefined ||
			(next.attribution === undefined &&
				next.held.length === 0 &&
				next.registered.length === 0);
		const path = attributionPath(homeDir, key);
		if (isEmpty) {
			if (current !== undefined) await rm(path, { force: true });
			return;
		}
		if (!isSameRecord(current, next))
			await writeJsonFile(path, serialize(next));
	});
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
	const { result } = decision;
	if (!isStartHoldReason(result)) return;
	const now = new Date(nowMs).toISOString();
	await updateRecord(homeDir, key, (current) =>
		current
			? current
			: {
					...key,
					startedAt: now,
					attribution: undefined,
					heldSince: now,
					held: [
						{
							// GitHubでないremoteの名前は判定に使えないため、gitの外と同じく持たない。
							repository:
								result === "unidentified" ? undefined : decision.repository,
							reason: result,
							includesStart: true,
							evidence: [],
						},
					],
					registered: [],
				},
	);
}

/**
 * 帰属先の記録が無いsessionに、名指しで決めた帰属先を記録する。一度決めた帰属先は変えない（session-scope.md「帰属先」）。
 */
export async function recordAttribution(
	homeDir: string,
	key: SessionKey,
	attribution: Attribution,
	nowMs: number,
): Promise<void> {
	await updateRecord(homeDir, key, (current) =>
		current?.attribution
			? current
			: {
					...key,
					startedAt: current?.startedAt ?? new Date(nowMs).toISOString(),
					heldSince: current?.heldSince,
					held: current?.held ?? [],
					registered: current?.registered ?? [],
					attribution,
				},
	);
}

const newRecord = (key: SessionKey, startedAt: string): SessionAttribution => ({
	...key,
	startedAt,
	attribution: undefined,
	heldSince: undefined,
	held: [],
	registered: [],
});

/**
 * 作業の証拠から決めた帰属先を記録する（session-scope.md「帰属先」の2）。帰属先がすでにあれば変えない。gitの外で始めたsessionの
 * 開始の情報の保留は、帰属先のrepositoryで登録を送るため外す（同「端末での保留」）。
 */
export async function recordAttributionFromWork(
	homeDir: string,
	key: SessionKey,
	attribution: Attribution,
	startedAt: string,
): Promise<void> {
	await updateRecord(homeDir, key, (current) => {
		const base = current ?? newRecord(key, startedAt);
		if (base.attribution) return base;
		const held = base.held.filter((entry) => entry.repository !== undefined);
		return {
			...base,
			attribution,
			held,
			heldSince: held.length === 0 ? undefined : base.heldSince,
		};
	});
}

/** このsessionの登録をWorkspaceへ送ったことを記録する。 */
export async function recordRegisteredWorkspace(
	homeDir: string,
	key: SessionKey,
	workspaceId: string,
	nowMs: number,
): Promise<void> {
	await updateRecord(homeDir, key, (current) => {
		const base = current ?? newRecord(key, new Date(nowMs).toISOString());
		return base.registered.includes(workspaceId)
			? base
			: { ...base, registered: [...base.registered, workspaceId] };
	});
}

const evidenceKey = (evidence: HeldEvidence) =>
	evidence.kind === "location"
		? JSON.stringify(["location", evidence.branch])
		: JSON.stringify(["commit", evidence.sha]);

/**
 * 判定が保留の理由のrepositoryの作業の証拠を保留する（session-scope.md「端末での保留」）。同じ証拠は重ねない。期限は最初に保留した
 * 時点から数えるため、すでに保留があれば変えない。
 */
export async function holdWork(
	homeDir: string,
	key: SessionKey,
	work: { repository: string; reason: HoldReason; evidence: HeldEvidence[] },
	startedAt: string,
	nowMs: number,
): Promise<void> {
	if (work.evidence.length === 0) return;
	await updateRecord(homeDir, key, (current) => {
		const base = current ?? newRecord(key, startedAt);
		const existing = base.held.find(
			(entry) => entry.repository === work.repository,
		);
		const known = new Set(existing?.evidence.map(evidenceKey) ?? []);
		// forkは、当て直しでupstreamを読まないため、割り当ての無い結果になる。理由はforkのまま示す（outcomeOfと同じ）。
		const reason =
			existing?.reason === "fork_of_assigned" && work.reason === "not_assigned"
				? existing.reason
				: work.reason;
		const added = work.evidence.filter((evidence) => {
			const evidenceId = evidenceKey(evidence);
			if (known.has(evidenceId)) return false;
			known.add(evidenceId);
			return true;
		});
		if (added.length === 0) return base;
		const held = existing
			? base.held.map((entry) =>
					entry === existing
						? { ...entry, reason, evidence: [...entry.evidence, ...added] }
						: entry,
				)
			: [
					...base.held,
					{
						repository: work.repository,
						reason: work.reason,
						includesStart: false,
						evidence: added,
					},
				];
		return {
			...base,
			held,
			heldSince: base.heldSince ?? new Date(nowMs).toISOString(),
		};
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

const itemsOf = (record: SessionAttribution) =>
	record.held.reduce((sum, held) => sum + heldItemCount(held), 0);

const heldSinceMs = (record: SessionAttribution) =>
	Date.parse(record.heldSince ?? "");

const isExpired = (record: SessionAttribution, nowMs: number) =>
	record.held.length > 0 && nowMs - heldSinceMs(record) >= HOLD_KEEP_MS;

// 帰属先だけを持つ記録を残す期間。開始の判定の記録（records.ts）と同じく、再開できるsessionの間は残す。
const ATTRIBUTION_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** 判定を当て直した結果、`send`になった保留。送る口へ渡す。 */
export type ReleasedHold = SessionKey & {
	startedAt: string;
	held: HeldRepository & { repository: string };
	decision: Decision & { result: "send"; workspaceId: string };
};

/**
 * 保留から`send`になったものを送る口。送れたらtrueを返し、保留から外す。falseなら保留に残し、次の当て直しで送り直す。
 * 送る中身（登録、作業位置、commit）は、作業の証拠を観測するhookと同じ関数で作る。
 * 口はlockの外で、lockの外で読んだ記録に対して呼ばれる。並ぶ当て直しが同じ保留を2回渡すこと、送った後に保留から外す書き込みが
 * lockを取れず次の当て直しで同じものを渡すことがある。実装は送り先で`session_id`とcommitのSHAに対して冪等に送ること。
 * 外す書き込みは、lockの中で読み直したentryから送ったevidenceだけを外す。口を呼んだ後に同じentryへ足されたevidenceは保留に残る。
 */
export type ReleaseHeld = (released: ReleasedHold) => Promise<boolean>;

export type ReapplyResult = {
	// 送る口が送れた保留の件数と、そのrepository。
	sent: { repository: string; items: number }[];
	// 期限か上限で捨てた件数。
	discarded: number;
};

export type ReapplyDeps = {
	decideFor: (agent: SessionAgent, repository: string) => Decision;
	// 開始の判定が`send`だったsession。その帰属先は開始の判定で決まっており、保留から決め直さない。
	isCountedAtStart: (key: SessionKey) => Promise<boolean>;
	release: ReleaseHeld;
};

const isSendDecision = (
	decision: Decision,
): decision is Decision & { result: "send"; workspaceId: string } =>
	decision.result === "send" && decision.workspaceId !== undefined;

type Outcome =
	| {
			kind: "released";
			attribution: Attribution | undefined;
			// 送った証拠。送った後に同じentryへ足された証拠は、保留に残す。
			evidence: HeldEvidence[];
	  }
	| { kind: "reason"; reason: HoldReason }
	| { kind: "discard" }
	| { kind: "keep" };

const heldKey = (held: HeldRepository) =>
	JSON.stringify([held.repository ?? null, held.includesStart]);

// 今の判定から、1つの保留をどうするかを決める。
async function outcomeOf(
	record: SessionAttribution,
	entry: HeldRepository,
	deps: ReapplyDeps,
	sent: ReapplyResult["sent"],
): Promise<Outcome> {
	const { repository } = entry;
	// gitの外で始めたsessionの開始の情報は、作業の証拠を観測したhookが帰属先を決めた時点で送る。当て直しでは変わらない。
	if (repository === undefined) return { kind: "keep" };
	const decision = deps.decideFor(record.agent, repository);
	if (isSendDecision(decision)) {
		const isSent = await deps
			.release({
				agent: record.agent,
				sessionId: record.sessionId,
				startedAt: record.startedAt,
				held: { ...entry, repository },
				decision,
			})
			.catch(() => false);
		if (!isSent) return { kind: "keep" };
		sent.push({ repository, items: heldItemCount(entry) });
		return {
			kind: "released",
			attribution: attributionOf(decision),
			evidence: entry.evidence,
		};
	}
	// 利用者がこの端末で外したrepositoryの作業は、送らないと選んだものとして捨てる。
	if (decision.result === "excluded") return { kind: "discard" };
	// forkは、当て直しでupstreamを読まないため、割り当ての無い結果になる。理由はforkのまま示す。
	if (decision.result === "not_assigned" && entry.reason === "fork_of_assigned")
		return { kind: "keep" };
	if (isHoldReason(decision.result))
		return { kind: "reason", reason: decision.result };
	// login を外した、agentを選び直しているなど、一時的に送る構成を持たない間も、期限までは保留に残す。
	return { kind: "keep" };
}

async function reapplySession(
	homeDir: string,
	record: SessionAttribution,
	deps: ReapplyDeps,
	sent: ReapplyResult["sent"],
): Promise<void> {
	const outcomes = new Map<string, Outcome>();
	for (const entry of record.held)
		outcomes.set(heldKey(entry), await outcomeOf(record, entry, deps, sent));
	if ([...outcomes.values()].every((outcome) => outcome.kind === "keep"))
		return;
	const isCountedAtStart = await deps.isCountedAtStart(record);
	// 帰属先の無いsessionは、最初に作業の証拠を観測した同意済みのrepository（保留の並びの先頭）が帰属先になる。
	const released = [...outcomes.values()].find(
		(outcome) => outcome.kind === "released",
	);
	await updateRecord(homeDir, record, (current) => {
		if (current === undefined) return undefined;
		const held = current.held.flatMap((entry): HeldRepository[] => {
			const outcome = outcomes.get(heldKey(entry));
			if (outcome === undefined || outcome.kind === "keep") return [entry];
			if (outcome.kind === "reason")
				return [{ ...entry, reason: outcome.reason }];
			if (outcome.kind === "discard") return [];
			const sent = new Set(outcome.evidence.map(evidenceKey));
			const rest = entry.evidence.filter(
				(evidence) => !sent.has(evidenceKey(evidence)),
			);
			return rest.length === 0
				? []
				: [{ ...entry, includesStart: false, evidence: rest }];
		});
		return {
			...current,
			attribution:
				current.attribution ??
				(isCountedAtStart || released?.kind !== "released"
					? undefined
					: released.attribution),
			held,
			heldSince: held.length === 0 ? undefined : current.heldSince,
		};
	});
}

// 期限を過ぎた保留を捨て、上限を超えた分を最初に保留した時点の古いsessionから捨てる。残った、保留を持つ記録を返す。
async function discardOverdue(
	homeDir: string,
	records: readonly SessionAttribution[],
	nowMs: number,
): Promise<{ kept: SessionAttribution[]; discarded: number }> {
	let discarded = 0;
	const drop = async (record: SessionAttribution) => {
		await updateRecord(homeDir, record, (current) => {
			if (current === undefined) return undefined;
			discarded += itemsOf(current);
			return { ...current, held: [], heldSince: undefined };
		});
	};
	const fresh: SessionAttribution[] = [];
	for (const record of records) {
		if (record.held.length === 0) {
			// 帰属先だけを持つ記録は、再開できる期間を過ぎたら消す。
			if (nowMs - Date.parse(record.startedAt) >= ATTRIBUTION_KEEP_MS)
				await updateRecord(homeDir, record, (current) =>
					current && current.held.length === 0 ? undefined : current,
				);
			continue;
		}
		if (isExpired(record, nowMs)) await drop(record);
		else fresh.push(record);
	}
	// 新しい順に数え、上限を超えたsessionの保留を捨てる。
	const newestFirst = [...fresh].sort(
		(a, b) => heldSinceMs(b) - heldSinceMs(a),
	);
	const kept: SessionAttribution[] = [];
	let count = 0;
	for (const record of newestFirst) {
		count += itemsOf(record);
		if (count > MAX_HELD_ITEMS) await drop(record);
		else kept.push(record);
	}
	return { kept, discarded };
}

/**
 * 保留した作業に判定を当て直す（session-scope.md「端末での保留」）。`send`になったものを送る口へ渡し、利用者が外した
 * repositoryのもの、期限を過ぎたもの、上限を超えたものを捨てる。hookの実行、`harnessforce status`、
 * `harnessforce link`、許可の写しの更新が呼ぶ。
 */
export async function reapplyHolds(
	homeDir: string,
	deps: ReapplyDeps,
	nowMs: number,
): Promise<ReapplyResult> {
	const { kept, discarded } = await discardOverdue(
		homeDir,
		await listSessionAttributions(homeDir),
		nowMs,
	);
	const sent: ReapplyResult["sent"] = [];
	for (const record of kept)
		await reapplySession(homeDir, record, deps, sent).catch(() => undefined);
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
		const earliest = Math.min(...matching.map(heldSinceMs));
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
