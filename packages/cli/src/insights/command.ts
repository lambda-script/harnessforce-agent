import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { PARSER_VERSION } from "@harnessforce/agent-core/transcript";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { withoutExtras } from "@harnessforce/agent-core/url";
import type { AnalysisReport, SessionImport } from "@harnessforce/semconv";
import { deleteCopy, writeCopy } from "../allow/copy.js";
import { recordedCodexHomes } from "../allow/records.js";
import { decideRepository, readAllowState } from "../allow/state.js";
import { type CliAccess, verifyCliAccess } from "../credentials/access.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { Keychain } from "../credentials/keychain.js";
import {
	fetchSessionImportDays,
	listAssignedRepositories,
} from "../import/read-api.js";
import { readTrustedEnv } from "../import/record-base.js";
import { sendSessions } from "../import/send.js";
import { toCodexSessionImport, toSessionImport } from "../import/sessions.js";
import {
	importStatePath,
	readSentSessions,
	recordSentSessions,
	sessionStateKey,
} from "../import/state.js";
import { runUntilStop, stopWith } from "../shared/stop.js";
import { ANALYZER_VERSION, analyzeInsights } from "./analyze.js";
import { detectApplied } from "./applied.js";
import {
	collectCodexMcpServers,
	collectMcpServers,
	type SnapshotDeps,
} from "./config-snapshot.js";
import { asciiJson, localIso, renderAnalysis } from "./display.js";
import { computeFollowups } from "./followups.js";
import { acquireInsightsLock } from "./lock.js";
import { mcpConfigOf } from "./mcp-config.js";
import { INSIGHTS_MESSAGES, MINIMUM_SESSIONS, Notices } from "./messages.js";
import {
	type AttributionSession,
	countProposals,
	decideAttribution,
	type ProposalAgent,
	type ProposalRecord,
	readProposals,
	writeProposals,
} from "./proposals.js";
import {
	deleteSavedList,
	readSavedList,
	readSessionConfigs,
	readUnsent,
	type SavedList,
	type SessionConfig,
	type UnsentReport,
	writeSavedList,
	writeSessionConfigs,
	writeUnsent,
} from "./saved-state.js";
import { sendReports } from "./send.js";
import {
	byStart,
	type InsightsSession,
	readCodexInsightsSessions,
	readInsightsSessions,
} from "./sessions.js";
import { readSendSetting } from "./settings.js";
import {
	type Destination,
	ensureDir,
	type InsightsPaths,
	insightsPaths,
	writeJsonFile,
} from "./store.js";

export type AnalyzeOptions = {
	all: boolean;
	noSend: boolean;
	showReport: boolean;
	json: boolean;
	// OSのschedulerから起動する定期の送信。分析結果の表示をstdoutへ書かない。
	quiet: boolean;
	// 入口のagent。Not enough dataの行と`followups`をそのagentのものに限る。分析と送信は変えない。
	agent?: ProposalAgent;
	// `--codex-home`。利用者が明示したCodexの記録の基点（絶対path）。
	codexHome?: string;
};

