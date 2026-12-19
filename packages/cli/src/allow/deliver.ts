import {
	type KeyedDestination as Destination,
	postItem,
	postItems,
	type SendOutcome,
} from "@harnessforce/agent-core/ingest";
import {
	type FirstObservation,
	type LocationAgent,
	locationElements,
	pendingWork,
	readLocationState,
	updateLocationState,
	withHandled,
} from "@harnessforce/agent-core/work-location";
import type {
	SessionRegistration,
	WorkCommit,
	WorkLocationPair,
} from "@harnessforce/semconv";
import { resolveUserDestination } from "../credentials/user-destination.js";
import {
	type Attribution,
	attributionOf,
	type HeldEvidence,
	holdWork,
	isHoldReason,
	type ReleaseHeld,
	readSessionAttribution,
	recordAttributionFromWork,
	recordRegisteredWorkspace,
	type SessionKey,
} from "./attribution.js";
import { rejectCopy } from "./copy.js";
import type { Decision } from "./decide.js";
import type { AllowDeps } from "./engine.js";
import { readSessionDecision } from "./records.js";
import { decideRepository, readAllowState } from "./state.js";

// session-scope.md「作業の証拠」「別のWorkspace」「端末での保留」: sessionの作業位置とcommitを、repositoryごとの判定のWorkspaceへ、
// そのWorkspaceの利用者用のkeyで送る。Claude Codeのhook（`harnessforce allow --work-state`）とCodexのhookが同じ関数を使う。

export type DeliverDeps = Pick<
	AllowDeps,
	"env" | "homeDir" | "keychain" | "fetch" | "now" | "managedFile"
> & { isClientUnsupported: boolean };

// keychainの解錠の確認を待ってhookを止めない（session-start.tsのCodexの開始と同じ上限）。
const KEYCHAIN_READ_TIMEOUT_MS = 1_000;

async function destinationOf(
	deps: DeliverDeps,
	workspaceId: string,
): Promise<Destination | undefined> {
	const resolved = await resolveUserDestination(
		{ ...deps, keychain: deps.keychain.withTimeout(KEYCHAIN_READ_TIMEOUT_MS) },
		workspaceId,
	).catch(() => undefined);
	return resolved?.kind === "ok" ? resolved.destination : undefined;
}

/**
 * 登録だけのSession（session-scope.md「別のWorkspace」）と、gitの外で始めたsessionの帰属先での登録（M7）。hookに由来する情報
 * だけを持ち、OTLPを送らないため送信の構成を名乗らない。
 */
const registrationOf = (
	key: SessionKey,
	first: FirstObservation,
	startedAt: string,
): SessionRegistration => ({
	agent: key.agent,
	agent_session_id: key.sessionId,
	repository: first.repository,
	...(first.branch === undefined ? {} : { branch: first.branch }),
	...(first.commit === undefined ? {} : { commit: first.commit }),
	source: "hook",
	started_at: startedAt,
});

/** このsessionの登録がすでに届いているWorkspace。開始の判定が`send`なら、そのWorkspaceへは開始のhookが登録を送る。 */
async function registeredWorkspaces(
	deps: DeliverDeps,
	key: SessionKey,
): Promise<Set<string>> {
	const [started, record] = await Promise.all([
		readSessionDecision(deps.homeDir, key.agent, key.sessionId),
		readSessionAttribution(deps.homeDir, key),
	]);
	const atStart =
		started?.result === "send" && started.workspaceId !== undefined
			? [started.workspaceId]
			: [];
	return new Set([...atStart, ...(record?.registered ?? [])]);
}

/** まだ登録の届いていないWorkspaceへ、1回だけ登録を送る。送らなかった場合はundefined。 */
async function ensureRegistered(
	deps: DeliverDeps,
	key: SessionKey,
	workspaceId: string,
	destination: Destination,
	registration: SessionRegistration,
	registered: Set<string>,
): Promise<SendOutcome | undefined> {
	if (registered.has(workspaceId)) return undefined;
	const outcome = await postItem(
		destination,
		"v1/sessions",
		registration,
		deps.fetch,
	);
	if (outcome.kind === "accepted") {
		registered.add(workspaceId);
		await recordRegisteredWorkspace(
			deps.homeDir,
			key,
			workspaceId,
			deps.now(),
		).catch(() => undefined);
	}
	return outcome;
}

const uniquePairs = (pairs: readonly WorkLocationPair[]) => [
	...new Map(
		pairs.map((pair) => [JSON.stringify([pair.repository, pair.branch]), pair]),
	).values(),
];

