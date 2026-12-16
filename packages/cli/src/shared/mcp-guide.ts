import type { Agent } from "../allow/choices.js";

// client-collection-control.md「MCP serverの切り替え」: 有効にした後に利用者が行う手順と、認証とProjectの確かめ方。
// `config set mcp on`、login、statusが同じ手順を示すよう、1か所で持つ。

// Claude Codeがpluginのserverに付ける名前。
const CLAUDE_SERVER = "plugin:harnessforce-mcp:harnessforce";

/** MCP serverにログインするcommand。もう一度実行すると、別のProjectを選び直せる。 */
const MCP_LOGIN_COMMANDS: Record<Agent, string> = {
	claude_code: `claude mcp login ${CLAUDE_SERVER}`,
	codex: "codex mcp login harnessforce",
};

// 接続は許可したrepositoryに限らない（client-collection-control.md「MCP serverの切り替え」）。
export const MCP_CONNECTS_LINE =
	"Each agent connects to the MCP server when it starts, in any repository, and does not send the repository's name";

const CHOOSE_PROJECT =
	"In the browser, choose the Workspace and the one Project the tools read";

/** 有効にした後の残りの手順。agentごとに分けて、行う順に並べる。 */
export function mcpNextSteps(
	agents: readonly Agent[],
	{ isInstalling }: { isInstalling: boolean },
): string[] {
	return agents.flatMap((agent) =>
		agent === "claude_code"
			? [
					"Next, in Claude Code:",
					isInstalling
						? "  1. Start Claude Code so that it installs the plugin, then restart it"
						: "  1. Run /reload-plugins in an open session, or restart Claude Code",
					`  2. Log in to the MCP server: run /mcp and choose harnessforce, or run \`${MCP_LOGIN_COMMANDS.claude_code}\` in a terminal`,
					`  3. ${CHOOSE_PROJECT}`,
				]
			: [
					"Next, in Codex:",
					`  1. Log in to the MCP server: run \`${MCP_LOGIN_COMMANDS.codex}\` in a terminal`,
					`  2. ${CHOOSE_PROJECT}`,
					"  3. Restart Codex",
				],
	);
}

const CHECKS: Record<Agent, string> = {
	claude_code: "run /mcp, or `claude mcp list` in a terminal",
	codex: "run `codex mcp list` in a terminal",
};

const NAMES: Record<Agent, string> = {
	claude_code: "Claude Code",
	codex: "Codex",
};

/** 認証とProjectはagentとserverが持ち、CLIからは分からない。確かめ方と変え方だけを示す。 */
export const mcpCheckLines = (agents: readonly Agent[]): string[] => [
	"This command cannot see whether an agent is logged in to the MCP server, or which Project it reads:",
	...agents.map((agent) => `  - ${NAMES[agent]} login: ${CHECKS[agent]}`),
	"  - Project: ask the agent to call the list_projects tool of harnessforce",
	...agents.map(
		(agent) =>
			`  - To read another Project in ${NAMES[agent]}: run \`${MCP_LOGIN_COMMANDS[agent]}\` again, choose it in the browser, and restart ${NAMES[agent]}`,
	),
];
