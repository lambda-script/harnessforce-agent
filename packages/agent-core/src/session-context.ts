import { linkingGuide, usingHarnessforceBody } from "./using-harnessforce.js";

// correlation.md「session context」: skillが`harnessforce session start`へ渡すsession IDを、session registrationと同じ値で
// contextへ加える。pluginのhookとCodexのhook（`harnessforce hook session-start`）が同じ行を出す。
export const sessionContextLine = (sessionId: string): string =>
	`harnessforce agent_session_id: ${sessionId}`;

// client-collection-control.md「session contextの量」。`config.json`の`session_context`の値。
export type SessionContextLevel = "none" | "minimal" | "full";

// 鍵が無い、知らない値は`none`と読む。送るかの判定が読めない設定を送らない側へ倒すのと揃え、利用者が選んでいない注入をしない。
// この仕様より前の端末は、CLIの移行が`full`を「この仕様より前の既定」として書くため、更新だけで注入は変わらない。
export const sessionContextLevelOf = (value: unknown): SessionContextLevel =>
	value === "minimal" || value === "full" ? value : "none";

/**
 * SessionStartのhookの出力のうちcontextの部分。`none`は何も注入しない（送らない理由の1行は`systemMessage`で別に示す）。
 * `minimal`はsession IDの行、送信の状態の1行（分からなければ省く）、道案内。`full`はsession IDの行と全文。
 */
export function sessionContext(
	sessionId: string,
	level: SessionContextLevel,
	statusLine?: string,
): {
	hookSpecificOutput?: { hookEventName: string; additionalContext: string };
} {
	if (level === "none") return {};
	const head = sessionContextLine(sessionId);
	const additionalContext =
		level === "full"
			? `${head}\n\n${usingHarnessforceBody}`
			: `${[head, ...(statusLine ? [statusLine] : [])].join("\n")}\n\n${linkingGuide}`;
	return {
		hookSpecificOutput: { hookEventName: "SessionStart", additionalContext },
	};
}