/**
 * 保留から`send`になったものを送る口（attribution.tsの`ReleaseHeld`）。登録がまだ届いていないWorkspaceへは、保留した
 * repositoryで登録を送ってから作業位置とcommitを送る。開始の情報だけの保留は、登録を送れば済む。
 */
export const releaseHeldWork =
	(deps: DeliverDeps): ReleaseHeld =>
	async (released) => {
		const { workspaceId } = released.decision;
		const destination = await destinationOf(deps, workspaceId);
		if (!destination) return false;
		const key = { agent: released.agent, sessionId: released.sessionId };
		const { repository, evidence } = released.held;
		const pairs = uniquePairs(
			evidence.flatMap((item) =>
				item.kind === "location" ? [{ repository, branch: item.branch }] : [],
			),
		);
		const commits = evidence.flatMap((item) =>
			item.kind === "commit"
				? [{ repository, sha: item.sha, observed_at: item.observedAt }]
				: [],
		);
		const registration = await ensureRegistered(
			deps,
			key,
			workspaceId,
			destination,
			registrationOf(
				key,
				{
					repository,
					...(pairs[0] === undefined ? {} : { branch: pairs[0].branch }),
				},
				released.startedAt,
			),
			await registeredWorkspaces(deps, key),
		);
		if (registration?.kind === "unauthorized")
			await rejectCopy(deps.homeDir, workspaceId).catch(() => undefined);
		if (registration !== undefined && registration.kind !== "accepted")
			return false;
		const elements = locationElements(key, pairs, commits);
		if (elements.length === 0) return true;
		const outcome = await postItems(
			destination,
			"v1/sessions/locations",
			elements,
			deps.fetch,
		);
		if (outcome.kind === "unauthorized")
			await rejectCopy(deps.homeDir, workspaceId).catch(() => undefined);
		return outcome.kind === "accepted";
	};

export type Delivered =
	| { kind: "unchanged" }
	| {
			kind: "delivered";
			// 送れなかったWorkspaceごとの理由。次の`Stop`が送り直しを兼ねる。
			failed: string[];
			// 帰属先のWorkspaceから401を受け、以後このsessionでは送らない。
			isUnauthorized: boolean;
	  };

// 観測した順に、作業の証拠のrepositoryを並べる。最初に観測した同意済みのrepositoryが帰属先になる（session-scope.md「帰属先」の2）。
function repositoriesInOrder(
	firstObservations: readonly FirstObservation[],
	pairs: readonly WorkLocationPair[],
	commits: readonly WorkCommit[],
): string[] {
	return [
		...new Set([
			...firstObservations.map((first) => first.repository),
			...pairs.map((pair) => pair.repository),
			...commits.map((commit) => commit.repository),
		]),
	].filter(
		(repository) =>
			pairs.some((pair) => pair.repository === repository) ||
			commits.some((commit) => commit.repository === repository),
	);
}

const sendDecision = (
	decision: Decision,
): (Decision & { workspaceId: string }) | undefined =>
	decision.result === "send" && decision.workspaceId !== undefined
		? { ...decision, workspaceId: decision.workspaceId }
		: undefined;

/**
 * 記録のfileの、送っていない作業位置とcommitを送る。repositoryごとに今の判定を当て、`send`なら判定のWorkspaceへ、保留の理由なら
 * 端末の保留へ移し、それ以外なら記録しない（session-scope.md「送信の種類ごとの範囲」）。帰属先の無いsessionは、最初に作業の証拠を
 * 観測した同意済みのrepositoryを帰属先にする。登録の届いていないWorkspaceへは、送る前に1回だけ登録を送る。
 */