export type InsightsDeps = {
	// 組織が配る`/etc/harnessforce/managed.json`の場所（`managedFileFor`）。読まない端末（Windows）とtestでは無い。
	managedFile: string | undefined;
	env: Env;
	keychain: Keychain;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	fetch: Fetch;
	homeDir: string;
	managedDir: string;
	// Codexのsystemの置き場所。無い端末ではundefined。
	codexManagedDir: string | undefined;
	defaultUrl: string;
	git: RunGit;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
// improvement-loop.md「読むもの」: Claude Codeが記録を既定で30日保存するため。
const DEFAULT_RANGE_DAYS = 30;
// 「文言と終了コード」: records_skippedの合計が読んだ行の5%を超えたら表示する。
const SKIPPED_RATIO = 0.05;

const ACCESS_MESSAGES = {
	keychainUnavailable: INSIGHTS_MESSAGES.keychainUnavailable,
	loginRequired: INSIGHTS_MESSAGES.loginRequired,
	destinationMismatch: INSIGHTS_MESSAGES.destinationMismatch,
	invalidUrl: INSIGHTS_MESSAGES.invalidUrl,
	apiTokenMissing: INSIGHTS_MESSAGES.loginRequired,
};

// 分析する範囲の判定に使う一覧。`fetched`はこの実行で取得したもの。
type ListInUse = SavedList & { source: "fetched" | "saved" };

type Analyzed = {
	insights: InsightsSession;
	sendable: boolean | null;
	report: AnalysisReport;
};

// improvement-loop.md「読むもの」: 一覧と`session_import_days`を取得し、取得できなければ保存した一覧を使う。
async function resolveList(
	access: CliAccess,
	destination: Destination,
	paths: InsightsPaths,
	deps: InsightsDeps,
	notices: Notices,
): Promise<ListInUse | undefined> {
	const readFetch = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId: access.workspaceId,
		readBase: access.readApiBase,
		fetch: deps.fetch,
		now: deps.now,
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	}).authorizedFetch(deps.fetch);
	const assigned = await listAssignedRepositories(
		access.readApiBase,
		access.accessToken,
		readFetch,
	);
	// 取得した一覧は許可の写しにもする。sessionを選ぶ判定が、hookと同じ写しを読むためである。
	if (assigned.kind === "ok")
		await writeCopy(
			deps.homeDir,
			access.workspaceId,
			assigned.value,
			deps.now(),
		).catch(() => undefined);
	const repositories =
		assigned.kind === "ok"
			? ({
					kind: "ok",
					value: new Set(assigned.value.map((item) => item.repository)),
				} as const)
			: assigned;
	const days =
		repositories.kind === "ok"
			? await fetchSessionImportDays(
					access.readApiBase,
					access.accessToken,
					readFetch,
				)
			: repositories;
	if (repositories.kind === "ok" && days.kind === "ok") {
		const list: SavedList = {
			repositories: repositories.value,
			sessionImportDays: days.value,
			fetchedAtMs: deps.now(),
		};
		await writeSavedList(paths.repositories, destination, list).catch(() =>
			notices.add("unwritable", INSIGHTS_MESSAGES.unwritable, 1),
		);
		return { ...list, source: "fetched" };
	}
	// refreshできない401だけが、未送信の分と保存した一覧を削除する（403はネットワークの失敗と同じ）。
	if (repositories.kind === "unauthorized" || days.kind === "unauthorized") {
		await writeUnsent(paths.unsent, destination, []).catch(() => {});
		await deleteSavedList(paths.repositories, destination).catch(() => {});
		await deleteCopy(deps.homeDir, access.workspaceId).catch(() => {});
		notices.add("noList", INSIGHTS_MESSAGES.noList);
		notices.add("loginExpired", INSIGHTS_MESSAGES.loginExpired, 3);
		return undefined;
	}
	const saved = await readSavedList(paths.repositories, destination);
	if (!saved) {
		notices.add("noList", INSIGHTS_MESSAGES.noList);
		return undefined;
	}
	notices.add(
		"savedList",
		INSIGHTS_MESSAGES.savedList(localIso(saved.fetchedAtMs)),
	);
	return { ...saved, source: "saved" };
}

// improvement-loop.md「提案の件数の帰属」: 一覧を得た実行で、帰属を決めていない提案の帰属を決める。
function resolvePendingAttributions(
	proposals: readonly ProposalRecord[],
	sessions: ReadonlyMap<string, AttributionSession>,
): ProposalRecord[] {
	return proposals.map((proposal) => {
		if (proposal.attribution !== "pending") return proposal;
		const decided = decideAttribution(
			proposal.evidence_agent_session_ids,
			sessions,
		);
		return decided.attribution === "pending"
			? proposal
			: {
					...proposal,
					attribution: "decided",
					attributed_agent_session_id: decided.sessionId,
				};
	});
}

const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

// session-configs.jsonとこの実行の一覧の鍵。Claude Codeのsessionは従来どおりsession ID、Codexはagentを前置する。
const configKey = (insights: InsightsSession) =>
	sessionStateKey({
		agent: insights.agent,
		agent_session_id: insights.session.sessionId,
	});

