import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import {
	lockRules,
	readRulesState,
	rulesStatePath,
} from "@harnessforce/agent-core/repository-rules/store";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { AgentRequest, RunRulesAgent } from "../../src/rules/agents.js";
import { runCli } from "../support/cli.js";

// catch-layers.md「規則を作る処理」
const git = createGitRunner({
	platform: process.platform,
	env: process.env,
	processCwd: "/",
	excludeTarget: false,
});

const answer = {
	tools: [
		{
			tool: "biome",
			suppressions: ["biome-ignore\\b"],
			gate_loosenings: [],
			commands: [{ pattern: "\\bbiome\\b", kind: "lint" }],
			test_skips: [],
		},
	],
	test_files: ["**/*.test.ts"],
	code_files: ["src/**/*.ts"],
	lint_scope: { include: ["**"], exclude: [] },
	type_scope: { include: ["src/**"], exclude: [] },
	strength: { lint_errors: 0, lint_warnings: 0, type_strict: true },
	ci_jobs: [{ job: "check", kinds: ["lint"] }],
	coverage_reports: [],
	change_classes: [{ path: "migrations/**", class: "irreversible" }],
	detectors: [
		{ rule: "CLAUDE.md", patterns: ["export default"] },
		{ rule: "not-a-rule", patterns: ["x"] },
	],
};

function repository() {
	const root = tempDir("hf-rules-repo-");
	execFileSync("git", ["init", "-q", root]);
	writeFileSync(join(root, "CLAUDE.md"), "# No default export\n");
	execFileSync("git", ["-C", root, "add", "-A"]);
	return execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
		encoding: "utf8",
	}).trim();
}

function setup(
	options: { reply?: string; ok?: boolean; config?: unknown } = {},
) {
	const root = repository();
	const homeDir = tempDir("hf-rules-home-");
	if (options.config !== undefined) {
		mkdirSync(join(homeDir, ".harnessforce"));
		writeFileSync(
			join(homeDir, ".harnessforce", "config.json"),
			JSON.stringify(options.config),
		);
	}
	const requests: AgentRequest[] = [];
	// `codex exec --output-schema`のfileは、buildが終わると消える。起動の時点で読む。
	const outputSchemas: unknown[] = [];
	const runRulesAgent: RunRulesAgent = async (request) => {
		requests.push(request);
		const reply = options.reply ?? JSON.stringify(answer);
		// Codexは、pluginを切らない`mcp list`にpluginのMCP serverも返す。それを`-c`で無効にすると、
		// transportの無い設定になり、`codex exec`は起動しない。
		const pluginsOff = request.args.includes("features.plugins=false");
		if (request.args[0] === "mcp")
			return {
				ok: true,
				stdout: pluginsOff
					? '[{"name":"docs"}]'
					: '[{"name":"docs"},{"name":"from-plugin"}]',
				timedOut: false,
			};
		if (request.args.includes("mcp_servers.from-plugin.enabled=false"))
			return { ok: false, stdout: "", timedOut: false };
		const schemaAt = request.args.indexOf("--output-schema");
		if (schemaAt !== -1)
			outputSchemas.push(
				JSON.parse(readFileSync(request.args[schemaAt + 1] ?? "", "utf8")),
			);
		const stdout =
			request.agent === "claude"
				? `\`\`\`json\n${reply}\n\`\`\``
				: [
						{ type: "thread.started", thread_id: "thread-1" },
						{
							type: "item.completed",
							item: { type: "agent_message", text: reply },
						},
					]
						.map((event) => JSON.stringify(event))
						.join("\n");
		return { ok: options.ok ?? true, stdout, timedOut: false };
	};
	const build = (agent = "claude_code") =>
		runCli(["rules", "build", "--agent", agent, "--cwd", root], {
			homeDir,
			hookGit: git,
			hookTmpDir: tempDir("hf-rules-tmp-"),
			runRulesAgent,
		});
	const state = () => readRulesState(rulesStatePath(homeDir, root));
	const change = () => {
		writeFileSync(join(root, "CLAUDE.md"), "# changed\n");
	};
	return { root, homeDir, requests, outputSchemas, build, state, change };
}

