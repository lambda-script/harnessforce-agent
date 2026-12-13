import { join, resolve } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { withoutExtras } from "@harnessforce/agent-core/url";
import type { Agent } from "../allow/choices.js";
import { deleteCopy, writeCopy } from "../allow/copy.js";
import type { Decision } from "../allow/decide.js";
import { notImportedLine } from "../allow/messages.js";
import {
	type AllowState,
	decideRepository,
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
import {
	DESTINATION_MISMATCH_MESSAGE,
	LOGIN_MESSAGES,
	NOT_LOGGED_IN_MESSAGE,
} from "../shared/messages.js";
import { runUntilStop, stopWith } from "../shared/stop.js";
import { printable } from "../shared/terminal.js";
import type { ImportArgs } from "./args.js";
import {
	fetchSessionImportDays,
	listAssignedRepositories,
	type ReadOutcome,
} from "./read-api.js";
import { recordBase } from "./record-base.js";
import { type SendResult, sendSessions, sendWorkLocations } from "./send.js";
import {
	type NotImported,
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
const NOT_IMPORTED_LABELS = [
	["alreadySent", "already sent"],
	["outOfRange", "outside the period"],
	["outsideGit", "outside a git repository"],
	["notConnected", "in a repository not assigned to a project"],
] as const;

type Breakdown = Record<(typeof NOT_IMPORTED_LABELS)[number][0], number>;

function breakdownLine(breakdown: Breakdown): string | undefined {
	const parts = NOT_IMPORTED_LABELS.filter(([key]) => breakdown[key] > 0).map(
		([key, label]) => `${label} ${breakdown[key]}`,
	);
	return parts.length > 0
		? `Sessions not imported: ${parts.join(", ")}`
		: undefined;
}

type Notes = {
	breakdown: Breakdown;
	repositoryLines: string[];
	// 内訳とは別の専用の表示が出たか。
	otherNoticeShown: boolean;
	connectedCount: number;
};

function reportNotImported(
	imported: number,
	notes: Notes,
	deps: ImportDeps,
): void {
	const line = breakdownLine(notes.breakdown);
	if (line) deps.stdout(`${line}\n`);
	if (imported > 0) return;
	if (notes.breakdown.notConnected > 0)
		deps.stdout(
			`${notes.connectedCount === 0 ? MESSAGES.connectNone : MESSAGES.connectOther}\n`,
		);
	else if (!line && !notes.otherNoticeShown)
		deps.stdout(`${MESSAGES.nothingFound}\n`);
}

const printRepositories = (lines: string[], deps: ImportDeps) => {
	if (lines.length > 0) deps.stdout(`${lines.join("\n")}\n`);
};

function report(result: SendResult, notes: Notes, deps: ImportDeps): number {
	switch (result.kind) {
		case "done":
			deps.stdout(`Sessions imported: ${result.imported}\n`);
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

const sumNotImported = (a: NotImported, b: NotImported): NotImported => ({
	outOfRange: a.outOfRange + b.outOfRange,
	outsideGit: a.outsideGit + b.outsideGit,
	notConnected: a.notConnected + b.notConnected,
});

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

// このWorkspaceへ送ると判定したrepository。hookと同じ判定関数で、agentごとに決める。
// configDirは読む記録の基点で、その基点のscopeで判定する（client-collection-control.md「config directoryごとの設定」）。
function sentRepositories(
	state: AllowState,
	workspaceId: string,
	agent: Agent,
	configDir: string,
	nowMs: number,
): Set<string> {
	const copy = state.workspaces.find(
		(w) => w.workspaceId === workspaceId,
	)?.copy;
	const repositories = [...(copy?.repositories.keys() ?? [])];
	return new Set(
		repositories.filter((repository) => {
			const decision = decideRepository(
				state,
				{ repository, upstream: undefined },
				{ agent, configDir, isClientUnsupported: false, nowMs },
			);
			return decision.result === "send" && decision.workspaceId === workspaceId;
		}),
	);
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

async function importInto(
	state: AllowState,
	{ access, readFetch }: WorkspaceAccess,
	args: ImportArgs,
	deps: ImportDeps,
): Promise<WorkspaceOutcome> {
	// 状態fileの記録は、Workspaceとingestの送信先の組ごとに分ける。
	const destination: Destination = {
		workspaceId: access.workspaceId,
		endpoint: withoutExtras(access.ingest),
	};
	const days = unwrap(
		await fetchSessionImportDays(
			access.readApiBase,
			access.accessToken,
			readFetch,
		),
	);
	const sinceMs = deps.now() - days * DAY_MS;
	const sentBy = (agent: Agent, configDir: string) =>
		sentRepositories(
			state,
			access.workspaceId,
			agent,
			resolve(configDir),
			deps.now(),
		);
	const claudeDir = await recordBase(deps, args.claudeConfigDir);
	const claude = await scanSessions({
		projectsDir: join(claudeDir, "projects"),
		sinceMs,
		connected: sentBy("claude_code", claudeDir),
		git: deps.git,
	});
	// Codexの記録の基点は、利用者が`--codex-home`で明示した場所か`~/.codex`とする。processの環境変数のCODEX_HOMEは、repositoryのsettingsが書き換えられるため読まない。
	const codexDir = args.codexHome ?? join(deps.homeDir, ".codex");
	const codex = await scanCodexSessions({
		codexDir,
		sinceMs,
		connected: sentBy("codex", codexDir),
		git: deps.git,
		...(deps.zstd ? { zstd: deps.zstd } : {}),
	});
	const skippedLines = claude.skippedLines + codex.skippedLines;
	const skippedFiles = claude.skippedFiles + codex.skippedFiles;
	if (skippedLines > 0 || skippedFiles > 0)
		deps.stdout(
			`Skipped ${skippedLines} unreadable line(s) and ${skippedFiles} unreadable file(s)\n`,
		);
	if (codex.unextractable > 0)
		deps.stdout(
			`Did not import ${codex.unextractable} Codex session(s) whose model or token count could not be read\n`,
		);
	if (codex.compressed > 0)
		deps.stdout(
			`Did not import ${codex.compressed} compressed Codex session record(s) because Node.js ${(deps.zstd ?? runtimeZstd).version} cannot read them. Node.js 22.15 or later (23.8 or later on 23.x) can\n`,
		);
	const scanned = [...claude.sessions, ...codex.sessions];
	const statePath = importStatePath(deps.homeDir);
	const sent = await readSentSessions(statePath, destination);
	const unsent = scanned.filter((s) => !sent.has(sessionStateKey(s)));
	const result = await sendSessions({
		endpoint: access.ingest,
		ingestKey: access.ingestKey,
		sessions: unsent,
		fetch: deps.fetch,
		sleep: deps.sleep,
		record: (ids) =>
			recordSentSessions(statePath, destination, ids).catch(() =>
				stopWith(MESSAGES.stateFailed),
			),
	});
	// correlation.md「sessionの作業位置」: 送り終えたsessionを含め、取り込む対象のsessionの作業位置を送る。前の版のimportで
	// 送り終えたsessionも、作業位置はこの実行で送られる。sessionの送信を途中で止めた場合は送らない。
	const locations =
		result.kind === "done"
			? await sendWorkLocations({
					endpoint: access.ingest,
					ingestKey: access.ingestKey,
					locations: [...claude.locations, ...codex.locations],
					fetch: deps.fetch,
					sleep: deps.sleep,
				})
			: undefined;
	// ingestの401: 本人による失効とMembershipの削除を区別できないため、写しを消して送らない。
	if (result.kind === "unauthorized" || locations?.kind === "unauthorized")
		await deleteCopy(deps.homeDir, access.workspaceId).catch(() => undefined);
	const copy = state.workspaces.find(
		(w) => w.workspaceId === access.workspaceId,
	)?.copy;
	const assignedCount = copy?.repositories.size ?? 0;
	const notImported = {
		alreadySent: scanned.length - unsent.length,
		...sumNotImported(claude.notImported, codex.notImported),
	};
	const repositories = buildRepositoryRows({
		workspaceId: access.workspaceId,
		scanned,
		alreadySent: sent,
		invalid: result.kind === "done" ? result.invalidSessions : [],
		byRepository: [claude.byRepository, codex.byRepository],
		projectKeyOf: (repository) =>
			copy?.repositories.get(repository)?.projectKey,
	});
	const code = report(
		result,
		{
			breakdown: notImported,
			repositoryLines: repositoryLines(repositories),
			otherNoticeShown:
				skippedLines > 0 ||
				skippedFiles > 0 ||
				codex.unextractable > 0 ||
				codex.compressed > 0,
			connectedCount: assignedCount,
		},
		deps,
	);
	const summary: WorkspaceSummary | undefined =
		result.kind === "done"
			? {
					workspaceId: access.workspaceId,
					imported: result.imported,
					invalid: result.invalid,
					skippedLines,
					skippedFiles,
					notImported: {
						...notImported,
						unextractable: codex.unextractable,
						compressed: codex.compressed,
					},
					repositories,
				}
			: undefined;
	// セッションは送り終えて状態fileに記録済みのため、作業位置の送信が失敗しても内訳は残す。
	if (locations?.kind === "unauthorized") {
		deps.stderr(`${MESSAGES.revoked}\n`);
		return { code: 1, summary };
	}
	if (locations?.kind === "failed") {
		deps.stderr(`${MESSAGES.sendFailed}\n`);
		return { code: 1, summary };
	}
	return { code, summary };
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
	const opened: WorkspaceAccess[] = [];
	for (const workspaceId of workspaceIds)
		opened.push(await openWorkspace(workspaceId, printed));
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	const blocked = deviceBlock(state, deps.now());
	if (blocked) stopWith(notImportedLine(blocked));
	let code = 0;
	const summaries: WorkspaceSummary[] = [];
	for (const workspace of opened) {
		if (opened.length > 1)
			printed.stdout(`Workspace ${printable(workspace.access.workspaceId)}:\n`);
		const outcome = await importInto(state, workspace, args, printed);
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
