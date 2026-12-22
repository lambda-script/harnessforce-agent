import { existsSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { writeTree } from "@harnessforce/test-support/write-tree";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import { parseHookInput } from "../src/input.js";
import {
	fakeGit,
	type HarnessOptions,
	harness,
	isRegistration,
	isUsageSummary,
	REPO,
} from "./support.js";

// agent-coverage.md「Antigravity」。入力の形はhttps://antigravity.google/docs/hooks.md（2026-12-22取得）。
const BODY = ["secret prompt", "secret argument", "secret result"];

const antigravityInput = (input: Record<string, unknown> = {}) => ({
	hookEventName: "SessionStart",
	conversationId: "root-1",
	rootConversationId: "root-1",
	workspacePaths: [REPO.cwd],
	cwd: REPO.cwd,
	transcriptPath: "/home/u/.gemini/transcript.jsonl",
	artifactDirectoryPath: "/home/u/.gemini/brain/root-1",
	modelName: "gemini-3.6-flash-medium",
	lastUserInput: BODY[0],
	...input,
});

const subagent = { conversationId: "child-1", rootConversationId: "root-1" };

const userKey: HarnessOptions["userKey"] = {
	kind: "found",
	key: "hf_ik_ws1_user",
	repositories: ["github.com/acme/web"],
};

function session(options: HarnessOptions = {}) {
	const home = options.homeDir ?? tempDir("hf-home-");
	const h = harness({
		managed: null,
		userKey,
		...options,
		homeDir: home,
		env: {
			HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
			...options.env,
		},
	});
	// hookの1回の起動が返すstdout。
	const run = async (event: string, input: Record<string, unknown> = {}) => {
		const before = h.out().length;
		await runHook(event, JSON.stringify(antigravityInput(input)), {
			...h.deps,
			namedAgent: "antigravity",
		});
		return h.out().slice(before);
	};
	return { h, run, home };
}

const registrations = (h: ReturnType<typeof harness>) =>
	h.bodiesTo("/v1/sessions").map(([item]) => item as Record<string, unknown>);

const summaryOf = (h: ReturnType<typeof harness>) => {
	const [[summary]] = h.bodiesTo("/v1/session-usage") as [
		[Record<string, unknown>],
	];
	expect(isUsageSummary(summary)).toBe(true);
	return summary;
};

const expectNoBody = (h: ReturnType<typeof harness>) => {
	const sent = JSON.stringify(h.bodies());
	for (const body of [...BODY, "transcript.jsonl", ".gemini/brain"])
		expect(sent).not.toContain(body);
};

const toolCall = (name: string, args: Record<string, unknown> = {}) => ({
	toolCall: { id: "t-1", name, args },
});

describe("a session of Antigravity", () => {
	it("is registered as antigravity under the root conversation", async () => {
		const { h, run } = session();
		await run("session-start");
		const [registration] = registrations(h);
		expect(isRegistration(registration)).toBe(true);
		expect(registration).toMatchObject({
			agent: "antigravity",
			agent_session_id: "root-1",
			repository: "github.com/acme/web",
		});
		expect(h.allowRequests.map((request) => request.agent)).toEqual([
			"antigravity",
		]);
		expectNoBody(h);
	});

	it("injects the session context as a system message step", async () => {
		const { run } = session();
		const output = JSON.parse(await run("session-start")) as {
			injectSteps: [{ systemMessage: { systemMessage: string } }];
		};
		expect(Object.keys(output)).toEqual(["injectSteps"]);
		const [step] = output.injectSteps;
		expect(step.systemMessage.systemMessage).toContain(
			"harnessforce agent_session_id: root-1",
		);
		expect(step.systemMessage.systemMessage).toContain(
			"In Antigravity, pass `--agent antigravity` to `harnessforce session start`.",
		);
	});

	it("injects nothing when this machine chose no session context", async () => {
		const { h, run } = session({
			userKey: { ...userKey, context: { level: "none" } },
		});
		expect(await run("session-start")).toBe("{}\n");
		expect(registrations(h)).toHaveLength(1);
	});

	it("injects only the linking guide when this machine chose minimal", async () => {
		const { run } = session({
			userKey: { ...userKey, context: { level: "minimal" } },
		});
		const output = await run("session-start");
		expect(output).toContain("harnessforce agent_session_id: root-1");
		expect(output).not.toContain("Red Flags");
	});

	it("starts no second Session and injects nothing for a subagent", async () => {
		const { h, run } = session();
		expect(await run("session-start", subagent)).toBe("{}\n");
		expect(h.requests).toEqual([]);
		expect(h.allowRequests).toEqual([]);
	});

	// 古いAntigravityは`rootConversationId`を送らない。subagentを別のSessionにしないため、送らない。
	it("sends nothing without rootConversationId", async () => {
		const { h, run } = session();
		const old = { rootConversationId: undefined };
		expect(await run("session-start", old)).toBe("{}\n");
		expect(h.requests).toEqual([]);
		// SessionStartより後のhookも、入力を読まない。
		expect(
			parseHookInput(JSON.stringify(antigravityInput(old)), {}, "antigravity"),
		).toBeUndefined();
	});

	it("sends nothing from a conversation with no workspace", async () => {
		const { h, run } = session();
		await run("session-start", { cwd: "", workspacePaths: [] });
		expect(h.requests).toEqual([]);
	});

	it("takes the first workspace when cwd is empty", async () => {
		const { h, run } = session();
		await run("session-start", { cwd: "" });
		expect(registrations(h)).toHaveLength(1);
	});

	it.each([
		[
			"outside a git repository",
			{ "rev-parse --is-inside-work-tree": "false" },
		],
		["without a remote", { remote: "", "remote get-url origin": undefined }],
	])("sends no registration %s", async (_, git) => {
		const { h, run } = session({
			git: fakeGit(git),
			userKey: { kind: "notAllowed", message: "not allowed" },
		});
		for (const event of ["session-start", "pre-invocation", "stop"])
			await run(event);
		expect(h.requests).toEqual([]);
	});

	it("sends nothing from a repository that is not allowed", async () => {
		const { h, run } = session({
			userKey: { kind: "notAllowed", message: "not allowed" },
		});
		for (const event of ["session-start", "pre-invocation", "stop"])
			await run(event);
		await run("post-tool-use", toolCall("invoke_subagent"));
		expect(h.requests).toEqual([]);
	});

	// 「promptの送信のhookはnative形式に無い。登録の再送は、PreInvocationで行う」。
	it("sends the registration again at the first model invocation only", async () => {
		const { h, run } = session();
		await run("session-start");
		await run("pre-invocation", subagent);
		expect(registrations(h)).toHaveLength(1);
		expect(await run("pre-invocation", { invocationNum: 0 })).toBe("{}\n");
		await run("pre-invocation", { invocationNum: 1 });
		const [first, second, ...rest] = registrations(h);
		expect(second).toEqual(first);
		expect(rest).toEqual([]);
	});

	it("counts subagents and MCP calls of the whole conversation in one summary", async () => {
		const home = tempDir("hf-home-");
		writeTree(home, {
			".gemini/config/mcp_config.json": JSON.stringify({
				mcpServers: { linear: {}, github: {} },
			}),
		});
		const { h, run } = session({ homeDir: home });
		await run("session-start");
		await run("post-tool-use", {
			...subagent,
			...toolCall("call_mcp_tool", {
				ServerName: "linear",
				ToolName: "create_issue",
				Arguments: { title: BODY[1] },
			}),
			result: BODY[2],
		});
		await run("post-tool-use", {
			...toolCall("mcp_github_get_pull_request"),
			error: BODY[2],
		});
		expect(
			await run("post-tool-use", {
				...toolCall("invoke_subagent", {
					Subagents: [
						{ TypeName: "research", Prompt: BODY[1], Role: BODY[1] },
						{ TypeName: "research", Prompt: BODY[1], Role: BODY[1] },
					],
				}),
			}),
		).toBe("{}\n");
		expect(await run("stop")).toBe('{"decision":"stop"}\n');
		expect(summaryOf(h)).toMatchObject({
			agent: "antigravity",
			agent_session_id: "root-1",
			subagents: { other: { calls: 2, failures: 0 } },
			mcp_servers: {
				items: [
					{ name: "github", calls: 1, failures: 1 },
					{ name: "linear", calls: 1, failures: 0 },
				],
			},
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
		const inRoot = { cwd: root, workspacePaths: [root] };
		await run("session-start", inRoot);
		expect(
			await run("work-location", {
				...inRoot,
				...toolCall("write_file", { Path: "src/a.ts", Content: BODY[1] }),
			}),
		).toBe("{}\n");
		await run("stop", inRoot);
		const [delivery] = h.workDeliveries;
		expect(delivery).toMatchObject({
			cwd: root,
			sessionId: "root-1",
			agent: "antigravity",
		});
		expect(delivery?.statePath).toContain(join(home, ".harnessforce"));
		expect(existsSync(delivery?.statePath ?? "")).toBe(true);
		expectNoBody(h);
	});

	it.each([
		[
			"a command that moved there",
			"run_command",
			(root: string) => ({ CommandLine: `cd ${root} && ls` }),
			"",
			// correlation.md「Bashのcommandの先頭のpath」: Windowsではcommandのpathを観測しない。
			process.platform === "win32" ? 0 : 1,
		],
		[
			"a failed edit",
			"edit_file",
			(root: string) => ({ Path: join(root, "a.ts") }),
			"boom",
			0,
		],
	])(
		"observes the repository of %s",
		async (_, name, args, error, expected) => {
			const root = tempDir("hf-root-");
			writeTree(root, { "a.ts": "" });
			const { h, run } = session({
				git: async (cwd, gitArgs) => {
					if (cwd !== root) return undefined;
					return gitArgs.join(" ") === "rev-parse --show-toplevel"
						? root
						: fakeGit()(REPO.cwd, gitArgs);
				},
			});
			await run("session-start");
			await run("work-location", { ...toolCall(name, args(root)), error });
			await run("stop");
			expect(h.workDeliveries).toHaveLength(expected);
		},
	);

	it("does not stop the agent when Harnessforce is unreachable", async () => {
		const { run } = session({ fetchError: new TypeError("fetch failed") });
		expect(await run("session-start")).toContain("injectSteps");
		expect(await run("pre-invocation")).toBe("{}\n");
		expect(await run("stop")).toBe('{"decision":"stop"}\n');
	});

	it.each([
		["session-start", "{}\n"],
		["stop", '{"decision":"stop"}\n'],
	])("answers %s with JSON for an input it cannot read", async (event, out) => {
		const { h } = session();
		await runHook(event, "not json", {
			...h.deps,
			namedAgent: "antigravity",
		});
		expect(h.out()).toBe(out);
	});
});
