import {
	type Destination,
	postItems,
	type SendOutcome,
	workspaceIdOfDestination,
} from "@harnessforce/agent-core/ingest";
import type { Fetch } from "@harnessforce/agent-core/types";
import type { SessionUsageSummary } from "@harnessforce/semconv";
import {
	listSessions,
	readRecord,
	readState,
	recordChangeOf,
	type UsageRecord,
	type UsageState,
	type UsageStore,
	writeSentLength,
} from "./store.js";
import { buildSummary } from "./summary.js";

type SendDeps = { fetch: Fetch; now: () => Date };

// `limit_hits`が公開済みの契約に入る前の受け口は、この項目を持つ要約を丸ごと200の`rejected`で拒む。
// 要約の他の項目を失わないよう、拒まれた要約だけをこの項目を除いて送り直す。
async function postSummaries(
	destination: Destination,
	summaries: readonly SessionUsageSummary[],
	fetchImpl: Fetch,
	timeoutMs?: () => number,
): Promise<SendOutcome> {
	const post = (items: readonly SessionUsageSummary[]) =>
		postItems(destination, "v1/session-usage", items, fetchImpl, timeoutMs?.());
	const outcome = await post(summaries);
	if (outcome.kind !== "accepted") return outcome;
	const resends = (outcome.rejected ?? []).flatMap(({ index, field }) => {
		const summary = summaries[index];
		if (field !== "limit_hits" || !summary) return [];
		const { limit_hits: _, ...rest } = summary;
		return [rest];
	});
	return resends.length === 0 ? outcome : post(resends);
}

// correlation.md「送る契機」のSessionEnd: このsessionの記録から要約を作り、deadlineMsまでに送る。
// 2xxを受けたら送った記録の長さを書く。それ以外では書かず、次のsessionの開始で送る。
export async function sendSessionUsage(
	store: UsageStore,
	destination: Destination,
	deadlineMs: number,
	deps: SendDeps,
): Promise<SendOutcome | undefined> {
	const state = await readState(store);
	if (!state || state.workspaceId !== workspaceIdOfDestination(destination))
		return undefined;
	const record = await readRecord(store);
	const summary = record
		? buildSummary(store.sessionId, record.lines, state)
		: undefined;
	if (!record || !summary) return undefined;
	const remainingMs = () => deadlineMs - deps.now().getTime();
	if (remainingMs() <= 0) return { kind: "failed", reason: "TimeoutError" };
	const outcome = await postSummaries(
		destination,
		[summary],
		deps.fetch,
		// AbortSignal.timeoutは0以上の整数だけを受け付け、deadlineはperformance.timeOriginの小数を含みうる。
		() => Math.max(0, Math.ceil(remainingMs())),
	);
	if (outcome.kind === "accepted")
		await writeSentLength(store, store.sessionId, state, record.length);
	return outcome;
}

// 同じ端末で動いている別のsessionの途中の要約を送らないため、記録の最後の変更からこの時間が経ったsessionだけを送る。
const PENDING_IDLE_MS = 10 * 60 * 1000;
const PENDING_PER_REQUEST = 20;

type Pending = { sessionId: string; state: UsageState; mtimeMs: number };
type Sent = Pending & { record: UsageRecord; summary: SessionUsageSummary };

// 利用者用のkeyでは、判定を通った印のある状態だけを送る。判定より前の版は、許可していないrepositoryのsessionにも
// 状態のfileを作っていた（client-collection-control.md「hookの送信」: 開始時に許可したsessionの分だけ送る）。
// Workspace用のkeyの端末は判定の対象外である。
async function pendingSessions(
	store: UsageStore,
	{
		workspaceId,
		requiresAllowed,
	}: { workspaceId: string; requiresAllowed: boolean },
	nowMs: number,
): Promise<Pending[]> {
	const pending: Pending[] = [];
	for (const sessionId of await listSessions(store)) {
		if (sessionId === store.sessionId) continue;
		const change = await recordChangeOf(store, sessionId);
		if (!change || nowMs - change.mtimeMs < PENDING_IDLE_MS) continue;
		const state = await readState(store, sessionId);
		if (requiresAllowed && state?.allowed !== true) continue;
		if (state?.workspaceId === workspaceId && change.size > state.sentLength)
			pending.push({ sessionId, state, mtimeMs: change.mtimeMs });
	}
	return pending.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

// correlation.md「送る契機」のSessionStart: 他のsessionの送れていない要約を、最後の変更の古い順に20件まで1つのrequestで送る。
// 2xxを受けたら、rejectedに含まれた要素も含めて送った長さを書く。schemaに違反した要素は送り直しても受け付けられず、
// 閲覧のみのWorkspaceでdropした要素も送り直さないためである。
export async function sendUnsentUsage(
	store: UsageStore,
	destination: Destination,
	deps: SendDeps,
): Promise<SendOutcome | undefined> {
	const workspaceId = workspaceIdOfDestination(destination);
	if (workspaceId === undefined) return undefined;
	const batch: Sent[] = [];
	for (const pending of await pendingSessions(
		store,
		{ workspaceId, requiresAllowed: destination.keyKind === "user" },
		deps.now().getTime(),
	)) {
		if (batch.length === PENDING_PER_REQUEST) break;
		const record = await readRecord(store, pending.sessionId);
		// 送った長さは最後の改行までであり、追記の途中の行だけが増えた記録は送り直さない。
		if (!record || record.length <= pending.state.sentLength) continue;
		const summary = buildSummary(
			pending.sessionId,
			record.lines,
			pending.state,
		);
		if (summary) batch.push({ ...pending, record, summary });
	}
	if (batch.length === 0) return undefined;
	const outcome = await postSummaries(
		destination,
		batch.map((sent) => sent.summary),
		deps.fetch,
	);
	if (outcome.kind === "accepted")
		await Promise.all(
			batch.map((sent) =>
				writeSentLength(store, sent.sessionId, sent.state, sent.record.length),
			),
		);
	return outcome;
}
