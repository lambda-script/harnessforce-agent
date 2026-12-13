import type { SessionImport } from "@harnessforce/semconv";
import { HOLD_REASONS } from "../allow/attribution.js";
import type { DecisionResult } from "../allow/decide.js";
import type { Locale } from "../shared/locale.js";
import { printable } from "../shared/terminal.js";
import type { PlannedSession, Unextractable } from "./sessions.js";
import { sessionStateKey } from "./state.js";

// session-scope.md「import」: repositoryごとに、取り込んだsessionの数と、取り込まなかった理由ごとの数を示す。

type NotSentReason = Exclude<DecisionResult, "send">;

// repositoryごとの結果。送り先は、この端末がそのWorkspaceへ送ると判定したrepositoryだけが持つ。
export type RepositoryRow = {
	repository: string;
	workspaceId: string | null;
	projectKey: string | null;
	imported: number;
	alreadySent: number;
	invalid: number;
	// 費用を別のrepositoryで数え、このrepositoryには作業の証拠（作業位置とcommit）だけを送ったsession。
	linked: number;
	// この端末が送らないrepositoryのsessionの、判定の結果ごとの数。
	notSent: Partial<Record<NotSentReason, number>>;
	unextractable: number;
};

export type WorkspaceSummary = {
	workspaceId: string;
	imported: number;
	invalid: number;
	skippedLines: number;
	skippedFiles: number;
	notImported: {
		alreadySent: number;
		outOfRange: number;
		outsideGit: number;
		notSent: number;
		unextractable: number;
		compressed: number;
	};
	repositories: RepositoryRow[];
};

type BuildOptions = {
	workspaceId: string;
	// 範囲内のsession。帰属先と作業の証拠を持つ。
	sessions: readonly PlannedSession[];
	unextractable: readonly Unextractable[];
	alreadySent: ReadonlySet<string>;
	// この回に送ったsessionのうち受け付けられなかったもの。
	invalid: readonly SessionImport[];
	projectKeyOf: (repository: string) => string | undefined;
};

const emptyRow = (repository: string): RepositoryRow => ({
	repository,
	workspaceId: null,
	projectKey: null,
	imported: 0,
	alreadySent: 0,
	invalid: 0,
	linked: 0,
	notSent: {},
	unextractable: 0,
});

const countNotSent = (row: RepositoryRow, reason: NotSentReason) => {
	row.notSent[reason] = (row.notSent[reason] ?? 0) + 1;
};

/** 送らないrepositoryのsessionの数。 */
const notSentTotal = (row: RepositoryRow) =>
	Object.values(row.notSent).reduce((sum, n) => sum + (n ?? 0), 0);

/**
 * このWorkspaceへ送ると判定したrepositoryと、どこへも送らないrepositoryの行。別のWorkspaceへ送るrepositoryは、そのWorkspaceの
 * 行に示す。repositoryの名前順にし、同じ入力から同じ出力にする。
 */
export function buildRepositoryRows(options: BuildOptions): RepositoryRow[] {
	const rows = new Map<string, RepositoryRow>();
	const rowOf = (repository: string) => {
		const row = rows.get(repository) ?? emptyRow(repository);
		rows.set(repository, row);
		return row;
	};
	const invalidKeys = new Set(options.invalid.map(sessionStateKey));
	for (const session of options.sessions)
		for (const [repository, decision] of session.touched) {
			if (decision.result !== "send") {
				countNotSent(rowOf(repository), decision.result);
				continue;
			}
			if (decision.workspaceId !== options.workspaceId) continue;
			const row = rowOf(repository);
			const { attribution, item } = session;
			const isAttributed =
				item !== undefined &&
				attribution?.workspaceId === options.workspaceId &&
				attribution.repository === repository;
			if (!isAttributed) {
				row.linked += 1;
				continue;
			}
			const key = sessionStateKey(item);
			if (options.alreadySent.has(key)) row.alreadySent += 1;
			else if (invalidKeys.has(key)) row.invalid += 1;
			else row.imported += 1;
		}
	for (const { repository, decision } of options.unextractable) {
		if (decision.result !== "send")
			countNotSent(rowOf(repository), decision.result);
		else if (decision.workspaceId === options.workspaceId)
			rowOf(repository).unextractable += 1;
	}
	return [...rows.values()]
		.map((row) => {
			const isSent =
				row.imported +
					row.alreadySent +
					row.invalid +
					row.unextractable +
					row.linked >
				0;
			return isSent
				? {
						...row,
						workspaceId: options.workspaceId,
						projectKey: options.projectKeyOf(row.repository) ?? null,
					}
				: row;
		})
		.sort((a, b) => (a.repository < b.repository ? -1 : 1));
}

type Labels = Record<string, string>;

const COUNT_KEYS = [
	"imported",
	"alreadySent",
	"invalid",
	"unextractable",
	"linked",
] as const;

const COUNT_LABELS: Record<
	Locale,
	Record<(typeof COUNT_KEYS)[number], string>