describe("harnessforce rules build", () => {
	it("keeps the rules and the detectors of the answer of claude -p", async () => {
		const s = setup();
		expect(await s.build()).toMatchObject({ code: 0 });
		const [request] = s.requests;
		const sessionId = request?.args[request.args.indexOf("--session-id") + 1];
		expect(request?.env).toMatchObject({
			HARNESSFORCE_RULES_BUILD: "1",
			CLAUDE_CODE_ENABLE_TELEMETRY: "0",
		});
		expect(request?.args).toContain("--tools");
		expect(request?.input).toContain("# No default export");
		expect(request?.cwd).not.toBe(s.root);
		const state = await s.state();
		expect(state?.rules).toMatchObject({
			built_by: { agent: "claude_code", agent_session_id: sessionId },
			detector_rules: ["CLAUDE.md"],
			input_hash: state?.attempted_hash,
		});
		expect(state?.detectors).toEqual([answer.detectors[0]]);
	});

	it("takes the session ID of codex exec from its first event and turns its tools and telemetry off", async () => {
		const s = setup();
		expect(await s.build("codex")).toMatchObject({ code: 0 });
		const exec = s.requests.find((r) => r.args[0] === "exec");
		expect(exec?.args).toEqual(
			expect.arrayContaining([
				'otel.exporter="none"',
				"features.shell_tool=false",
				"features.view_image=false",
				"mcp_servers.docs.enabled=false",
			]),
		);
		expect((await s.state())?.rules?.built_by).toEqual({
			agent: "codex",
			agent_session_id: "thread-1",
		});
	});

	it("builds with codex on a machine where a plugin adds an MCP server", async () => {
		const s = setup();
		expect(await s.build("codex")).toMatchObject({ code: 0 });
		expect((await s.state())?.rules).toBeDefined();
	});

	it("gives codex exec the shape of the answer as a strict output schema", async () => {
		const s = setup();
		await s.build("codex");
		const [schema] = s.outputSchemas;
		const keywords = new Set<string>();
		const objects: Record<string, unknown>[] = [];
		const walk = (node: Record<string, unknown>) => {
			for (const key of Object.keys(node)) keywords.add(key);
			if (node.type === "object") objects.push(node);
			for (const child of Object.values(node.properties ?? {})) walk(child);
			for (const child of (node.anyOf as Record<string, unknown>[]) ?? [])
				walk(child);
			if (node.items) walk(node.items as Record<string, unknown>);
		};
		walk(schema as Record<string, unknown>);
		// OpenAIのstrictな形式は、全項目のrequiredとadditionalProperties: falseを求め、長さや個数の制約を持たない。
		expect([...keywords].sort()).toEqual([
			"additionalProperties",
			"anyOf",
			"enum",
			"items",
			"properties",
			"required",
			"type",
		]);
		for (const object of objects) {
			expect(object.additionalProperties).toBe(false);
			expect(object.required).toEqual(Object.keys(object.properties as object));
		}
	});

	it("keeps an answer that sets the optional values it has none of to null", async () => {
		const s = setup({
			reply: JSON.stringify({
				...answer,
				verification_context: null,
				detectors: [
					{ rule: "CLAUDE.md", patterns: ["export default"], files: null },
				],
			}),
		});
		expect(await s.build()).toMatchObject({ code: 0 });
		const state = await s.state();
		expect(state?.rules).not.toHaveProperty("verification_context");
		expect(state?.detectors).toEqual([answer.detectors[0]]);
	});

	// `codex exec --output-schema`は、空の配列、空白を含む名前、正規表現の欄のglobを禁じられない。
	it("leaves out only the values that the rules schema cannot hold", async () => {
		const [tool] = answer.tools;
		const s = setup({
			reply: JSON.stringify({
				...answer,
				tools: [
					{
						...tool,
						tool: "node build scripts",
						suppressions: ["biome-ignore\\b", ""],
						gate_loosenings: ["**/biome.json", "\\boff\\b"],
						commands: [
							{ pattern: "(?i)biome", kind: "lint" },
							{ pattern: "\\bbiome\\b", kind: "lint" },
						],
						test_skips: ["*.skip"],
					},
					{ ...tool, tool: "" },
				],
				test_files: ["", "**/*.test.ts"],
				ci_jobs: [
					{ job: "ci-result", kinds: [] },
					{ job: "test (ubuntu, node 24)", kinds: ["test"] },
					{ job: "check", kinds: ["lint"] },
				],
				coverage_reports: [{ path: "", format: "lcov" }],
				verification_context: "",
				change_classes: [
					{ path: "", class: "external" },
					{ path: "migrations/**", class: "irreversible" },
				],
				detectors: [
					{ rule: "CLAUDE.md", patterns: ["(", "export default"], files: [] },
					{ rule: "AGENTS.md", patterns: [], files: null },
				],
			}),
		});
		expect(await s.build()).toMatchObject({ code: 0, err: "" });
		const state = await s.state();
		expect(state?.rules).toMatchObject({
			tools: [
				{
					tool: "node-build-scripts",
					suppressions: ["biome-ignore\\b"],
					gate_loosenings: ["\\boff\\b"],
					commands: [{ pattern: "\\bbiome\\b", kind: "lint" }],
					test_skips: [],
				},
			],
			test_files: ["**/*.test.ts"],
			ci_jobs: [{ job: "check", kinds: ["lint"] }],
			coverage_reports: [],
			change_classes: [{ path: "migrations/**", class: "irreversible" }],
			detector_rules: ["CLAUDE.md"],
		});
		expect(state?.rules).not.toHaveProperty("verification_context");
		expect(state?.detectors).toEqual([
			{ rule: "CLAUDE.md", patterns: ["export default"] },
		]);
	});

	it("keeps no rule of a detector whose patterns are all broken", async () => {
		const s = setup({
			reply: JSON.stringify({
				...answer,
				detectors: [{ rule: "CLAUDE.md", patterns: ["("] }],
			}),
		});
		expect(await s.build()).toMatchObject({ code: 0 });
		const state = await s.state();
		expect(state?.rules?.detector_rules).toEqual([]);
		expect(state?.detectors).toEqual([]);
	});

	it("starts the agent once for the same inputs", async () => {
		const s = setup();
		await s.build();
		await s.build();
		expect(s.requests).toHaveLength(1);
	});

	it.each([
		["not JSON", "no"],
		["outside the schema", JSON.stringify({ ...answer, files: ["a.ts"] })],
		[
			"without a required value",
			JSON.stringify({ ...answer, tools: undefined }),
		],
	])(
		"discards an answer that is %s and keeps the previous rules",
		async (_name, reply) => {
			const options: { reply?: string } = {};
			const s = setup(options);
			await s.build();
			const before = await s.state();
			options.reply = reply;
			s.change();
			expect(await s.build()).toMatchObject({ code: 1 });
			const after = await s.state();
			expect(after?.rules).toEqual(before?.rules);
			expect(after?.attempted_hash).not.toBe(before?.attempted_hash);
		},
	);

	it("tries the same inputs again when the agent failed to run", async () => {
		const s = setup({ ok: false });
		expect(await s.build()).toMatchObject({ code: 1 });
		await s.build();
		expect(s.requests).toHaveLength(2);
	});

	it.each([
		["turned it off", { repository_rules: false }],
		["chose the metadata preset", { preset: "metadata" }],
	])("starts no agent on a machine that %s", async (_name, config) => {
		const s = setup({ config });
		expect(await s.build()).toMatchObject({ code: 0 });
		expect(s.requests).toEqual([]);
	});

	it("starts no agent while another build of the repository runs", async () => {
		const s = setup();
		await lockRules(rulesStatePath(s.homeDir, s.root), new Date());
		expect(await s.build()).toMatchObject({ code: 0 });
		expect(s.requests).toEqual([]);
	});

	it("rejects other arguments", async () => {
		expect((await runCli(["rules", "build"])).code).toBe(2);
		expect(
			(await runCli(["rules", "build", "--agent", "codex", "--cwd", "rel"]))
				.code,
		).toBe(2);
	});

	it("does nothing in a hook of the agent that builds the rules", async () => {
		let reads = 0;
		const result = await runCli(["hook", "session-start"], {
			env: { HARNESSFORCE_RULES_BUILD: "1" },
			readStdin: async () => {
				reads += 1;
				return Buffer.from("{}");
			},
		});
		expect({ ...result, reads }).toEqual({
			code: 0,
			out: "",
			err: "",
			reads: 0,
		});
	});
});

describe("harnessforce config repository-rules", () => {
	it("turns the build off and on", async () => {
		const homeDir = tempDir("hf-rules-home-");
		const config = (...args: string[]) =>
			runCli(["config", ...args], { homeDir });
		expect((await config("get", "repository-rules")).out).toBe("on\n");
		expect((await config("set", "repository-rules", "off")).code).toBe(0);
		expect((await config("get", "repository-rules")).out).toBe("off\n");
		expect(
			JSON.parse(
				readFileSync(join(homeDir, ".harnessforce", "config.json"), "utf8"),
			),
		).toMatchObject({ repository_rules: false });
		expect((await config("set", "repository-rules", "maybe")).code).not.toBe(0);
	});
});
