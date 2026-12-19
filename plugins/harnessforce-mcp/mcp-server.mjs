import { withoutExtras } from "@harnessforce/agent-core/url";

/**
 * pluginの`.mcp.json`。connectionはbuildの接続先で、URLへ変数を書かない。claude.aiはpluginを入れるとき、このURLを
 * カスタムコネクタのURLへそのまま写し、`${HARNESSFORCE_URL:-…}`のような変数を展開しないためである。
 */
export const mcpJson = (connection) => ({
	mcpServers: {
		harnessforce: {
			type: "http",
			url: `${withoutExtras(connection)}/mcp`,
		},
	},
});
