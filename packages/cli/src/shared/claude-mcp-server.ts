import { withoutExtras } from "@harnessforce/agent-core/url";
import type { AgentRun } from "./agent-plugins.js";

// pluginの`.mcp.json`は、buildの接続先のURLを変数なしで書く。claude.aiがpluginを入れるときに変数を展開しないためである。
// buildと別の接続先（stagingなど）へloginした端末のClaude Codeでは、pluginを有効にせず、loginした接続先を指すuser scopeの
// MCP serverを`claude mcp add`で足す。pluginのserverとuser scopeのserverはendpointで重複を除くため、同じURLでなければ両方が並ぶ。

/** user scopeに足すMCP serverの名前。`harnessforce`の名前のserverはこのCLIが持ち、接続先を変えるたびに書き直す。 */
export const CLAUDE_USER_SERVER = "harnessforce";

const MCP_TIMEOUT_MS = 30_000;

/** 接続先のMCP serverのURL。pluginの`.mcp.json`と同じ形で組む。 */
export const mcpServerUrl = (connection: string): string =>
	`${withoutExtras(new URL(connection))}/mcp`;

/** loginした接続先のMCP serverを、pluginが指すか。 */
export const isPluginServer = (connection: string, defaultUrl: string) =>
	mcpServerUrl(connection) === mcpServerUrl(defaultUrl);

export type UserServerAdd = "added" | "no-agent" | "failed";

/** user scopeの`harnessforce`を、与えたURLで足し直す。`claude`が無ければno-agent。 */
export async function addClaudeUserServer(
	run: AgentRun,
	url: string,
): Promise<UserServerAdd> {
	// `claude mcp add`は同じ名前のserverがあると失敗するため、前の接続先のものを先に消す。
	await removeClaudeUserServer(run);
	const added = await run(
		"claude",
		[
			"mcp",
			"add",
			"--scope",
			"user",
			"--transport",
			"http",
			CLAUDE_USER_SERVER,
			url,
		],
		MCP_TIMEOUT_MS,
	).catch(() => undefined);
	if (added === undefined) return "no-agent";
	return added.ok ? "added" : "failed";
}

/** user scopeの`harnessforce`を消す。消せたら真。無い場合と`claude`が無い場合は偽。 */
export async function removeClaudeUserServer(run: AgentRun): Promise<boolean> {
	const removed = await run(
		"claude",
		["mcp", "remove", "--scope", "user", CLAUDE_USER_SERVER],
		MCP_TIMEOUT_MS,
	).catch(() => undefined);
	return removed?.ok === true;
}
