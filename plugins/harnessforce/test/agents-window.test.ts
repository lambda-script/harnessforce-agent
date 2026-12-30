import { existsSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { writeTree } from "@harnessforce/test-support/write-tree";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	fakeGit,
	type HarnessOptions,
	harness,
	isRegistration,
	isUsageSummary,
	REPO,
} from "./support.js";

// agent-coverage.md「Grok Build」: Agents Windowのpluginのhookが受ける入力。
const BODY = ["someone@example.test", "secret prompt", "secret argument"];

const windowInput = (input: Record<string, unknown> = {}) => ({
	hook_event_name: "sessionStart",
	conversation_id: "c-1",
	generation_id: "g-1",
	cursor_version: "2.1.0",
	model: "composer",
	model_id: "composer-1",
	workspace_roots: [REPO.cwd],
	user_email: BODY[0],
	transcript_path: "/work/web/transcript.jsonl",
	...input,
});

const userKey: HarnessOptions["userKey"] = {
	kind: "found",
	key: "hf_ik_ws1_user",
	repositories: ["github.com/acme/web"],
};

function session(options: HarnessOptions = {}) {
	const home = tempDir("hf-home-");
	writeTree(home, {
		".claude.json": JSON.stringify({ mcpServers: { github: {} } }),
	});
	const h = harness({
		homeDir: home,
		managed: null,
		userKey,
		...options,
		env: {
			HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
			...options.env,
		},
	});
	const run = (event: string, input: Record<string, unknown> = {}) =>
		runHook(event, JSON.stringify(windowInput(input)), {
			...h.deps,
			namedAgent: "grok_build",
		});
	return { h, run, home };
}

const registrations = (h: ReturnType<typeof harness>) =>
	h.bodiesTo("/v1/sessions").map(([item]) => item as Record<string, unknown>);

const expectNoBody = (h: ReturnType<typeof harness>) => {
	const sent = JSON.stringify(h.bodies());
	for (const body of [...BODY, "transcript.jsonl"])
		expect(sent).not.toContain(body);
};

