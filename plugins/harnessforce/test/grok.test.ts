import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { writeTree } from "@harnessforce/test-support/write-tree";
import { describe, expect, it } from "vitest";
import { grokHookEnv } from "../src/grok.js";
import { runHook } from "../src/hook.js";
import {
	fakeGit,
	type HarnessOptions,
	harness,
	isRegistration,
	isUsageSummary,
	pluginData,
	REPO,
} from "./support.js";

// agent-coverage.md「Grok Build」: Terminal UIがClaude Codeのpluginのhookへ渡す入力と環境変数。
const GROK_ENV = { GROK_SESSION_ID: "g-1" };
const BODY = ["someone@example.test", "secret prompt", "secret argument"];

const grokInput = (input: Record<string, unknown> = {}) => ({
	hookEventName: "session_start",
	sessionId: "g-1",
	// Grok Buildはsnake_caseの別名も送る。読むのはcamelCaseである。
	session_id: "alias",
	cwd: REPO.cwd,
	workspaceRoot: REPO.cwd,
	user_email: BODY[0],
	...input,
});

function session(options: HarnessOptions = {}) {
	const home = tempDir("hf-home-");
	writeTree(home, {
		".claude.json": JSON.stringify({ mcpServers: { github: {} } }),
	});
	const data = pluginData();
	const h = harness({
		homeDir: home,
		...options,
		env: { ...GROK_ENV, CLAUDE_PLUGIN_DATA: data, ...options.env },
	});
	const run = (event: string, input: Record<string, unknown> = {}) =>
		runHook(event, JSON.stringify(grokInput(input)), h.deps);
	return { h, run, data };
}

const userKey: HarnessOptions["userKey"] = {
	kind: "found",
	key: "hf_ik_ws1_user",
	repositories: ["github.com/acme/web"],
};
const userSession = (options: HarnessOptions = {}) =>
	session({
		managed: null,
		userKey,
		...options,
		env: { HARNESSFORCE_ENDPOINT: "https://ingest.example.test" },
	});

