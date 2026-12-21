import type { TranscriptEvent } from "@harnessforce/agent-core/transcript";

// improvement-loop.md「止められた操作と失敗」: 端末で数えて表示し、提案の対象にするが、送らない値。
// hookのeventとtool名と回数だけを持ち、command、path、hookや失敗の文を持たない。
type HookBlock = { hook: string; count: number };
export type ToolFailure = { tool: string; count: number };

export type ToolStops = {
	// 数えられなければnullとし、0回と区別する。
	hook_blocks: HookBlock[] | null;
	tool_failures: ToolFailure[] | null;
};

// hookとpermissionのruleのどちらの停止にも付く`toolDenialKind`。
const RULE_DENIAL = "permission-rule";
const RULE_TEXT = "Permission ";
// commandが動く前に終わったことを示す終了コード。他の0以外の終了は、testの失敗など作業の正しい結果でありうる。
const COULD_NOT_RUN = /^Exit code 12[67]\b/;

// agentが誤って作った呼び出しの名前は、commandやpathや改行を含みうる。tool名の形でないものは、数えず、出力へも出さない。
const TOOL_NAME = /^[A-Za-z0-9_-]{1,128}$/;

type Outcome = "hook_block" | "unknown_stop" | "tool_failure" | "not_counted";

// 「止められた操作と失敗」の分類の表。上から順に当て、最初に当たった1つに分ける。
function classify(
	tool: string,
	denialKind: string | undefined,
	content: string,
): Outcome {
	const isRuleDenial = denialKind === RULE_DENIAL;
	if (
		(isRuleDenial || denialKind === undefined) &&
		content.startsWith(`PreToolUse:${tool} hook error:`)
	)
		return "hook_block";
	if (isRuleDenial)
		return content.startsWith(RULE_TEXT) ? "not_counted" : "unknown_stop";
	if (denialKind !== undefined) return "not_counted";
	// MCP serverの失敗はanalysis reportの`failures`が数える。
	if (tool.startsWith("mcp__")) return "not_counted";
	if (tool === "Bash" && !COULD_NOT_RUN.test(content)) return "not_counted";
	return "tool_failure";
}

const increment = (counts: Map<string, number>, name: string) =>
	counts.set(name, (counts.get(name) ?? 0) + 1);

const byName = (counts: ReadonlyMap<string, number>) =>
	[...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

export const toToolFailures = (
	counts: ReadonlyMap<string, number>,
): ToolFailure[] => byName(counts).map(([tool, count]) => ({ tool, count }));

// Claude Codeの本体の記録のevent（subagentの行を含まない）から数える。
export function countToolStops(events: readonly TranscriptEvent[]): ToolStops {
	const tools = new Map<string, string>();
	const blocks = new Map<string, number>();
	const failures = new Map<string, number>();
	let hasUnknownStop = false;
	for (const event of events) {
		if (event.type === "tool_use" && TOOL_NAME.test(event.name))
			tools.set(event.id, event.name);
		if (event.type !== "tool_result" || !event.isError) continue;
		const tool = tools.get(event.toolUseId);
		if (tool === undefined) continue;
		const outcome = classify(tool, event.denialKind, event.output);
		if (outcome === "hook_block") increment(blocks, `PreToolUse:${tool}`);
		if (outcome === "unknown_stop") hasUnknownStop = true;
		if (outcome === "tool_failure") increment(failures, tool);
	}
	return {
		// hookとruleのどちらが止めたかを決められない停止が1つでもあれば、回数を少なく見せない。
		hook_blocks: hasUnknownStop
			? null
			: byName(blocks).map(([hook, count]) => ({ hook, count })),
		tool_failures: toToolFailures(failures),
	};
}
