import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { AgentProcess } from "./agent-process.js";
import {
	type Attribution,
	attributionOf,
	holdSessionStart,
	type ReapplyResult,
	type ReleaseHeld,
	readSessionAttribution,
	reapplyHolds,
} from "./attribution.js";
import { SESSION_AGENTS, type SessionAgent } from "./choices.js";
import type { Decision } from "./decide.js";
import { releaseHeldWork } from "./deliver.js";
import {
	addProcessSession,
	readProcessDecision,
	readSessionDecision,
	type SessionLink,
	writeProcessDecision,
	writeSessionDecision,
} from "./records.js";
import {
	claimRefreshAttempt,
	type RefreshDeps,
	readRefreshAttemptMs,
	refreshCopies,
} from "./refresh.js";
import {
	type AllowState,
	decideRepository,
	identifyRepository,
	readAllowState,
	workspacesDueForRefresh,
	workspacesWithoutCopy,
} from "./state.js";

// hook、`otel-headers`、`run`、`check`が使う判定の入口。どれも同じ関数（decide）で決め、最初の結果を記録する。

export type AllowDeps = RefreshDeps & {
	// 組織が配る`/etc/harnessforce/managed.json`の場所（`managedFileFor`）。読まない端末（Windows）とtestでは無い。
	managedFile: string | undefined;
	git: RunGit;
	// CLIの状態のfileの更新の状態が`unsupported`か（client-updates.md「送信の停止」）。
	isClientUnsupported: boolean;
	// 自身を、端末から切り離した背景のprocessとして起動する。失敗しても何も起こさない。
	spawnBackground: (args: readonly string[]) => void;
};

// 背景で写しを取得するcommandの引数。
export const REFRESH_ARGS = ["allow", "--refresh"] as const;

// 「写しの鮮度」: 写しが取得から1時間を過ぎていれば、実行を待たせずに背景で取得し直す。
async function refreshInBackground(
	deps: AllowDeps,
	state: AllowState,
): Promise<void> {
	if (workspacesDueForRefresh(state, deps.now()).length === 0) return;
	if (await claimRefreshAttempt(deps.homeDir, deps.now()))
		deps.spawnBackground(REFRESH_ARGS);
}

// 一度も取得していない写しを、その場で取得する。実行時の変数を取り除いてから動く経路（`run`、`status`）だけが使う。
// この仕様より前の端末を更新した直後に、最初のsessionが送られなくなることを防ぐ。
async function readStateWithCopies(deps: AllowDeps): Promise<AllowState> {
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	const missing = workspacesWithoutCopy(state);
	if (missing.length === 0) return state;
	await refreshCopies(missing, deps);
	return readAllowState(deps.env, deps.homeDir, deps.managedFile);
}

// helperが、一度も取得していない写しを、背景の取得を起動してから待つ上限と、確かめる間隔。
const FIRST_COPY_WAIT_MS = 5_000;
const FIRST_COPY_POLL_MS = 100;

// `harnessforce otel-headers`とsessionの開始の判定は実行時の変数を取り除かずに動くため、ApiTokenを自分では送らない
// （correlation.md「Node.jsの実行時の変数」）。一度も取得していない写しは、起動し直される背景のprocessに取得させ、
// 書かれるのを待つ。待たずに判定すると、この仕様より前の端末を更新した直後の最初のsessionとagentのprocessが送られない。
// 待つのは取得を起動してから5秒の間だけである。起動は5分に1回までのため、写しを取得できない端末（オフライン）が
// sessionの開始のたびに5秒待つことはない。
async function readStateAfterFirstCopies(deps: AllowDeps): Promise<AllowState> {
	let state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	if (workspacesWithoutCopy(state).length === 0) return state;
	if (await claimRefreshAttempt(deps.homeDir, deps.now()))
		deps.spawnBackground(REFRESH_ARGS);
	const attemptedAtMs = await readRefreshAttemptMs(deps.homeDir);
	if (attemptedAtMs === undefined) return state;
	for (
		let waitedMs = Math.max(0, deps.now() - attemptedAtMs);
		waitedMs < FIRST_COPY_WAIT_MS && workspacesWithoutCopy(state).length > 0;
		waitedMs += FIRST_COPY_POLL_MS
	) {
		await deps.sleep(FIRST_COPY_POLL_MS);
		state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	}
	return state;
}