describe("a session of the Grok Build Agents Window", () => {
	it("is registered as grok_build with its conversation_id", async () => {
		const { h, run } = session();
		await run("session-start");
		const [registration] = registrations(h);
		expect(isRegistration(registration)).toBe(true);
		expect(registration).toMatchObject({
			agent: "grok_build",
			agent_session_id: "c-1",
			repository: "github.com/acme/web",
		});
		expect(h.allowRequests.map((request) => request.agent)).toEqual([
			"grok_build",
		]);
		expectNoBody(h);
	});

	it("sends the registration again with the first prompt", async () => {
		const { h, run } = session();
		await run("session-start");
		await run("user-prompt-submit", { prompt: BODY[1] });
		expect(registrations(h)[1]).toMatchObject({
			agent: "grok_build",
			agent_session_id: "c-1",
			first_prompt_id: "g-1",
		});
		expect(h.out()).not.toContain("systemMessage");
		expectNoBody(h);
	});

	it("injects the session context as additional_context", async () => {
		const { h, run } = session();
		await run("session-start");
		const output = JSON.parse(h.out()) as Record<string, unknown>;
		expect(Object.keys(output)).toEqual(["additional_context"]);
		expect(output.additional_context).toContain(
			"harnessforce agent_session_id: c-1",
		);
		expect(output.additional_context).toContain(
			"In Grok Build, pass `--agent grok_build` to `harnessforce session start`.",
		);
	});

	it("injects nothing when this machine chose no session context", async () => {
		const { h, run } = session({
			userKey: { ...userKey, context: { level: "none" } },
		});
		await run("session-start");
		expect(registrations(h)).toHaveLength(1);
		expect(h.out()).toBe("");
	});

	it("counts subagents and MCP calls in one Session with its parent", async () => {
		const { h, run } = session();
		await run("session-start");
		await run("post-tool-use", {
			tool_name: "MCP:create_issue",
			tool_input: { title: BODY[2] },
		});
		// Taskは`subagentStop`で数える。ここでは数えない。
		await run("post-tool-use", {
			tool_name: "Task",
			tool_input: { prompt: BODY[1] },
		});
		await run("subagent-stop", {
			conversation_id: "c-child",
			parent_conversation_id: "c-1",
			subagent_type: "explore",
			status: "completed",
			task: BODY[1],
		});
		await run("subagent-stop", { subagent_type: "explore", status: "error" });
		await run("post-tool-use-failure", {
			conversation_id: "c-child",
			parent_conversation_id: "c-1",
			tool_name: "MCP:create_issue",
			error_message: BODY[2],
		});
		await run("stop", { status: "completed" });
		const [[summary]] = h.bodiesTo("/v1/session-usage") as [
			[Record<string, unknown>],
		];
		expect(isUsageSummary(summary)).toBe(true);
		expect(summary).toMatchObject({
			agent: "grok_build",
			agent_session_id: "c-1",
			subagents: { other: { calls: 2, failures: 1 } },
			mcp_servers: { other: { calls: 2, failures: 1 } },
		});
		expectNoBody(h);
	});

	it("sends the repository of a file it wrote at the end of the turn", async () => {
		const root = tempDir("hf-root-");
		writeTree(root, { "src/a.ts": "" });
		const { h, run, home } = session({
			git: async (_cwd, args) =>
				args.join(" ") === "rev-parse --show-toplevel"
					? root
					: fakeGit()(REPO.cwd, args),
		});
		const inRoot = { workspace_roots: [root] };
		await run("session-start", inRoot);
		await run("work-location", {
			...inRoot,
			tool_name: "Write",
			tool_input: { path: "src/a.ts", contents: BODY[2] },
		});
		await run("stop", inRoot);
		const [delivery] = h.workDeliveries;
		expect(delivery).toMatchObject({
			cwd: root,
			sessionId: "c-1",
			agent: "grok_build",
		});
		expect(delivery?.statePath).toContain(join(home, ".harnessforce"));
		expect(existsSync(delivery?.statePath ?? "")).toBe(true);
		expectNoBody(h);
	});

	// workspaceの外側がgitでなくても、toolの`cwd`を基点にした相対pathのrepositoryを観測する。
	it("resolves a relative path of a written file against the cwd of the tool", async () => {
		const root = tempDir("hf-root-");
		writeTree(root, { "app/a.ts": "" });
		const app = join(root, "app");
		const { h, run } = session({
			git: async (cwd, args) => {
				if (cwd !== app) return undefined;
				return args.join(" ") === "rev-parse --show-toplevel"
					? app
					: fakeGit()(REPO.cwd, args);
			},
		});
		const inRoot = { workspace_roots: [root] };
		await run("session-start", inRoot);
		await run("work-location", {
			...inRoot,
			cwd: app,
			tool_name: "Write",
			tool_input: { file_path: "a.ts" },
		});
		await run("stop", inRoot);
		expect(h.workDeliveries).toHaveLength(1);
	});

	// git外とremoteの無いrepositoryは、CLIの判定が許可しない。
	it("sends nothing when the CLI does not allow the session", async () => {
		const { h, run } = session({
			userKey: { kind: "notAllowed", message: "not allowed" },
		});
		await run("session-start");
		await run("user-prompt-submit");
		await run("post-tool-use", { tool_name: "MCP:create_issue" });
		await run("stop");
		expect(h.requests).toEqual([]);
	});

	it("sends nothing for an input without a workspace root", async () => {
		const { h, run } = session();
		await run("session-start", { workspace_roots: [] });
		expect(h.requests).toEqual([]);
		expect(h.out()).toBe("");
	});

	it("does not fail when Harnessforce cannot be reached", async () => {
		const { run } = session({ fetchError: new Error("offline") });
		await expect(run("session-start")).resolves.toBeUndefined();
		await expect(run("stop")).resolves.toBeUndefined();
	});
});

// agent-coverage.md「Grok Build」: Agents Windowが動かしたClaude Codeのpluginのhookは、二重に数えないため何も送らない。
describe("a hook of the Claude Code plugin that the Agents Window runs", () => {
	it.each([
		["session-start", { session_id: "c-1", cwd: REPO.cwd, source: "startup" }],
		[
			"pre-tool-use",
			{
				session_id: "c-1",
				cwd: REPO.cwd,
				tool_name: "Bash",
				tool_input: {
					command: "gh pr list --state merged --limit 500 --json mergedAt",
				},
			},
		],
		["stop", { conversation_id: "c-1", cwd: REPO.cwd }],
	])("sends and writes nothing for %s", async (event, input) => {
		const { h } = session();
		await runHook(
			event,
			JSON.stringify({ ...input, cursor_version: "2.1.0" }),
			h.deps,
		);
		expect(h.requests).toEqual([]);
		expect(h.allowRequests).toEqual([]);
		expect(h.out()).toBe("");
	});
});
