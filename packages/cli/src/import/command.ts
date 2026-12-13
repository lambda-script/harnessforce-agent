import { join, resolve } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { withoutExtras } from "@harnessforce/agent-core/url";
import type {
	SessionImport,
	SessionRegistration,
	SessionWorkLocation,
} from "@harnessforce/semconv";
import type { Agent } from "../allow/choices.js";
import { deleteCopy, writeCopy } from "../allow/copy.js";
import type { Decision } from "../allow/decide.js";
import { notImportedLine } from "../allow/messages.js";
import {
	type AllowState,
	decideRepository,
	type Identified,
	loggedInWorkspaceIds,
	readAllowState,
} from "../allow/state.js";
import {
	type AccessMessages,
	type CliAccess,
	verifyCliAccess,
} from "../credentials/access.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { Keychain } from "../credentials/keychain.js";
import { type Locale, localeOf } from "../shared/locale.js";
import {
	DESTINATION_MISMATCH_MESSAGE,
	LOGIN_MESSAGES,
	NOT_LOGGED_IN_MESSAGE,
} from "../shared/messages.js";
import { runUntilStop, stopWith } from "../shared/stop.js";
import { printable } from "../shared/terminal.js";
import type { ImportArgs } from "./args.js";
import { createLocator, workLocationElements } from "./attribution.js";
import {
	fetchSessionImportDays,
	listAssignedRepositories,
	type ReadOutcome,
} from "./read-api.js";
import { recordBase } from "./record-base.js";
import {
	type ElementsResult,
	type SendResult,
	sendRegistrations,
	sendSessions,
	sendWorkLocations,
} from "./send.js";
import {
	type CodexScan,
	type PlannedSession,
	type SessionScan,
	scanCodexSessions,
	scanSessions,
} from "./sessions.js";
import {
	type Destination,
	importStatePath,
	readSentSessions,
	recordSentSessions,
	sessionStateKey,
} from "./state.js";
import {
	buildRepositoryRows,
	repositoryLines,
	summaryJson,
	type WorkspaceSummary,
} from "./summary.js";
import { runtimeZstd, type ZstdRuntime } from "./zstd.js";

export type ImportDeps = {
	// 組織が配る`/etc/harnessforce/managed.json`の場所（`managedFileFor`）。読まない端末（Windows）とtestでは無い。
	managedFile: string | undefined;
	env: Env;
	keychain: Keychain;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	fetch: Fetch;
	homeDir: string;
	managedDir: string;
	defaultUrl: string;
	git: RunGit;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
	// testがzstdを展開できないNode.jsを再現するためのもの。省けば実行中のNode.jsを使う。
	zstd?: ZstdRuntime;
};

const DAY_MS = 24 * 60 * 60 * 1000;

// correlation.md「session import」「CLIの宛先の決め方」「CLI」が定める文言。
const MESSAGES = {
	invalidUrl: "The connection URL is invalid",
	keychainUnavailable: LOGIN_MESSAGES.keychainUnavailable,
	readFailed:
		"Communication with Harnessforce failed. Run `harnessforce import` again",
	sendFailed:
		"Communication with Harnessforce failed. Run `harnessforce import` again to resume importing",
	revoked: "Your ingest key has been revoked. Run `harnessforce login`",
	loginExpired: "Your login has expired. Run `harnessforce login`",
	stateFailed: "Could not save the import state",
	connectNone:
		"No GitHub repository is assigned to a project. Connect the GitHub App and assign repositories to a project in Harnessforce to import sessions with `harnessforce import`",
	connectOther:
		"The session's repository is not assigned to a project. Connect it to the GitHub App and assign it to a project in Harnessforce to import it with `harnessforce import`",
	nothingFound: "No session records to import were found",
} as const;

const limitMessage = {
	monthly_event_limit: (count: number) =>
		`Could not import ${count} session(s) because the monthly event limit was reached. Run \`harnessforce import\` again after the limit is lifted to resume importing`,
	workspace_read_only: (count: number) =>
		`Could not import ${count} session(s) because the Workspace is view-only. Run \`harnessforce import\` again after view-only mode is lifted to resume importing`,
};

