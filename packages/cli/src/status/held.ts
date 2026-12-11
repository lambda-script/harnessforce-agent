import type { HoldSummary } from "../allow/attribution.js";
import { explain } from "../allow/messages.js";
import type { Locale } from "../shared/locale.js";

// session-scope.md「端末での保留」: `harnessforce status`は、保留している件数を理由ごとに、次に打つcommandと期限とともに示す。

type HoldReasonOf = HoldSummary["reason"];

const nextCommandOf = (reason: HoldReasonOf) =>
	explain({
		result: reason,
		workspaceId: undefined,
		project: undefined,
		repository: undefined,
	}).nextCommand;

const plural = (count: number, word: string) =>
	`${count} ${word}${count === 1 ? "" : "s"}`;

// gitの外で始めたsessionの保留は、repositoryで打つcommandを持たない。
const WHAT: Partial<Record<HoldReasonOf, string>> = {
	unidentified: " started outside a repository with a GitHub remote",
};
const JA_WHAT: Partial<Record<HoldReasonOf, string>> = {
	unidentified: "（GitHubのremoteを持つrepositoryの外で始めたもの）",
};

function enLines(summaries: readonly HoldSummary[]): string[] {
	return [
		"Held on this machine and not sent yet (sent once the repository can be sent, discarded after 7 days):",
		...summaries.map((summary) => {
			const next = nextCommandOf(summary.reason);
			return `  ${summary.reason}: ${plural(summary.items, "item")} of ${plural(summary.sessions, "session")}${WHAT[summary.reason] ?? ""}, the oldest discarded at ${summary.expiresAt}${next ? `. Run \`${next}\`${next === "harnessforce link" ? " in the repository" : ""}` : ""}`;
		}),
		"After assigning or linking a repository, run `harnessforce import` to bring in its work that is no longer held",
	];
}

// 日本語の表示は、期限を日本時間で示す。enと`--json`はUTCのISO 8601のまま。例: "2026-10-04T00:00:00.000Z" → "2026/10/04 9:00（日本時間）"。
const JA_TIME = new Intl.DateTimeFormat("ja-JP", {
	timeZone: "Asia/Tokyo",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "numeric",
	minute: "2-digit",
});
const jaTime = (iso: string) => `${JA_TIME.format(new Date(iso))}（日本時間）`;

function jaLines(summaries: readonly HoldSummary[]): string[] {
	return [
		"この端末で保留していて、まだ送っていない作業（repositoryを送れるようになったら送り、7日で捨てます）:",
		...summaries.map((summary) => {
			const next = nextCommandOf(summary.reason);
			const where = next === "harnessforce link" ? "repositoryの中で" : "";
			return `  ${summary.reason}: ${summary.items}件（${summary.sessions}個のsession）${JA_WHAT[summary.reason] ?? ""}。最も古いものを${jaTime(summary.expiresAt)}に捨てます${next ? `。${where}\`${next}\`を実行してください` : ""}`;
		}),
		"repositoryを割り当てるかlinkした後、`harnessforce import`を実行すると、保留から外れたそのrepositoryの作業を取り込めます",
	];
}

export function heldLines(
	summaries: readonly HoldSummary[],
	locale: Locale,
): string[] {
	if (summaries.length === 0) return [];
	return locale === "ja" ? jaLines(summaries) : enLines(summaries);
}

export const heldJson = (summaries: readonly HoldSummary[]) =>
	summaries.map((summary) => ({
		reason: summary.reason,
		items: summary.items,
		sessions: summary.sessions,
		expires_at: summary.expiresAt,
		next_command: nextCommandOf(summary.reason) ?? null,
	}));