async function decideAt(
	deps: AllowDeps,
	state: AllowState,
	agent: SessionAgent | undefined,
	cwd: string,
): Promise<Decision> {
	return decideRepository(state, await identifyRepository(cwd, deps.git), {
		agent,
		isClientUnsupported: deps.isClientUnsupported,
		nowMs: deps.now(),
	});
}

// 写しをまだ取得していないために決まらなかった結果。背景の取得が終われば変わるため、最初の判定として記録しない。
const isWaitingForFirstCopy = (state: AllowState, decision: Decision) =>
	decision.result === "copy_stale" && workspacesWithoutCopy(state).length > 0;

export type SessionRequest = { agent: SessionAgent; sessionId: string };

/**
 * sessionの開始の判定。同じsessionの記録があればそれを返し、無ければ判定して記録する
 * （client-collection-control.md「hookの送信」）。serverへ問い合わせない。
 */
export async function decideSessionStart(
	deps: AllowDeps,
	request: SessionRequest & { cwd: string; link?: SessionLink },
): Promise<Decision> {
	const { agent, sessionId, cwd, link = {} } = request;
	const recorded = await readSessionDecision(deps.homeDir, agent, sessionId);
	const state = recorded
		? await readAllowState(deps.env, deps.homeDir, deps.managedFile)
		: await readStateAfterFirstCopies(deps);
	await refreshInBackground(deps, state);
	// 親を持たないsessionを、agentのprocessの一覧に足す。記録の済んだsessionを別のprocessが再開した場合も足す。
	// subagentは足さず、親と同じsessionとして数える（client-collection-control.md「sessionへの振り分け」）。
	if (link.agentProcess && link.parentSessionId === undefined)
		await addProcessSession(deps.homeDir, link.agentProcess, sessionId).catch(
			() => undefined,
		);
	if (recorded) {
		await reapplyHeldSilently(deps, state);
		return recorded;
	}
	const decision = await decideAt(deps, state, agent, cwd);
	if (!isWaitingForFirstCopy(state, decision))
		await writeSessionDecision(
			deps.homeDir,
			agent,
			sessionId,
			decision,
			deps.now(),
			link,
		).catch(() => undefined);
	// 初めての写しを待つ間の`copy_stale`も保留する。判定は記録しないが、写しが届いた後の当て直しで送れるようにする。
	await holdSessionStart(
		deps.homeDir,
		{ agent, sessionId },
		decision,
		deps.now(),
	).catch(() => undefined);
	await reapplyHeldSilently(deps, state);
	return decision;
}

// 後のhookの判定。記録の無いsessionはundefinedで、呼び出し側は送らない。
export const readSessionStartDecision = (
	deps: Pick<AllowDeps, "homeDir">,
	{ agent, sessionId }: SessionRequest,
): Promise<Decision | undefined> =>
	readSessionDecision(deps.homeDir, agent, sessionId);

/**
 * 開始時に許可したsessionの作業位置のうち、送ってよいrepository。送るのは、開始時と同じWorkspaceへ送ると今の判定が決めた
 * repositoryだけである（keyはそのWorkspaceのものを使う）。
 */
export async function allowedLocations(
	deps: AllowDeps,
	request: SessionRequest & { workspaceId: string },
	repositories: readonly string[],
): Promise<string[]> {
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	return repositories.filter((repository) => {
		const decision = decideRepository(
			state,
			{ repository, upstream: undefined },
			{
				agent: request.agent,
				isClientUnsupported: deps.isClientUnsupported,
				nowMs: deps.now(),
			},
		);
		return (
			decision.result === "send" && decision.workspaceId === request.workspaceId
		);
	});
}

/**
 * `harnessforce otel-headers`の判定。agentのprocessごとに最初の1回だけ判定し、再実行では記録した結果を返す。
 * 最初の写しを待って取れなかった結果は記録せず、次の実行で判定し直す
 * （client-collection-control.md「Claude Code」）。agentのprocessを特定できなければ、記録せず毎回判定する。
 */