const ACCESS_MESSAGES: AccessMessages = {
	keychainUnavailable: MESSAGES.keychainUnavailable,
	loginRequired: NOT_LOGGED_IN_MESSAGE,
	destinationMismatch: DESTINATION_MISMATCH_MESSAGE,
	invalidUrl: MESSAGES.invalidUrl,
	apiTokenMissing: NOT_LOGGED_IN_MESSAGE,
};

function unwrap<T>(outcome: ReadOutcome<T>): T {
	if (outcome.kind === "ok") return outcome.value;
	// 401はrefreshしても使えるaccess tokenを得られなかった場合だけ届く。
	return stopWith(
		outcome.kind === "unauthorized"
			? MESSAGES.loginExpired
			: MESSAGES.readFailed,
	);
}

// correlation.md「session import」の取り込まなかったsessionの内訳。1件以上の理由だけを、決まった順で示す。
const NOT_IMPORTED_KEYS = [
	"alreadySent",
	"outOfRange",
	"outsideGit",
	"notSent",
] as const;

const NOT_IMPORTED_LABELS: Record<
	Locale,
	Record<(typeof NOT_IMPORTED_KEYS)[number], string>
> = {
	en: {
		alreadySent: "already sent",
		outOfRange: "outside the period",
		outsideGit: "outside a git repository",
		notSent: "only in repositories that are not sent",
	},
	ja: {
		alreadySent: "送信済み",
		outOfRange: "期間外",
		outsideGit: "Git repositoryの外",
		notSent: "送らないrepositoryだけで作業",
	},
};

type Breakdown = Record<(typeof NOT_IMPORTED_KEYS)[number], number>;

function breakdownLine(
	breakdown: Breakdown,
	locale: Locale,
): string | undefined {
	const parts = NOT_IMPORTED_KEYS.filter((key) => breakdown[key] > 0).map(
		(key) => `${NOT_IMPORTED_LABELS[locale][key]} ${breakdown[key]}`,
	);
	if (parts.length === 0) return undefined;
	return locale === "ja"
		? `取り込まなかったsession: ${parts.join("、")}`
		: `Sessions not imported: ${parts.join(", ")}`;
}

type Notes = {
	breakdown: Breakdown;
	repositoryLines: string[];
	// 内訳とは別の専用の表示が出たか。
	otherNoticeShown: boolean;
	connectedCount: number;
	// 送らない理由がProjectに割り当てていないrepositoryを含むか。割り当てを促す案内はこのときだけ示す。
	hasUnassigned: boolean;
	// 費用は別のWorkspaceで数え、このWorkspaceへ作業の証拠を送ったsessionがあるか。あれば割り当てを促す案内を示さない。
	hasLinked: boolean;
	// 取り込む範囲の記録が1件でもあるか。別のWorkspaceへ帰属したsessionだけの場合も、記録は見つかっている。
	hasRecords: boolean;
	locale: Locale;
};

const CONNECT_JA = {
	connectNone:
		"Projectに割り当てたGitHubのrepositoryがありません。GitHub Appを接続し、HarnessforceでrepositoryをProjectに割り当ててから、`harnessforce import`でsessionを取り込んでください",
	connectOther:
		"sessionのrepositoryはProjectに割り当てられていません。GitHub Appに接続し、HarnessforceでProjectに割り当ててから、`harnessforce import`で取り込んでください",
} as const;

function reportNotImported(
	imported: number,
	notes: Notes,
	deps: ImportDeps,
): void {
	const line = breakdownLine(notes.breakdown, notes.locale);
	if (line) deps.stdout(`${line}\n`);
	if (imported > 0 || notes.hasLinked) return;
	if (notes.hasUnassigned) {
		const hints = notes.locale === "ja" ? CONNECT_JA : MESSAGES;
		deps.stdout(
			`${notes.connectedCount === 0 ? hints.connectNone : hints.connectOther}\n`,
		);
	} else if (!line && !notes.otherNoticeShown && !notes.hasRecords)
		deps.stdout(`${MESSAGES.nothingFound}\n`);
}