export async function deliverWork(
	deps: DeliverDeps,
	key: SessionKey & { agent: LocationAgent },
	statePath: string,
): Promise<Delivered> {
	const state = await readLocationState(statePath);
	const pending = pendingWork(state);
	if (pending.pairs.length === 0 && pending.commits.length === 0)
		return { kind: "unchanged" };
	const nowMs = deps.now();
	const allowState = await readAllowState(
		deps.env,
		deps.homeDir,
		deps.managedFile,
	);
	const decisionOf = (repository: string) =>
		decideRepository(
			allowState,
			{ repository, upstream: undefined },
			{
				agent: key.agent,
				isClientUnsupported: deps.isClientUnsupported,
				nowMs,
			},
		);
	const [started, record] = await Promise.all([
		readSessionDecision(deps.homeDir, key.agent, key.sessionId),
		readSessionAttribution(deps.homeDir, key),
	]);
	const startedAt =
		state.startedAt ?? record?.startedAt ?? new Date(nowMs).toISOString();
	let attribution: Attribution | undefined =
		(started && attributionOf(started)) ?? record?.attribution;

	const handledPairs: WorkLocationPair[] = [];
	const handledCommits: WorkCommit[] = [];
	const workspaces = new Map<string, string[]>();
	for (const repository of repositoriesInOrder(
		state.firstObservations,
		pending.pairs,
		pending.commits,
	)) {
		const pairs = pending.pairs.filter((p) => p.repository === repository);
		const commits = pending.commits.filter((c) => c.repository === repository);
		const decision = decisionOf(repository);
		const send = sendDecision(decision);
		if (send) {
			workspaces.set(send.workspaceId, [
				...(workspaces.get(send.workspaceId) ?? []),
				repository,
			]);
			if (attribution === undefined && started?.result !== "send") {
				attribution = attributionOf(send);
				if (attribution)
					await recordAttributionFromWork(
						deps.homeDir,
						key,
						attribution,
						startedAt,
					).catch(() => undefined);
			}
			continue;
		}
		if (isHoldReason(decision.result)) {
			const evidence: HeldEvidence[] = [
				...pairs.map(
					(pair): HeldEvidence => ({
						kind: "location",
						branch: pair.branch,
						observedAt: new Date(nowMs).toISOString(),
					}),
				),
				...commits.map(
					(commit): HeldEvidence => ({
						kind: "commit",
						sha: commit.sha,
						observedAt: commit.observed_at,
					}),
				),
			];
			const isHeld = await holdWork(
				deps.homeDir,
				key,
				{ repository, reason: decision.result, evidence },
				startedAt,
				nowMs,
			).then(
				() => true,
				() => false,
			);
			// 書けなかった保留は、次の`Stop`で保留し直す。
			if (!isHeld) continue;
		}
		// 保留へ移したものと、送らない結果のrepositoryの作業は、送ったものとして扱い、以後送らない。
		handledPairs.push(...pairs);
		handledCommits.push(...commits);
	}

	const registered = await registeredWorkspaces(deps, key);
	const failed: string[] = [];
	let isUnauthorized = false;
	for (const [workspaceId, repositories] of workspaces) {
		const destination = await destinationOf(deps, workspaceId);
		if (!destination) {
			failed.push("no ingest key");
			continue;
		}
		const ofThese = <T extends { repository: string }>(items: readonly T[]) =>
			items.filter((item) => repositories.includes(item.repository));
		const [first = ""] = repositories;
		const registration = await ensureRegistered(
			deps,
			key,
			workspaceId,
			destination,
			registrationOf(
				key,
				state.firstObservations.find((o) => o.repository === first) ?? {
					repository: first,
				},
				startedAt,
			),
			registered,
		);
		const outcome =
			registration === undefined || registration.kind === "accepted"
				? await sendWork(
						deps,
						key,
						destination,
						ofThese(state.pairs),
						ofThese(pending.commits),
					)
				: registration;
		if (outcome.kind === "accepted") {
			handledPairs.push(...ofThese(pending.pairs));
			handledCommits.push(...ofThese(pending.commits));
			continue;
		}
		if (outcome.kind === "unauthorized") {
			// 本人による失効とMembershipの削除を区別できないため、そのWorkspaceの写しを消す。以後そのWorkspaceのrepositoryは保留になる。
			await rejectCopy(deps.homeDir, workspaceId).catch(() => undefined);
			if (workspaceId === attribution?.workspaceId) isUnauthorized = true;
		}
		failed.push(outcome.kind === "failed" ? outcome.reason : "HTTP 401");
	}
	// 401はWorkspaceごとに扱う。写しを消したWorkspaceのrepositoryは次の`Stop`から保留になり、他のWorkspaceへは送り続ける。
	await updateLocationState(statePath, (current) =>
		withHandled(current, handledPairs, handledCommits),
	);
	return { kind: "delivered", failed, isUnauthorized };
}

// 組の無いcommit（detached HEADだけで作ったもの）は要素で運べず、送ったものとして扱う。
async function sendWork(
	deps: DeliverDeps,
	key: SessionKey,
	destination: Destination,
	pairs: readonly WorkLocationPair[],
	commits: readonly WorkCommit[],
): Promise<SendOutcome> {
	const elements = locationElements(key, pairs, commits);
	if (elements.length === 0) return { kind: "accepted" };
	return postItems(destination, "v1/sessions/locations", elements, deps.fetch);
}
