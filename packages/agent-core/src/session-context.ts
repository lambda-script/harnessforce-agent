import { linkingGuide, usingHarnessforceBody } from "./using-harnessforce.js";

// correlation.md「session context」: skillが`harnessforce session start`へ渡すsession IDを、session registrationと同じ値で
// contextへ加える。pluginのhookとCodexのhook（`harnessforce hook session-start`）が同じ行を出す。
export const sessionContextLine = (sessionId: string): string =>
	`harnessforce agent_session_id: ${sessionId}`;

// client-collection-control.md「session contextの量」。`config.json`の`session_context`の値。
export type SessionContextLevel = "none" | "minimal" | "full";

// 鍵が無い、知らない値は`full`と読む。この仕様より前の端末は全文を注入しており、利用者が選んでいない値を更新だけで変えないためである。
export const sessionContextLevelOf = (value: unknown): SessionContextLevel =>
	value === "none" || value === "minimal" ? value : "full";

/**
 * SessionStartのhookの出力のうちcontextの部分。`none`は何も注入しない（送らない理由の1行は`systemMessage`で別に示す）。
 * `minimal`はsession IDの行、送信の状態の1行（分からなければ省く）、道案内。`full`はsession IDの行と全文。
 * `mcpLine`はMCP serverを使えない状態などの行で、`none`以外の量で、session IDの行の次に足す。
 */
export function sessionContext(
	sessionId: string,
	level: SessionContextLevel = "full",
	statusLine?: string,
	mcpLine?: string,
): {
	hookSpecificOutput?: { hookEventName: string; additionalContext: string };
} {
	if (level === "none") return {};
	const head = [
		sessionContextLine(sessionId),
		...(mcpLine ? [mcpLine] : []),
	].join("\n");
	const additionalContext =
		level === "full"
			? `${head}\n\n${usingHarnessforceBody}`
			: `${[head, ...(statusLine ? [statusLine] : [])].join("\n")}\n\n${linkingGuide}`;
	return {
		hookSpecificOutput: { hookEventName: "SessionStart", additionalContext },
	};
}