const printRepositories = (lines: string[], deps: ImportDeps) => {
	if (lines.length > 0) deps.stdout(`${lines.join("\n")}\n`);
};

function report(result: SendResult, notes: Notes, deps: ImportDeps): number {
	switch (result.kind) {
		case "done":
			deps.stdout(
				notes.locale === "ja"
					? `取り込んだsession: ${result.imported}\n`
					: `Sessions imported: ${result.imported}\n`,
			);
			if (result.invalid > 0)
				deps.stdout(
					`Could not import ${result.invalid} session(s) because their format is invalid\n`,
				);
			reportNotImported(
				result.imported,
				{
					...notes,
					otherNoticeShown: notes.otherNoticeShown || result.invalid > 0,
				},
				deps,
			);
			printRepositories(notes.repositoryLines, deps);
			return 0;
		case "limited":
			deps.stderr(`${limitMessage[result.reason](result.notImported)}\n`);
			return 1;
		case "unauthorized":
			deps.stderr(`${MESSAGES.revoked}\n`);
			return 1;
		case "failed":
			deps.stderr(`${MESSAGES.sendFailed}\n`);
			return 1;
	}
}

type WorkspaceAccess = {
	access: CliAccess;
	readFetch: Fetch;
};

// 確かめる順（correlation.md「CLI」）を通し、許可の写しを取得し直す。401では写しを消し、送らない。
async function openWorkspace(
	workspaceId: string,
	deps: ImportDeps,
): Promise<WorkspaceAccess> {
	const access = await verifyCliAccess(deps, ACCESS_MESSAGES, workspaceId);
	// sessionは、access tokenの期限切れと401でrefreshしたtokenへAuthorizationを置き換える。
	const readFetch = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId,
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
	if (assigned.kind === "unauthorized")
		await deleteCopy(deps.homeDir, workspaceId).catch(() => undefined);
	await writeCopy(
		deps.homeDir,
		workspaceId,
		unwrap(assigned),
		deps.now(),
	).catch(() => stopWith(MESSAGES.stateFailed));
	return { access, readFetch };
}

// repositoryに依らず、この端末から何も送らない理由（構成を選んでいない、対象のagentが無い）。
function deviceBlock(state: AllowState, nowMs: number): Decision | undefined {
	const decision = decideRepository(
		state,
		{ repository: undefined, upstream: undefined },
		{ agent: undefined, isClientUnsupported: false, nowMs },
	);
	return decision.result === "unidentified" ? undefined : decision;
}

type WorkspaceOutcome = { code: number; summary?: WorkspaceSummary };

type Scanned = {
	claude: SessionScan;
	codex: CodexScan;
};

type OpenedWorkspace = WorkspaceAccess & { sinceMs: number };

// session-scope.md「別のWorkspace」: 帰属先と別のWorkspaceへは、そのWorkspaceで最初に観測したrepositoryとbranchで登録する。
function registrationFor(
	session: PlannedSession,
	workspaceId: string,
	costWorkspaceId: string | undefined,
): SessionRegistration | undefined {
	const evidence = session.evidence.get(workspaceId);
	if (!evidence || costWorkspaceId === workspaceId) return undefined;
	return {
		agent: session.agent,
		agent_session_id: session.sessionId,
		source: "import",
		repository: evidence.first.repository,
		...(evidence.first.branch ? { branch: evidence.first.branch } : {}),
		started_at: session.startedAt,
	};
}

