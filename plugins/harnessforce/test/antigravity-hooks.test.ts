import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const pluginDir = fileURLToPath(new URL("..", import.meta.url));

// Antigravityは、pluginの根の`hooks.json`を読み、pluginの根をcwdにしてcommandを動かす
// （https://antigravity.google/docs/build-plugins.md、2026-12-22取得）。
describe.each([
	["the build output", join(pluginDir, "dist/npm")],
	["the distributed copy", join(pluginDir, "../../distribution/harnessforce")],
])("the Antigravity hooks in %s", (_, root) => {
	const run = (arg: string, timeout = 10) => ({
		type: "command",
		command: `node ./scripts/harnessforce-hook.cjs ${arg} antigravity`,
		timeout,
	});

	it("runs the bundled script as antigravity on each event", () => {
		expect(JSON.parse(readFileSync(join(root, "hooks.json"), "utf8"))).toEqual({
			harnessforce: {
				SessionStart: [run("session-start")],
				PreInvocation: [run("pre-invocation")],
				PostToolUse: [
					{
						matcher: "invoke_subagent|call_mcp_tool|mcp_.*",
						hooks: [run("post-tool-use")],
					},
					{
						matcher: "run_command|write_file|edit_file",
						hooks: [run("work-location")],
					},
				],
				Stop: [run("stop", 30)],
			},
		});
		expect(existsSync(join(root, "scripts/harnessforce-hook.cjs"))).toBe(true);
	});
});
