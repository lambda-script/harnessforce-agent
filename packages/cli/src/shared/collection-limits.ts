import type { Agent } from "../allow/choices.js";

// client-collection-control.md「止められないもの」「欠けるもの」の表のうち、この版のCLIの端末に当てはまる行。
// setupの構成の画面と`harnessforce status`が、端末で見つかったagentとOSに当てはまる行だけを示す。
// 「この仕様より前のCLI」の行は、この版のCLIでは当てはまらないため持たない。

type LimitRow = {
	id: string;
	agents: readonly Agent[];
	// 無ければ、どのOSにも当てはまる。
	platforms?: readonly NodeJS.Platform[];
	text: string;
};

// 端末から出るが、止める手段が無いもの。
const NOT_STOPPABLE: readonly LimitRow[] = [
	{
		id: "agent_process_moved",
		agents: ["claude_code", "codex"],
		text: "Logs, metrics, and traces of an agent process that started in a repository that sends, for work it later does in a repository that does not (moving during a session, and with Claude Code, later sessions in the same process)",
	},
	{
		id: "claude_code_resumed_elsewhere",
		agents: ["claude_code"],
		text: "Logs, metrics, and traces of a Claude Code process that resumed a session in another directory, sent to the Workspace of the directory it resumed in if that is a repository that sends (including a session that was not sent when it started)",
	},
	{
		id: "claude_code_identity",
		agents: ["claude_code"],
		text: "user.email and organization.id on Claude Code's logs, metrics, and traces (Claude Code always adds them and has no setting to stop them)",
	},
];

// 端末から出ないが、Harnessforceへ届かないもの。漏れではない。
const MISSING: readonly LimitRow[] = [
	{
		id: "codex_daemon_without_session",
		agents: ["codex"],
		text: "Records of Codex's shared daemon that carry no conversation.id (mostly metrics), because they cannot be matched to a session",
	},
	{
		id: "codex_before_hook_record",
		agents: ["codex"],
		text: "Codex records sent before its first hook when the first prompt comes more than 30 seconds after Codex starts (the startup records)",
	},
	{
		id: "codex_hooks_not_trusted",
		agents: ["codex"],
		text: "Logs, metrics, and traces of Codex sessions before the Harnessforce hooks are trusted in /hooks",
	},
	{
		id: "codex_forwarder_down",
		agents: ["codex"],
		text: "Codex logs, metrics, and traces while the Harnessforce forwarder is stopped or cannot start",
	},
	{
		id: "codex_windows_before_first_hook",
		agents: ["codex"],
		platforms: ["win32"],
		text: "On Windows, Codex records from before the first hook after you sign in to Windows, while the forwarder is not running yet (the session start event, startup details, and up to the first 60 seconds of metrics)",
	},
	{
		id: "codex_unlisted_attributes",
		agents: ["codex"],
		text: "Attributes, events, spans, and metrics that a newer Codex adds and this CLI does not list yet",
	},
];

export type CollectionLimits = {
	not_stoppable: { id: string; text: string }[];
	missing: { id: string; text: string }[];
};

const applying = (
	rows: readonly LimitRow[],
	agents: readonly Agent[],
	platform: NodeJS.Platform,
) =>
	rows
		.filter(
			(row) =>
				row.agents.some((agent) => agents.includes(agent)) &&
				(row.platforms === undefined || row.platforms.includes(platform)),
		)
		.map(({ id, text }) => ({ id, text }));

/** 端末で見つかったagentとOSに当てはまる行。agentが見つからなければ空。 */
export const collectionLimits = (
	agents: readonly Agent[],
	platform: NodeJS.Platform,
): CollectionLimits => ({
	not_stoppable: applying(NOT_STOPPABLE, agents, platform),
	missing: applying(MISSING, agents, platform),
});

/** 画面と`harnessforce status`の行。 */
export function limitLines(limits: CollectionLimits): string[] {
	return [
		...(limits.not_stoppable.length === 0
			? []
			: [
					"Sent from this machine and cannot be stopped:",
					...limits.not_stoppable.map(({ text }) => `  - ${text}`),
				]),
		...(limits.missing.length === 0
			? []
			: [
					"Not sent from this machine and never reaches Harnessforce:",
					...limits.missing.map(({ text }) => `  - ${text}`),
				]),
	];
}
