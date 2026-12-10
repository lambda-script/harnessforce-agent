import type { SessionImport } from "@harnessforce/semconv";
import { printable } from "../shared/terminal.js";
import type { RepositoryNotImported } from "./sessions.js";
import { sessionStateKey } from "./state.js";

// repositoryごとの結果。送り先は、この端末がそのWorkspaceへ送ると判定したrepositoryだけが持つ。
export type RepositoryRow = {
	repository: string;
	workspaceId: string | null;
	projectKey: string | null;
	imported: number;
	alreadySent: number;
	invalid: number;
	// この端末が送らないrepositoryのsession（Projectに割り当てていない、この端末が除外した）。
	notAssigned: number;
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
		notConnected: number;
		unextractable: number;
		compressed: number;
	};
	repositories: RepositoryRow[];
};

type BuildOptions = {
	workspaceId: string;
	// 取り込む対象として読んだsessionと、そのうちこの回に送ったsessionのうち受け付けられなかったもの。
	scanned: readonly SessionImport[];
	alreadySent: ReadonlySet<string>;
	invalid: readonly SessionImport[];
	byRepository: readonly ReadonlyMap<string, RepositoryNotImported>[];
	projectKeyOf: (repository: string) => string | undefined;
};

const emptyRow = (repository: string): RepositoryRow => ({
	repository,
	workspaceId: null,
	projectKey: null,
	imported: 0,
	alreadySent: 0,
	invalid: 0,
	notAssigned: 0,
	unextractable: 0,
});

// repositoryの名前順。同じ入力から同じ出力にする。
export function buildRepositoryRows(options: BuildOptions): RepositoryRow[] {
	const rows = new Map<string, RepositoryRow>();
	const rowOf = (repository: string) => {
		const row = rows.get(repository) ?? emptyRow(repository);
		rows.set(repository, row);
		return row;
	};
	const invalidKeys = new Set(options.invalid.map(sessionStateKey));
	for (const session of options.scanned) {
		// scanが付けるため、取り込む対象のsessionは必ずrepositoryを持つ。
		if (session.repository === undefined) continue;
		const row = rowOf(session.repository);
		const key = sessionStateKey(session);
		if (options.alreadySent.has(key)) row.alreadySent += 1;
		else if (invalidKeys.has(key)) row.invalid += 1;
		else row.imported += 1;
	}
	for (const tally of options.byRepository)
		for (const [repository, counts] of tally) {
			const row = rowOf(repository);
			row.notAssigned += counts.notConnected;
			row.unextractable += counts.unextractable;
		}
	return [...rows.values()]
		.map((row) => {
			const isSent =
				row.imported + row.alreadySent + row.invalid + row.unextractable > 0;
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

const COUNT_LABELS = [
	["imported", "imported"],
	["alreadySent", "already sent"],
	["invalid", "invalid format"],
	["unextractable", "model or token count unreadable"],
	["notAssigned", "not assigned to a project"],
] as const;

function destination(row: RepositoryRow): string {
	if (row.workspaceId === null) return "not sent";
	const project =
		row.projectKey === null ? "" : `, project ${printable(row.projectKey)}`;
	return `workspace ${printable(row.workspaceId)}${project}`;
}

export function repositoryLines(rows: readonly RepositoryRow[]): string[] {
	if (rows.length === 0) return [];
	return [
		"Repositories:",
		...rows.map((row) => {
			const counts = COUNT_LABELS.filter(([key]) => row[key] > 0)
				.map(([key, label]) => `${label} ${row[key]}`)
				.join(", ");
			return `  ${printable(row.repository)}: ${destination(row)}: ${counts}`;
		}),
	];
}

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
				not_assigned: s.notImported.notConnected,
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
				not_assigned: r.notAssigned,
				unreadable_model_or_tokens: r.unextractable,
			})),
		})),
	});
}