describe("a session of the Grok Build terminal UI", () => {
	it("is registered as grok_build with its sessionId and writes nothing to stdout", async () => {
		const { h, run } = session();
		await run("session-start", { source: "new" });
		const [[registration]] = h.bodiesTo("/v1/sessions") as [
			[Record<string, unknown>],
		];
		expect(isRegistration(registration)).toBe(true);
		expect(registration).toMatchObject({
			agent: "grok_build",
			agent_session_id: "g-1",
			repository: "github.com/acme/web",
		});
		expect(h.out()).toBe("");
		expect(h.bodiesTo("/v1/config-snapshots")).toEqual([]);
		expect(h.mcpEnables()).toBe(0);
	});

	it("is not registered again when the session is loaded from disk", async () => {
		const { h, run } = session();
		await run("session-start", { source: "load" });
		expect(h.requests).toEqual([]);
	});

	it("sends nothing for an input without sessionId, instead of recording it as Claude Code", async () => {
		const { h, run } = session();
		await run("session-start", { source: "new", sessionId: undefined });
		expect(h.requests).toEqual([]);
	});

	// Grok Buildのshellの中で起動したClaude Codeは`GROK_SESSION_ID`を引き継ぐ。
	it("keeps a Claude Code session that inherited GROK_SESSION_ID as claude_code", async () => {
		const { h } = session();
		await runHook(
			"session-start",
			JSON.stringify({ session_id: "s-1", cwd: REPO.cwd, source: "startup" }),
			h.deps,
		);
		expect(h.bodiesTo("/v1/sessions")[0]?.[0]).toMatchObject({
			agent: "claude_code",
			agent_session_id: "s-1",
		});
	});

	it("asks the CLI as grok_build and sends the first prompt id again without any body", async () => {
		const { h, run } = userSession();
		await run("session-start", { source: "new" });
		await run("user-prompt-submit", { promptId: "p-1", prompt: BODY[1] });
		expect(h.allowRequests.map((request) => request.agent)).toEqual([
			"grok_build",
			"grok_build",
		]);
		expect(h.bodiesTo("/v1/sessions")[1]?.[0]).toMatchObject({
			agent: "grok_build",
			first_prompt_id: "p-1",
		});
		const sent = JSON.stringify(h.bodies());
		for (const body of BODY) expect(sent).not.toContain(body);
	});

	it("sends the counts of its MCP and subagent calls at the end of every turn", async () => {
		const { h, run } = userSession();
		await run("session-start", { source: "new" });
		await run("post-tool-use", {
			toolName: "github__create_issue",
			toolInput: { title: BODY[2] },
		});
		await run("post-tool-use-failure", {
			toolName: "spawn_subagent",
			toolInput: { subagent_type: "explore", prompt: BODY[1] },
		});
		await run("stop");
		const [[summary]] = h.bodiesTo("/v1/session-usage") as [
			[Record<string, unknown>],
		];
		expect(isUsageSummary(summary)).toBe(true);
		expect(summary).toMatchObject({
			agent: "grok_build",
			agent_session_id: "g-1",
			mcp_servers: { items: [{ name: "github", calls: 1, failures: 0 }] },
			subagents: { other: { calls: 1, failures: 1 } },
		});
		const sent = JSON.stringify(h.bodies());
		for (const body of BODY) expect(sent).not.toContain(body);
		// 記録の増えていないturnでは送らない。
		await run("stop");
		expect(h.bodiesTo("/v1/session-usage")).toHaveLength(1);
	});

	it("keeps grok_build in a summary that a later Claude Code session sends", async () => {
		const { h, run, data } = session({ status: 500 });
		await run("session-start", { source: "new" });
		await run("stop");
		const state = JSON.parse(
			readFileSync(join(data, "usage", "g-1.json"), "utf8"),
		) as { agent?: string };
		expect(state.agent).toBe("grok_build");
		expect(h.bodiesTo("/v1/session-usage")[0]?.[0]).toMatchObject({
			agent: "grok_build",
		});
	});

	it("has the CLI send the work of a relative path it edited as grok_build", async () => {
		// sessionの`cwd`はrepositoryの外に置く。pathを`cwd`で解決しないと、`Stop`の観測だけではrepositoryが分からない。
		const root = tempDir("hf-root-");
		writeTree(root, { "web/src/a.ts": "" });
		const tree = join(root, "web");
		const answer = fakeGit({ "rev-parse --show-toplevel": tree });
		const { h, run } = userSession({
			git: async (cwd, args) =>
				cwd.startsWith(tree) ? answer(REPO.cwd, args) : undefined,
		});
		await run("session-start", { source: "new", cwd: root });
		await run("work-location", {
			cwd: root,
			toolName: "search_replace",
			toolInput: { file_path: "web/src/a.ts", new_string: BODY[2] },
		});
		await run("stop", { cwd: root });
		expect(h.workDeliveries).toEqual([
			expect.objectContaining({ agent: "grok_build", sessionId: "g-1" }),
		]);
	});

	// 作業位置をcommandから読むのは`Bash`だけであり、Grok Buildのtool名のままでは観測されない。
	it("has the CLI send the work of the directory its terminal command moved into", async () => {
		const root = tempDir("hf-root-");
		writeTree(root, { "web/a.ts": "" });
		const tree = join(root, "web");
		const answer = fakeGit({ "rev-parse --show-toplevel": tree });
		const { h, run } = userSession({
			git: async (cwd, args) =>
				cwd.startsWith(tree) ? answer(REPO.cwd, args) : undefined,
		});
		await run("session-start", { source: "new", cwd: root });
		await run("work-location", {
			cwd: root,
			toolName: "run_terminal_command",
			toolInput: { command: `cd ${tree} && git commit -m x` },
		});
		await run("stop", { cwd: root });
		// correlation.md「Bashのcommandの先頭のpath」: Windowsではcommandのpathを観測しない。
		expect(h.workDeliveries).toEqual(
			process.platform === "win32"
				? []
				: [
						expect.objectContaining({
							agent: "grok_build",
							sessionId: "g-1",
						}),
					],
		);
	});

	// 待ちの送信は`claude_code`を名乗る。Grok Buildの入力からは、待ちもturnも送らない。
	it("sends no wait and no turn, which would be recorded as Claude Code", async () => {
		const { h, run } = session();
		await run("session-wait", { hook_event_name: "PermissionRequest" });
		await run("session-wait", { hook_event_name: "Stop" });
		await run("stop", {
			promptId: "p-1",
			transcript_path: join(tempDir("hf-transcript-"), "t.jsonl"),
		});
		expect(h.bodiesTo("/v1/sessions/waits")).toEqual([]);
		expect(h.bodiesTo("/v1/sessions/turns")).toEqual([]);
	});

	it("sends nothing and writes nothing for a session the machine does not allow", async () => {
		const { h, run } = userSession({
			userKey: { kind: "notAllowed", message: "not sent" },
		});
		await run("session-start", { source: "new" });
		await run("user-prompt-submit", { promptId: "p-1" });
		await run("post-tool-use", { toolName: "github__list" });
		await run("stop");
		expect(h.requests).toEqual([]);
		expect(h.out()).toBe("");
	});

	it("does not stop Grok Build while Harnessforce is unreachable", async () => {
		const { h, run } = session({ fetchError: new Error("unreachable") });
		await run("session-start", { source: "new" });
		await run("stop");
		expect(h.out()).toBe("");
		expect(h.err()).toContain("session registration failed");
	});

	it("does not answer a PreToolUse of Grok Build", async () => {
		const { h, run } = session();
		await run("pre-tool-use", {
			toolName: "run_terminal_command",
			toolInput: { command: "ls ~/.claude/projects | wc -l" },
		});
		expect(h.out()).toBe("");
	});
});

describe("the destination of a Grok Build hook", () => {
	const read = async (settings: unknown, managed?: unknown) => {
		const dir = tempDir("hf-settings-");
		writeTree(dir, {
			"settings.json": JSON.stringify(settings),
			...(managed
				? { "managed/managed-settings.json": JSON.stringify(managed) }
				: {}),
		});
		return grokHookEnv(
			{ PATH: "/bin" },
			{
				userSettingsPath: join(dir, "settings.json"),
				managedDir: join(dir, "managed"),
			},
		);
	};
	const endpoint = (value: unknown) => ({
		env: { HARNESSFORCE_ENDPOINT: value, OTHER: "x" },
	});

	it("takes only the endpoint from the user settings, and the managed one first", async () => {
		expect(await read(endpoint("https://user.example.test"))).toEqual({
			PATH: "/bin",
			HARNESSFORCE_ENDPOINT: "https://user.example.test",
		});
		expect(
			await read(
				endpoint("https://user.example.test"),
				endpoint("https://org.example.test"),
			),
		).toMatchObject({ HARNESSFORCE_ENDPOINT: "https://org.example.test" });
	});

	it("leaves the environment as it is without a readable endpoint", async () => {
		expect(await read(endpoint(1))).toEqual({ PATH: "/bin" });
		expect(await read("not an object")).toEqual({ PATH: "/bin" });
	});
});