function locationsFor(
	session: PlannedSession,
	workspaceId: string,
	costWorkspaceId: string | undefined,
): SessionWorkLocation[] {
	const evidence = session.evidence.get(workspaceId);
	if (!evidence) return [];
	const { attribution, item } = session;
	// 費用を前の実行で別の帰属先へ送ったsessionは、その時の登録の組が分からないため、組をすべて送る。
	const registered =
		costWorkspaceId !== attribution?.workspaceId
			? undefined
			: attribution?.workspaceId === workspaceId
				? item?.branch === undefined
					? undefined
					: { repository: attribution.repository, branch: item.branch }
				: evidence.first.branch === undefined
					? undefined
					: {
							repository: evidence.first.repository,
							branch: evidence.first.branch,
						};
	return workLocationElements(
		session.agent,
		session.sessionId,
		evidence,
		registered,
	);
}

// 帰属先の無いsessionは、どこへも送らない（session-scope.md「import」）。
const sendable = (sessions: readonly PlannedSession[], sinceMs: number) =>
	sessions.filter(
		(s) => s.attribution !== undefined && Date.parse(s.endedAt) >= sinceMs,
	);

async function importInto(
	state: AllowState,
	workspace: OpenedWorkspace,
	scanned: Scanned,
	costSentTo: ReadonlyMap<string, string>,
	deps: ImportDeps,
	locale: Locale,
): Promise<WorkspaceOutcome> {
	const { access, sinceMs } = workspace;
	const { claude, codex } = scanned;
	const workspaceId = access.workspaceId;
	// 状態fileの記録は、Workspaceとingestの送信先の組ごとに分ける。
	const destination: Destination = {
		workspaceId,
		endpoint: withoutExtras(access.ingest),
	};
	const skippedLines = claude.skippedLines + codex.skippedLines;
	const skippedFiles = claude.skippedFiles + codex.skippedFiles;
	if (skippedLines > 0 || skippedFiles > 0)
		deps.stdout(
			`Skipped ${skippedLines} unreadable line(s) and ${skippedFiles} unreadable file(s)\n`,
		);
	const unextractable = codex.unextractable.filter(
		(u) =>
			u.decision.result === "send" && u.decision.workspaceId === workspaceId,
	).length;
	if (unextractable > 0)
		deps.stdout(
			`Did not import ${unextractable} Codex session(s) whose model or token count could not be read\n`,
		);
	if (codex.compressed > 0)
		deps.stdout(
			`Did not import ${codex.compressed} compressed Codex session record(s) because Node.js ${(deps.zstd ?? runtimeZstd).version} cannot read them. Node.js 22.15 or later (23.8 or later on 23.x) can\n`,
		);
	const all = [...claude.sessions, ...codex.sessions];
	// このWorkspaceより長い範囲で読んだsessionのうち、このWorkspaceの範囲の前に終わったもの。
	const earlier = all.filter((s) => Date.parse(s.endedAt) < sinceMs);
	const inRange = all.filter((s) => Date.parse(s.endedAt) >= sinceMs);
	const targets = sendable(inRange, sinceMs);
	// 費用は1つのWorkspaceにだけ数える。前の実行で費用を送ったWorkspaceがあれば、割り当てや同意が変わって帰属先が変わっても
	// そのWorkspaceを帰属先のままとし、新しい帰属先へは登録と作業の証拠だけを送る。
	const costWorkspaceOf = (s: PlannedSession) =>
		costSentTo.get(
			sessionStateKey({ agent: s.agent, agent_session_id: s.sessionId }),
		) ?? s.attribution?.workspaceId;
	const items = targets
		.filter((s) => costWorkspaceOf(s) === workspaceId)
		.flatMap((s): SessionImport[] => (s.item ? [s.item] : []));
	const statePath = importStatePath(deps.homeDir);
	const sent = await readSentSessions(statePath, destination);
	const unsent = items.filter((s) => !sent.has(sessionStateKey(s)));
	const transport = {
		endpoint: access.ingest,
		ingestKey: access.ingestKey,
		fetch: deps.fetch,
		sleep: deps.sleep,
	};
	const result = await sendSessions({
		...transport,
		sessions: unsent,
		record: (ids) =>
			recordSentSessions(statePath, destination, ids).catch(() =>
				stopWith(MESSAGES.stateFailed),
			),
	});
	// correlation.md「sessionの作業位置」: 送り終えたsessionを含め、取り込む対象のsessionの作業位置とcommitを送る。帰属先が別の
	// Workspaceのsessionは、登録と作業の証拠だけを送る。sessionの送信を途中で止めた場合は送らない。
	let evidence: ElementsResult | undefined;
	if (result.kind === "done") {
		evidence = await sendRegistrations({
			...transport,
			registrations: targets.flatMap(
				(s) => registrationFor(s, workspaceId, costWorkspaceOf(s)) ?? [],
			),
		});
		if (evidence.kind === "done")
			evidence = await sendWorkLocations({
				...transport,
				locations: targets.flatMap((s) =>
					locationsFor(s, workspaceId, costWorkspaceOf(s)),
				),
			});
	}
	// ingestの401: 本人による失効とMembershipの削除を区別できないため、写しを消して送らない。
	if (result.kind === "unauthorized" || evidence?.kind === "unauthorized")
		await deleteCopy(deps.homeDir, workspaceId).catch(() => undefined);
	const copy = state.workspaces.find(
		(w) => w.workspaceId === workspaceId,
	)?.copy;
	const assignedCount = copy?.repositories.size ?? 0;
	const notImported = {
		alreadySent: items.length - unsent.length,
		outOfRange:
			claude.notImported.outOfRange +
			codex.notImported.outOfRange +
			earlier.length,
		outsideGit: claude.notImported.outsideGit + codex.notImported.outsideGit,
		notSent:
			inRange.filter((s) => s.attribution === undefined).length +
			codex.unextractable.filter((u) => u.decision.result !== "send").length,
	};
	const repositories = buildRepositoryRows({
		workspaceId,
		sessions: inRange,
		unextractable: codex.unextractable,
		alreadySent: sent,
		invalid: result.kind === "done" ? result.invalidSessions : [],
		projectKeyOf: (repository) =>
			copy?.repositories.get(repository)?.projectKey,
	});
	const code = report(
		result,
		{
			breakdown: notImported,
			repositoryLines: repositoryLines(repositories, locale),
			otherNoticeShown:
				skippedLines > 0 ||
				skippedFiles > 0 ||
				unextractable > 0 ||
				codex.compressed > 0,
			connectedCount: assignedCount,
			hasRecords: inRange.length > 0,
			hasUnassigned: repositories.some(
				(row) => (row.notSent.not_assigned ?? 0) > 0,
			),
			hasLinked: repositories.some((row) => row.linked > 0),
			locale,
		},
		deps,
	);
	const summary: WorkspaceSummary | undefined =
		result.kind === "done"
			? {
					workspaceId,
					imported: result.imported,
					invalid: result.invalid,
					skippedLines,
					skippedFiles,
					notImported: {
						...notImported,
						unextractable,
						compressed: codex.compressed,
					},
					repositories,
				}
			: undefined;
	// セッションは送り終えて状態fileに記録済みのため、作業の証拠の送信が失敗しても内訳は残す。
	if (evidence?.kind === "unauthorized") {
		deps.stderr(`${MESSAGES.revoked}\n`);
		return { code: 1, summary };
	}
	if (evidence?.kind === "failed") {
		deps.stderr(`${MESSAGES.sendFailed}\n`);
		return { code: 1, summary };
	}
	return { code, summary };
}