export async function decideForAgentProcess(
	deps: AllowDeps,
	request: {
		agent: SessionAgent;
		cwd: string;
		process: AgentProcess | undefined;
	},
): Promise<Decision> {
	const { agent, cwd, process } = request;
	const recorded = process
		? await readProcessDecision(deps.homeDir, process)
		: undefined;
	if (recorded) {
		await refreshInBackground(
			deps,
			await readAllowState(deps.env, deps.homeDir, deps.managedFile),
		);
		return recorded;
	}
	const state = await readStateAfterFirstCopies(deps);
	await refreshInBackground(deps, state);
	const decision = await decideAt(deps, state, agent, cwd);
	if (process && !isWaitingForFirstCopy(state, decision))
		await writeProcessDecision(
			deps.homeDir,
			process,
			decision,
			deps.now(),
		).catch(() => undefined);
	return decision;
}

// `harnessforce check`の判定。写しと端末の記録だけで決め、serverへ問い合わせず、記録もしない。
export async function decideHere(
	deps: AllowDeps,
	cwd: string,
	agent: SessionAgent | undefined = undefined,
): Promise<Decision> {
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	return decideAt(deps, state, agent, cwd);
}

// `harnessforce run`と`harnessforce status`の判定。一度も取得していない写しは、その場で取得する。
export async function decideHereWithCopies(
	deps: AllowDeps,
	cwd: string,
	agent: SessionAgent | undefined = undefined,
): Promise<Decision> {
	return decideAt(deps, await readStateWithCopies(deps), agent, cwd);
}

/**
 * 保留した作業に、今の写しと端末の記録で判定を当て直し、`send`になったものを送る口へ渡す（session-scope.md「端末での保留」）。
 * hookの実行、`harnessforce status`、`harnessforce link`、許可の写しの更新が呼ぶ。Claude CodeとCodexで同じ判定の関数を使う。
 */
export async function reapplyHeld(
	deps: AllowDeps,
	state?: AllowState,
	release: ReleaseHeld = releaseHeldWork(deps),
): Promise<ReapplyResult> {
	const current =
		state ?? (await readAllowState(deps.env, deps.homeDir, deps.managedFile));
	const nowMs = deps.now();
	return reapplyHolds(
		deps.homeDir,
		{
			decideFor: (agent, repository) =>
				decideRepository(
					current,
					{ repository, upstream: undefined },
					{ agent, isClientUnsupported: deps.isClientUnsupported, nowMs },
				),
			isCountedAtStart: async ({ agent, sessionId }) =>
				(await readSessionDecision(deps.homeDir, agent, sessionId))?.result ===
				"send",
			release,
		},
		nowMs,
	);
}

// 保留を送らずに残す口。判定の理由だけを書き換える。
const keepHeld: ReleaseHeld = async () => false;

/**
 * 判定を返すhookの中の当て直し。送信の時間でhookの判定（pluginは1秒から7秒で読むのをやめる）を遅らせないため、送らずに
 * 保留の理由だけを書き換える。送るのは`Stop`の当て直し（`releaseHeldSilently`）、`status`、`link`、写しの更新である。
 * 失敗してもsessionの判定と送信を変えない。
 */
export const reapplyHeldSilently = (deps: AllowDeps, state?: AllowState) =>
	reapplyHeld(deps, state, keepHeld).catch(() => undefined);

/** `Stop`の当て直し。`send`になった保留を送る。失敗しても作業位置の送信を変えない。 */
export const releaseHeldSilently = (deps: AllowDeps) =>
	reapplyHeld(deps).catch(() => undefined);

/**
 * sessionの帰属先（session-scope.md「帰属先」）。開始の判定が`send`ならその判定、そうでなければ保留か名指しで決めた帰属先。agentを
 * 渡さなければ、どのagentのsessionかを問わずに探す。記録が無ければundefined。
 */
export async function readAttribution(
	deps: Pick<AllowDeps, "homeDir">,
	agent: SessionAgent | undefined,
	sessionId: string,
): Promise<Attribution | undefined> {
	for (const candidate of agent === undefined ? SESSION_AGENTS : [agent]) {
		// 開始の判定が`send`なら、それが帰属先である（session-scope.md「帰属先」の1）。
		const started = await readSessionDecision(
			deps.homeDir,
			candidate,
			sessionId,
		);
		const atStart = started && attributionOf(started);
		if (atStart) return atStart;
		const held = await readSessionAttribution(deps.homeDir, {
			agent: candidate,
			sessionId,
		});
		if (held?.attribution) return held.attribution;
	}
	return undefined;
}