> = {
	en: {
		imported: "imported",
		alreadySent: "already sent",
		invalid: "invalid format",
		unextractable: "model or token count unreadable",
		linked: "work linked, cost counted under another repository",
	},
	ja: {
		imported: "取り込み",
		alreadySent: "送信済み",
		invalid: "形式が不正",
		unextractable: "modelかtoken数を読めない",
		linked: "作業だけ送信（費用は別のrepositoryで数える）",
	},
};

// 判定の結果の並び。保留の理由を先に置く。
const NOT_SENT_ORDER: readonly NotSentReason[] = [
	...HOLD_REASONS,
	"excluded",
	"not_logged_in",
	"agent_not_selected",
	"no_preset",
	"client_unsupported",
	"unidentified",
	"issue_not_found",
	"issue_project_mismatch",
];

const NOT_SENT_LABELS: Record<Locale, Labels> = {
	en: {
		workspace_ambiguous: "assigned by more than one workspace and not linked",
		not_assigned: "not assigned to a project",
		assignment_requested: "assignment waiting for approval",
		not_consented: "project not agreed to on this machine",
		not_linked: "not linked (require-link is on)",
		fork_of_assigned: "fork of an assigned repository",
		copy_stale: "list of assigned repositories missing or older than 7 days",
		excluded: "excluded on this machine",
		not_logged_in: "workspace not logged in",
		agent_not_selected: "agent not selected on this machine",
	},
	ja: {
		workspace_ambiguous: "複数のWorkspaceが割り当て、linkしていない",
		not_assigned: "Projectに割り当てていない",
		assignment_requested: "割り当ての承認待ち",
		not_consented: "この端末が同意していないProject",
		not_linked: "linkしていない（require-link）",
		fork_of_assigned: "割り当て済みのrepositoryのfork",
		copy_stale: "割り当ての一覧が無いか7日より古い",
		excluded: "この端末で除外",
		not_logged_in: "Workspaceにloginしていない",
		agent_not_selected: "この端末で選んでいないagent",
	},
};

const notSentLabel = (reason: NotSentReason, locale: Locale) =>
	NOT_SENT_LABELS[locale][reason] ??
	(locale === "ja" ? "送らない" : "not sent");

const SEPARATOR: Record<Locale, string> = { en: ", ", ja: "、" };

function destination(row: RepositoryRow, locale: Locale): string {
	if (row.workspaceId === null)
		return locale === "ja" ? "送らない" : "not sent";
	const workspace = printable(row.workspaceId);
	if (locale === "ja")
		return row.projectKey === null
			? `Workspace ${workspace}`
			: `Workspace ${workspace}、Project ${printable(row.projectKey)}`;
	const project =
		row.projectKey === null ? "" : `, project ${printable(row.projectKey)}`;
	return `workspace ${workspace}${project}`;
}

function countsOf(row: RepositoryRow, locale: Locale): string {
	const counts = COUNT_KEYS.filter((key) => row[key] > 0).map(
		(key) => `${COUNT_LABELS[locale][key]} ${row[key]}`,
	);
	const notSent = NOT_SENT_ORDER.filter((r) => (row.notSent[r] ?? 0) > 0).map(
		(r) => `${notSentLabel(r, locale)} ${row.notSent[r]}`,
	);
	return [...counts, ...notSent].join(SEPARATOR[locale]);
}

export function repositoryLines(
	rows: readonly RepositoryRow[],
	locale: Locale,
): string[] {
	if (rows.length === 0) return [];
	return [
		locale === "ja" ? "repositoryごとの内訳:" : "Repositories:",
		...rows.map(
			(row) =>
				`  ${printable(row.repository)}: ${destination(row, locale)}: ${countsOf(row, locale)}`,
		),
	];
}

const notSentJson = (row: RepositoryRow) =>
	Object.fromEntries(
		NOT_SENT_ORDER.filter((r) => (row.notSent[r] ?? 0) > 0).map((r) => [
			r,
			row.notSent[r],
		]),
	);

// `--json`の出力。stdoutはこの1つのobjectだけとする。
export function summaryJson(summaries: readonly WorkspaceSummary[]): string {
	return JSON.stringify({
		workspaces: summaries.map((s) => ({
			workspace_id: s.workspaceId,
			imported: s.imported,
			invalid: s.invalid,
			skipped_lines: s.skippedLines,
			skipped_files: s.skippedFiles,
			not_imported: {
				already_sent: s.notImported.alreadySent,
				outside_the_period: s.notImported.outOfRange,
				outside_git: s.notImported.outsideGit,
				not_assigned: s.notImported.notSent,
				unreadable_model_or_tokens: s.notImported.unextractable,
				compressed: s.notImported.compressed,
			},
			repositories: s.repositories.map((r) => ({
				repository: r.repository,
				workspace_id: r.workspaceId,
				project_key: r.projectKey,
				imported: r.imported,
				already_sent: r.alreadySent,
				invalid: r.invalid,
				linked: r.linked,
				not_assigned: notSentTotal(r),
				not_sent: notSentJson(r),
				unreadable_model_or_tokens: r.unextractable,
			})),
		})),
	});
}