// sessionの記録の鍵から、前の実行でそのsessionの費用を送ったWorkspaceへの対応。
async function costDestinations(
	opened: readonly OpenedWorkspace[],
	homeDir: string,
): Promise<Map<string, string>> {
	const statePath = importStatePath(homeDir);
	const costSentTo = new Map<string, string>();
	for (const { access } of opened) {
		const sent = await readSentSessions(statePath, {
			workspaceId: access.workspaceId,
			endpoint: withoutExtras(access.ingest),
		});
		for (const key of sent)
			if (!costSentTo.has(key)) costSentTo.set(key, access.workspaceId);
	}
	return costSentTo;
}

async function scanAll(
	state: AllowState,
	sinceMs: number,
	args: ImportArgs,
	deps: ImportDeps,
): Promise<Scanned> {
	const locator = createLocator(deps.git);
	// configDirは読む記録の基点で、その基点のscopeで判定する（client-collection-control.md「config directoryごとの設定」）。
	const decideFor =
		(agent: Agent, configDir: string) => (located: Identified) =>
			decideRepository(state, located, {
				agent,
				configDir: resolve(configDir),
				isClientUnsupported: false,
				nowMs: deps.now(),
			});
	const claudeDir = await recordBase(deps, args.claudeConfigDir);
	const claude = await scanSessions({
		projectsDir: join(claudeDir, "projects"),
		sinceMs,
		locator,
		decide: decideFor("claude_code", claudeDir),
	});
	// Codexの記録の基点は、利用者が`--codex-home`で明示した場所か`~/.codex`とする。processの環境変数のCODEX_HOMEは、repositoryのsettingsが書き換えられるため読まない。
	const codexDir = args.codexHome ?? join(deps.homeDir, ".codex");
	const codex = await scanCodexSessions({
		codexDir,
		sinceMs,
		locator,
		decide: decideFor("codex", codexDir),
		...(deps.zstd ? { zstd: deps.zstd } : {}),
	});
	return { claude, codex };
}

