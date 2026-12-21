// correlation.md「Codex」: harnessforce loginが`config.toml`の`[hooks]`へ書くhandler。
// using-harnessforceの「What is sent, and when」の表と照合するため、pluginのtestからも読む。
export type CodexHookSpec = Readonly<{
	event:
		| "SessionStart"
		| "UserPromptSubmit"
		| "SubagentStart"
		| "PreToolUse"
		| "PermissionRequest"
		| "PostToolUse"
		| "Stop"
		| "SessionEnd";
	subcommand: string;
	matcher?: string;
	// 作業位置と登録の再送のhookはagentを待たせない（correlation.md「Codex」「sessionの作業位置」）。
	isAsync?: boolean;
	// 無ければloginの共通の値を書く。
	timeoutSeconds?: number;
}>;

export const CODEX_HOOKS: readonly CodexHookSpec[] = [
	{ event: "SessionStart", subcommand: "session-start" },
	// correlation.md「Codex」: 登録の再送はpromptの処理を待たせない。
	{
		event: "UserPromptSubmit",
		subcommand: "user-prompt-submit",
		isAsync: true,
	},
	// correlation.md「Codexのhook」: subagentのthreadを登録する。subagentの起動を待たせない。
	{ event: "SubagentStart", subcommand: "subagent-start", isAsync: true },
	// 過去の仕事を自前で数えるBashのcommandを拒む。拒否はstdoutで返すため、agentを待たせる同期のhookとする。
	{ event: "PreToolUse", subcommand: "pre-tool-use", matcher: "^Bash$" },
	{
		event: "PostToolUse",
		subcommand: "post-tool-use",
		matcher: "^(apply_patch|Bash)$",
		isAsync: true,
	},
	{ event: "Stop", subcommand: "stop", isAsync: true },
	// correlation.md「agentの待ち」: 送信はagentを待たせない。`SessionEnd`は、Codexが`async`でも同期で動かす。
	{ event: "PermissionRequest", subcommand: "session-wait", isAsync: true },
	{ event: "PostToolUse", subcommand: "session-wait", isAsync: true },
	{ event: "UserPromptSubmit", subcommand: "session-wait", isAsync: true },
	{ event: "Stop", subcommand: "session-wait", isAsync: true },
	// Codexは`SessionEnd`の上限を超える値を丸め、起動のたびに警告する。
	{ event: "SessionEnd", subcommand: "session-wait", timeoutSeconds: 3 },
];