// improvement-loop.md「MCP server」「Codexのsession」: sessionを初めて分析したときの構成を保存し、以後はそれを使う。
async function sessionConfigsFor(
	sessions: readonly InsightsSession[],
	paths: InsightsPaths,
	snapshot: SnapshotDeps,
	git: RunGit,
): Promise<{
	configs: Map<string, SessionConfig>;
	servers: Map<string, string[]>;
}> {
	const saved = await readSessionConfigs(paths.sessionConfigs);
	const configs = new Map<string, SessionConfig>();
	for (const [id, config] of saved)
		if (await exists(config.transcriptPath)) configs.set(id, config);
	const byCwd = new Map<string, Promise<string[] | undefined>>();
	const servers = new Map<string, string[]>();
	for (const insights of sessions) {
		const key = configKey(insights);
		const known = configs.get(key);
		if (known) {
			servers.set(key, known.servers);
			continue;
		}
		const cwd = insights.session.cwd;
		const collect =
			insights.agent === "codex" ? collectCodexMcpServers : collectMcpServers;
		const cwdKey = `${insights.agent} ${cwd}`;
		const collected = cwd
			? await (byCwd.get(cwdKey) ??
					(() => {
						const pending = collect(cwd, git, snapshot);
						byCwd.set(cwdKey, pending);
						return pending;
					})())
			: [];
		// 1秒を超えた収集は保存せず、この実行では`mcp_server`の無い一覧として扱う。
		servers.set(key, collected ?? []);
		if (collected !== undefined)
			configs.set(key, {
				servers: collected,
				transcriptPath: insights.transcriptPath,
			});
	}
	return { configs, servers };
}

// improvement-loop.md「送信」: 送る前に、Runの無いsessionをharnessforce importと同じ規則で取り込む。
// 401を受けたらtrueを返し、分析結果を送らない。
async function importBeforeSending(
	sessions: readonly InsightsSession[],
	list: ListInUse,
	access: CliAccess,
	destination: Destination,
	deps: InsightsDeps,
	notices: Notices,
): Promise<boolean> {
	const statePath = importStatePath(deps.homeDir);
	const sinceMs = deps.now() - list.sessionImportDays * DAY_MS;
	const sent = await readSentSessions(statePath, destination);
	const importable = (
		session: { endedAt: string },
		repository: string | null,
	): repository is string =>
		repository !== null &&
		list.repositories.has(repository) &&
		Date.parse(session.endedAt) >= sinceMs;
	// Codexのsubagentのthreadも、harnessforce importと同じく自分のsession IDの1つのsessionとして取り込む。
	const targets = sessions
		.flatMap((s): SessionImport[] => {
			if (s.agent === "claude_code")
				return importable(s.session, s.repository)
					? [toSessionImport(s.session, s.repository)]
					: [];
			return [
				{ session: s.session, repository: s.repository },
				...s.subagents,
			].flatMap((t) =>
				importable(t.session, t.repository)
					? [toCodexSessionImport(t.session, t.repository)]
					: [],
			);
		})
		.filter((s) => !sent.has(sessionStateKey(s)));
	try {
		const result = await sendSessions({
			endpoint: access.ingest,
			ingestKey: access.ingestKey,
			sessions: targets,
			fetch: deps.fetch,
			sleep: deps.sleep,
			record: (ids) => recordSentSessions(statePath, destination, ids),
		});
		if (result.kind === "unauthorized") return true;
		if (result.kind === "limited")
			notices.add(
				"importLimited",
				INSIGHTS_MESSAGES.importLimited(result.notImported),
			);
		if (result.kind === "failed")
			notices.add("importFailed", INSIGHTS_MESSAGES.importFailed);
	} catch {
		notices.add("importFailed", INSIGHTS_MESSAGES.importFailed);
	}
	return false;
}

const reportKey = (report: AnalysisReport) =>
	`${report.agent} ${report.agent_session_id} ${report.analyzer_version}`;