/**
 * 送るWorkspaceは、取り込むsessionのrepositoryごとに、hookと同じ規則で決める（correlation.md「CLI」）。login済みのWorkspaceごとに、
 * この端末がそのWorkspaceへ送ると判定したrepositoryのsessionだけを取り込む。
 */
async function runImport(args: ImportArgs, deps: ImportDeps): Promise<number> {
	// --jsonのstdoutは最後の1つのobjectだけにするため、人向けの行は出さない。
	const printed = args.json ? { ...deps, stdout: () => {} } : deps;
	const workspaceIds = await loggedInWorkspaceIds(deps.env, deps.homeDir);
	// login済みのWorkspaceが無い端末も、keychainを使えない文言と宛先の違いの文言を従来の順で示す。
	if (workspaceIds.length === 0)
		await verifyCliAccess(printed, ACCESS_MESSAGES);
	const opened: OpenedWorkspace[] = [];
	for (const workspaceId of workspaceIds) {
		const workspace = await openWorkspace(workspaceId, printed);
		const days = unwrap(
			await fetchSessionImportDays(
				workspace.access.readApiBase,
				workspace.access.accessToken,
				workspace.readFetch,
			),
		);
		opened.push({ ...workspace, sinceMs: deps.now() - days * DAY_MS });
	}
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	const blocked = deviceBlock(state, deps.now());
	if (blocked) stopWith(notImportedLine(blocked));
	// 記録は1回だけ読む。範囲はWorkspaceごとに違うため、最も長い範囲で読み、Workspaceごとに絞る。
	const scanned = await scanAll(
		state,
		Math.min(...opened.map((w) => w.sinceMs)),
		args,
		deps,
	);
	const locale = localeOf(deps.env);
	const costSentTo = await costDestinations(opened, deps.homeDir);
	let code = 0;
	const summaries: WorkspaceSummary[] = [];
	for (const workspace of opened) {
		if (opened.length > 1)
			printed.stdout(`Workspace ${printable(workspace.access.workspaceId)}:\n`);
		const outcome = await importInto(
			state,
			workspace,
			scanned,
			costSentTo,
			printed,
			locale,
		);
		code = Math.max(code, outcome.code);
		if (outcome.summary) summaries.push(outcome.summary);
	}
	if (args.json) deps.stdout(`${summaryJson(summaries)}\n`);
	return code;
}

// correlation.md「session import」の`harnessforce import`。
export function importCommand(
	args: ImportArgs,
	deps: ImportDeps,
): Promise<number> {
	return runUntilStop(() => runImport(args, deps), deps.stderr);
}
