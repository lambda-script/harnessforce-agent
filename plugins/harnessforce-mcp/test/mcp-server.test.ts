import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mcpJson } from "../mcp-server.mjs";

const committed = new URL(
	"../../../distribution/harnessforce-mcp/.mcp.json",
	import.meta.url,
);

// claude.aiはpluginを入れるとき、`.mcp.json`のURLをカスタムコネクタのURLへそのまま写し、変数を展開しない。
describe("the MCP server of the harnessforce-mcp plugin", () => {
	it("is the production URL in the plugin installed from GitHub and claude.ai", () => {
		const text = readFileSync(committed, "utf8");
		expect(text).not.toContain("${");
		expect(JSON.parse(text)).toEqual({
			mcpServers: {
				harnessforce: { type: "http", url: "https://harnessforce.dev/mcp" },
			},
		});
	});

	// stagingを指すのは、`HARNESSFORCE_BUILD_URL`でbuildしたpluginである。
	it("is the staging URL in a plugin built for staging", () =>
		expect(mcpJson(new URL("https://stg.harnessforce.dev"))).toEqual({
			mcpServers: {
				harnessforce: {
					type: "http",
					url: "https://stg.harnessforce.dev/mcp",
				},
			},
		}));
});
