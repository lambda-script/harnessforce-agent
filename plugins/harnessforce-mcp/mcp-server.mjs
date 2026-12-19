import { withoutExtras } from "@harnessforce/agent-core/url";

// correlation.md「接続先」: buildし直さずに、環境変数HARNESSFORCE_URL（user settingsのenvを含む）で宛先を上書きできる形にする。
const MCP_URL_OVERRIDE = "${HARNESSFORCE_URL:-";

/** pluginの`.mcp.json`。connectionはbuildの接続先。 */
export const mcpJson = (connection) => ({
	mcpServers: {
		harnessforce: {
			type: "http",
			url: `${MCP_URL_OVERRIDE}${withoutExtras(connection)}}/mcp`,
		},
	},
});
