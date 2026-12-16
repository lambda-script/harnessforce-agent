import { isObject } from "@harnessforce/agent-core/object";
import type { AttributionSession, ProposalAgent } from "./proposals.js";
import { readJsonFile } from "./store.js";

export type EvidenceSession = AttributionSession & {
	agent: ProposalAgent;
	// 止められた操作と失敗のあった名前。数えられないsessionと、これらを数える前の版が書いた要素では空。
	blockedHooks: string[];
	failedTools: string[];
};

const namesOf = (counts: unknown, field: "hook" | "tool"): string[] =>
	Array.isArray(counts)
		? counts
				.map((item) => (isObject(item) ? item[field] : undefined))
				.filter((name): name is string => typeof name === "string")
		: [];

// improvement-loop.md「端末のfile」の`analysis.json`: 直近の分析の実行の`sessions`。提案の根拠にできる。
// `agent`を持たない要素は、Codexを分析する前の版が書いたClaude Codeのsessionである。
export async function readAnalysisSessions(
	path: string,
): Promise<Map<string, EvidenceSession>> {
	const value = await readJsonFile(path);
	const sessions =
		isObject(value) && Array.isArray(value.sessions) ? value.sessions : [];
	const found = new Map<string, EvidenceSession>();
	for (const session of sessions) {
		if (
			!isObject(session) ||
			typeof session.agent_session_id !== "string" ||
			typeof session.started_at !== "string" ||
			!(typeof session.sendable === "boolean" || session.sendable === null)
		)
			continue;
		const usage = isObject(session.usage) ? session.usage : {};
		found.set(session.agent_session_id, {
			agent: session.agent === "codex" ? "codex" : "claude_code",
			sessionId: session.agent_session_id,
			startedAt: session.started_at,
			sendable: session.sendable,
			blockedHooks: namesOf(usage.hook_blocks, "hook"),
			failedTools: namesOf(usage.tool_failures, "tool"),
		});
	}
	return found;
}