// improvement-loop.md「送信」の失敗の扱い。未送信の分はunsent.jsonに残し、次の実行で送る。
async function sendAnalysis(
	analyzed: readonly Analyzed[],
	list: ListInUse,
	access: CliAccess,
	destination: Destination,
	paths: InsightsPaths,
	deps: InsightsDeps,
	notices: Notices,
): Promise<void> {
	const fresh: UnsentReport[] = analyzed
		.filter((a) => a.sendable === true)
		.map((a) => ({
			report: a.report,
			repository: a.insights.repository as string,
		}));
	const freshKeys = new Set(fresh.map((f) => reportKey(f.report)));
	const sinceMs = deps.now() - list.sessionImportDays * DAY_MS;
	const unsent = (await readUnsent(paths.unsent, destination)).filter(
		(u) => !freshKeys.has(reportKey(u.report)),
	);
	const inRange = unsent.filter(
		(u) => Date.parse(u.report.started_at) >= sinceMs,
	);
	if (inRange.length < unsent.length)
		notices.add(
			"expiredUnsent",
			INSIGHTS_MESSAGES.expiredUnsent(unsent.length - inRange.length),
		);
	// 接続を外したrepositoryの分は送らずに残し、範囲を出たときに削除する。
	const held = inRange.filter((u) => !list.repositories.has(u.repository));
	const pending = [
		...inRange.filter((u) => list.repositories.has(u.repository)),
		...fresh,
	];
	const repositoryOf = new Map(
		pending.map((p) => [reportKey(p.report), p.repository]),
	);
	const result = await sendReports({
		endpoint: access.ingest,
		ingestKey: access.ingestKey,
		reports: pending.map((p) => p.report),
		fetch: deps.fetch,
	});
	const keep = [
		...(result.unusableKey === undefined ? held : []),
		...result.keep.map((report) => ({
			report,
			repository: repositoryOf.get(reportKey(report)) as string,
		})),
	];
	const isSaved = await writeUnsent(paths.unsent, destination, keep).then(
		() => true,
		() => false,
	);
	if (!isSaved) notices.add("unwritable", INSIGHTS_MESSAGES.unwritable, 1);
	if (result.accepted > 0)
		notices.add("sent", INSIGHTS_MESSAGES.sent(result.accepted));
	// 残せなかった分を「次の実行で送ります」と表示しない。
	if (isSaved && result.unreachable > 0)
		notices.add(
			"unreachable",
			INSIGHTS_MESSAGES.unreachable(result.unreachable),
		);
	if (isSaved && result.readOnly > 0)
		notices.add("readOnly", INSIGHTS_MESSAGES.readOnly(result.readOnly));
	if (result.invalid.count > 0)
		notices.add(
			"invalidReports",
			INSIGHTS_MESSAGES.invalidReports(
				result.invalid.count,
				result.invalid.reasons,
			),
		);
	const [lastRejected] = result.rejected.slice(-1);
	if (lastRejected)
		notices.add(
			"rejected",
			INSIGHTS_MESSAGES.rejected(
				lastRejected.status,
				result.rejected.reduce((sum, r) => sum + r.count, 0),
			),
		);
	if (result.unusableKey !== undefined)
		notices.add(
			"keyUnusable",
			INSIGHTS_MESSAGES.keyUnusable(result.unusableKey + held.length),
			3,
		);
}

