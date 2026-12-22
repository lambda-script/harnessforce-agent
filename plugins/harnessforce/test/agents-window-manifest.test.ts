import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const pluginDir = fileURLToPath(new URL("..", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const MANIFEST = ".cursor-plugin/plugin.json";
const { version } = readJson(join(pluginDir, "package.json"));
// biome-ignore lint/suspicious/noTemplateCurlyInString: JSのtemplateではなくGrok Buildのplaceholderである。
const ROOT = "${CLAUDE_PLUGIN_ROOT}";

type Hook = { command: string; timeout: number };

describe.each([
	["the build output", join(pluginDir, "dist/npm")],
	["the distributed copy", join(pluginDir, "../../distribution/harnessforce")],
])("the Grok Build manifest in %s", (_, root) => {
	const manifest = () => readJson(join(root, MANIFEST));
	const hooks = (): Record<string, Hook[]> =>
		readJson(join(root, manifest().hooks)).hooks;

	it("is the source manifest with the package version", () =>
		expect(manifest()).toEqual({
			...readJson(join(pluginDir, MANIFEST)),
			version,
		}));

	// 指定が無いと、Claude Code向けの`hooks/hooks.json`と`commands/`が既定で読まれる。
	it("names its own hooks and no command, and ships its skills and logo", () => {
		expect(manifest()).toMatchObject({
			hooks: "./grok/hooks.json",
			commands: [],
		});
		expect(existsSync(join(root, manifest().logo))).toBe(true);
		expect(existsSync(join(root, "skills/record-session/SKILL.md"))).toBe(true);
	});

	it("runs the bundled script as grok_build on every hook, with a timeout", () => {
		expect(readJson(join(root, manifest().hooks)).version).toBe(1);
		const commands = Object.fromEntries(
			Object.entries(hooks()).map(([event, list]) => [
				event,
				list.map(({ command }) => command),
			]),
		);
		const run = (arg: string) =>
			`node "${ROOT}/scripts/harnessforce-hook.cjs" ${arg} grok_build`;
		expect(commands).toEqual({
			sessionStart: [run("session-start")],
			beforeSubmitPrompt: [run("user-prompt-submit")],
			postToolUse: [run("post-tool-use"), run("work-location")],
			postToolUseFailure: [run("post-tool-use-failure")],
			subagentStop: [run("subagent-stop")],
			stop: [run("stop")],
		});
		for (const hook of Object.values(hooks()).flat())
			expect(hook.timeout).toBeGreaterThan(0);
	});
});

describe("the bundled script run by the Agents Window", () => {
	const run = (args: string[]) => {
		const home = tempDir("hf-home-");
		return spawnSync(
			process.execPath,
			[join(pluginDir, "dist/npm/scripts/harnessforce-hook.cjs"), ...args],
			{
				input: JSON.stringify({
					conversation_id: "c-1",
					cursor_version: "2.1.0",
					workspace_roots: [home],
				}),
				env: { PATH: "", HOME: home, USERPROFILE: home },
				encoding: "utf8",
			},
		);
	};

	it("writes the session context as additional_context", () => {
		const result = run(["session-start", "grok_build"]);
		expect(result.status).toBe(0);
		expect(JSON.parse(result.stdout).additional_context).toContain(
			"harnessforce agent_session_id: c-1",
		);
	});

	it("writes nothing when the Claude Code hooks run it", () => {
		const result = run(["session-start"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toBe("");
	});
});
