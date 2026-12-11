import type { HoldSummary } from "../allow/attribution.js";
import { explain } from "../allow/messages.js";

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

export function heldLines(summaries: readonly HoldSummary[]): string[] {
	if (summaries.length === 0) return [];
	return [
		"Held on this machine and not sent yet (sent once the repository can be sent, discarded after 7 days):",
		...summaries.map((summary) => {
			const next = nextCommandOf(summary.reason);
			return `  ${summary.reason}: ${plural(summary.items, "item")} of ${plural(summary.sessions, "session")}${WHAT[summary.reason] ?? ""}, the oldest discarded at ${summary.expiresAt}${next ? `. Run \`${next}\`${next === "harnessforce link" ? " in the repository" : ""}` : ""}`;
		}),
		"After assigning or linking a repository, run `harnessforce import` to bring in its work that is no longer held",
	];
}

export const heldJson = (summaries: readonly HoldSummary[]) =>
	summaries.map((summary) => ({
		reason: summary.reason,
		items: summary.items,
		sessions: summary.sessions,
		expires_at: summary.expiresAt,
		next_command: nextCommandOf(summary.reason) ?? null,
	}));