async function analyzeUnderLock(
	options: AnalyzeOptions,
	access: CliAccess,
	paths: InsightsPaths,
	deps: InsightsDeps,
): Promise<number> {
	const notices = new Notices();
	const destination: Destination = {
		workspaceId: access.workspaceId,
		endpoint: withoutExtras(access.ingest),
	};
	const setting = options.noSend
		? "no_send"
		: await readSendSetting(deps.homeDir);
	let list: ListInUse | undefined;
	if (setting === "send") {
		list = await resolveList(access, destination, paths, deps, notices);
	} else {
		notices.add(
			setting === "no_send" ? "noSend" : "settingUnreadable",
			setting === "no_send"
				? INSIGHTS_MESSAGES.noSend
				: INSIGHTS_MESSAGES.settingUnreadable,
		);
		const saved = await readSavedList(paths.repositories, destination);
		list = saved && { ...saved, source: "saved" };
	}

	const nowMs = deps.now();
	const rangeSinceMs = nowMs - DEFAULT_RANGE_DAYS * DAY_MS;
	const isLimited = !options.all && list !== undefined;
	const trustedEnv = await readTrustedEnv(deps, [
		"CLAUDE_CONFIG_DIR",
		"CLAUDE_CODE_PLUGIN_CACHE_DIR",
	]);
	const configDir =
		trustedEnv.CLAUDE_CONFIG_DIR ?? join(deps.homeDir, ".claude");
	const modifiedSinceMs = isLimited ? rangeSinceMs : undefined;
	// improvement-loop.md「Codexのsession」: Codexの記録の基点は、`--codex-home`があればそれだけ、無ければ`~/.codex`と、Codexの
	// hookが記録した`CODEX_HOME`である。この実行のprocessの環境変数のCODEX_HOMEは読まない。sessionは、読んだ基点のscopeで判定する。
	const codexDirs =
		options.codexHome === undefined
			? [
					...new Set([
						resolve(deps.homeDir, ".codex"),
						...(await recordedCodexHomes(deps.homeDir)).map((home) =>
							resolve(home),
						),
					]),
				]
			: [resolve(options.codexHome)];
	const configDirOfSession = new Map<InsightsSession, string>();
	const claudeSessions = await readInsightsSessions({
		projectsDir: join(configDir, "projects"),
		modifiedSinceMs,
		git: deps.git,
	});
	for (const s of claudeSessions) configDirOfSession.set(s, resolve(configDir));
	const codexSessions: InsightsSession[] = [];
	for (const codexDir of codexDirs)
		for (const s of await readCodexInsightsSessions({
			codexDir,
			modifiedSinceMs,
			git: deps.git,
		})) {
			configDirOfSession.set(s, codexDir);
			codexSessions.push(s);
		}
	const all: InsightsSession[] = [...claudeSessions, ...codexSessions].sort(
		byStart,
	);
	// 分析して送るsessionは、hookと同じ判定関数で選ぶ: この端末が、このWorkspaceへ送ると判定したrepositoryのsessionである。
	const allowState = await readAllowState(
		deps.env,
		deps.homeDir,
		deps.managedFile,
	);
	const isSentHere = (s: InsightsSession, repository: string) => {
		const decision = decideRepository(
			allowState,
			{ repository, upstream: undefined },
			{
				agent: s.agent,
				configDir: configDirOfSession.get(s),
				isClientUnsupported: false,
				nowMs,
			},
		);
		return (
			decision.result === "send" && decision.workspaceId === access.workspaceId
		);
	};
	const connected = (s: InsightsSession) =>
		list !== undefined &&
		s.repository !== null &&
		list.repositories.has(s.repository) &&
		isSentHere(s, s.repository);
	const inScope = isLimited
		? all.filter(
				(s) => Date.parse(s.session.startedAt) >= rangeSinceMs && connected(s),
			)
		: all;
	const sendSinceMs = list
		? nowMs - list.sessionImportDays * DAY_MS
		: undefined;
	const sendableOf = (s: InsightsSession): boolean | null =>
		sendSinceMs === undefined
			? null
			: connected(s) && Date.parse(s.session.startedAt) >= sendSinceMs;

	// improvement-loop.md「提案の記録」: 根拠はすべて同じagentのsessionであり、帰属先はその中から決まる。
	const attributionSessions = new Map<string, AttributionSession>(
		inScope.map((s) => [
			s.session.sessionId,
			{
				sessionId: s.session.sessionId,
				startedAt: s.session.startedAt,
				sendable: sendableOf(s),
			},
		]),
	);
	const snapshot: SnapshotDeps = {
		homeDir: deps.homeDir,
		managedDir: deps.managedDir,
		env: trustedEnv,
		now: deps.now,
		codexManagedDir: deps.codexManagedDir,
	};
	const detected = await detectApplied(
		list
			? resolvePendingAttributions(
					await readProposals(paths.proposals),
					attributionSessions,
				)
			: await readProposals(paths.proposals),
		snapshot,
	);
	const { configs, servers } = await sessionConfigsFor(
		inScope,
		paths,
		snapshot,
		deps.git,
	);
	const analyzed: Analyzed[] = inScope.map((insights) => ({
		insights,
		sendable: sendableOf(insights),
		report: analyzeInsights(
			insights,
			mcpConfigOf(servers.get(configKey(insights)) ?? []),
			countProposals(detected, insights.session.sessionId),
		),
	}));
	const claudeCount = inScope.filter((s) => s.agent === "claude_code").length;
	const codexCount = analyzed.length - claudeCount;

	// 「前回の提案の前後」: 提案の`agent`のsessionで比べる（computeFollowups）。
	const { followups, ended } = computeFollowups(
		options.agent === undefined
			? detected
			: detected.filter((p) => p.agent === options.agent),
		analyzed.map(({ insights, report }) => ({
			agent: insights.agent,
			startedAt: insights.session.startedAt,
			report,
			usage: insights.usage,
		})),
		nowMs,
		isLimited ? rangeSinceMs : undefined,
	);
	// 「前回の提案の前後」: 後の期間が満了した要素を出力した`--json`の実行だけが、その時刻を記録する。
	const outputEnded = new Set(options.json ? ended : []);
	const proposals = detected.map((p) =>
		outputEnded.has(p.proposal_id)
			? { ...p, followup_output_at: new Date(nowMs).toISOString() }
			: p,
	);

	const output = {
		analyzer_version: ANALYZER_VERSION,
		parser_version: PARSER_VERSION,
		session_count: analyzed.length,
		sufficient: {
			claude_code: claudeCount >= MINIMUM_SESSIONS,
			codex: codexCount >= MINIMUM_SESSIONS,
		},
		repositories_fetched_at: list
			? new Date(list.fetchedAtMs).toISOString()
			: null,
		sessions: analyzed.map((a) => ({
			agent: a.insights.agent,
			agent_session_id: a.insights.session.sessionId,
			started_at: a.insights.session.startedAt,
			transcript_path: a.insights.transcriptPath,
			repository: a.insights.repository,
			sendable: a.sendable,
			report: a.report,
			usage: a.insights.usage,
		})),
		followups,
	};
	const isWritten = await Promise.all([
		writeJsonFile(paths.analysis, { version: 1, sessions: output.sessions }),
		writeProposals(paths.proposals, proposals),
		writeSessionConfigs(paths.sessionConfigs, configs),
	]).then(
		() => true,
		() => false,
	);
	if (!isWritten) notices.add("unwritable", INSIGHTS_MESSAGES.unwritable, 1);

	if (options.json) deps.stdout(`${asciiJson(output)}\n`);
	else if (!options.quiet) {
		deps.stdout(
			renderAnalysis(
				analyzed.map((a) => ({ report: a.report, usage: a.insights.usage })),
				{
					sessionCount: analyzed.length,
					analyzerVersion: ANALYZER_VERSION,
					parserVersion: PARSER_VERSION,
				},
			),
		);
		if (options.showReport)
			deps.stdout(
				`${asciiJson(
					analyzed.filter((a) => a.sendable === true).map((a) => a.report),
					2,
				)}\n`,
			);
	}

	// Codexの行は、`--agent`が無ければCodexのsessionがあるときだけ出す。Codexを使わない端末に出さないためである。
	if (options.agent !== "codex" && claudeCount < MINIMUM_SESSIONS)
		notices.add(
			"insufficientClaudeCode",
			INSIGHTS_MESSAGES.insufficientClaudeCode(claudeCount),
		);
	if (
		codexCount < MINIMUM_SESSIONS &&
		(options.agent === "codex" ||
			(options.agent === undefined && codexCount > 0))
	)
		notices.add(
			"insufficientCodex",
			INSIGHTS_MESSAGES.insufficientCodex(codexCount),
		);
	const lines = analyzed.reduce((sum, a) => sum + a.insights.lines, 0);
	const skipped = analyzed.reduce((sum, a) => sum + a.insights.skippedLines, 0);
	if (skipped > lines * SKIPPED_RATIO)
		notices.add(
			"partlyUnreadable",
			INSIGHTS_MESSAGES.partlyUnreadable(lines, skipped),
		);

	if (setting === "send" && list !== undefined) {
		const outOfRange = analyzed.filter(
			(a) => connected(a.insights) && !a.sendable,
		).length;
		if (outOfRange > 0)
			notices.add(
				"outOfRange",
				INSIGHTS_MESSAGES.outOfRange(list.sessionImportDays, outOfRange),
			);
		const notConnectedCount = analyzed.filter(
			(a) => !connected(a.insights),
		).length;
		if (options.all && notConnectedCount > 0)
			notices.add(
				"notConnected",
				INSIGHTS_MESSAGES.notConnected(notConnectedCount),
			);
		if (isWritten && !notices.has("unwritable")) {
			const isUnauthorized =
				list.source === "fetched" &&
				(await importBeforeSending(
					all,
					list,
					access,
					destination,
					deps,
					notices,
				));
			if (isUnauthorized) {
				const keys = new Set([
					...(await readUnsent(paths.unsent, destination)).map((u) =>
						reportKey(u.report),
					),
					...analyzed
						.filter((a) => a.sendable === true)
						.map((a) => reportKey(a.report)),
				]);
				const count = keys.size;
				await writeUnsent(paths.unsent, destination, []).catch(() => {});
				notices.add("keyUnusable", INSIGHTS_MESSAGES.keyUnusable(count), 3);
			} else
				await sendAnalysis(
					analyzed,
					list,
					access,
					destination,
					paths,
					deps,
					notices,
				);
		}
	}
	return notices.flush(deps.stderr);
}

// improvement-loop.md「`harnessforce insights`」の分析を行う呼び出し。
export function analyzeCommand(
	options: AnalyzeOptions,
	deps: InsightsDeps,
): Promise<number> {
	return runUntilStop(async () => {
		const access = await verifyCliAccess(deps, ACCESS_MESSAGES);
		const paths = insightsPaths(deps.homeDir);
		await ensureDir(paths.dir).catch(() =>
			stopWith(INSIGHTS_MESSAGES.unwritable),
		);
		const release = await acquireInsightsLock(paths.lock, deps).catch(() =>
			stopWith(INSIGHTS_MESSAGES.unwritable),
		);
		if (!release) return stopWith(INSIGHTS_MESSAGES.locked);
		try {
			return await analyzeUnderLock(options, access, paths, deps);
		} finally {
			await release();
		}
	}, deps.stderr);
}
