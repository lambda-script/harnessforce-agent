import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	hashFileContent,
	hashValue,
} from "@harnessforce/agent-core/config/canonical";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { writeTree } from "@harnessforce/test-support/write-tree";
import { describe, expect, it } from "vitest";
import {
	type CodexCollectOptions,
	collectCodexConfig,
} from "../../src/hook/codex-config.js";

// correlation.md「Codexの構成の収集」。
const fileHash = (content: string) =>
	hashFileContent(Buffer.from(content, "utf8"));
const json = (value: unknown) => JSON.stringify(value);

function fixture(env: CodexCollectOptions["env"] = {}) {
	const root = tempDir("hf-codex-config-");
	const managedDir = join(root, "managed");
	const options: CodexCollectOptions = {
		projectRoot: join(root, "project"),
		homeDir: join(root, "home"),
		managedDir,
		env,
		isExpired: () => false,
	};
	for (const dir of [options.projectRoot, options.homeDir, managedDir])
		mkdirSync(dir, { recursive: true });
	return {
		options,
		project: (files: Record<string, string>) =>
			writeTree(options.projectRoot, files),
		home: (files: Record<string, string>) => writeTree(options.homeDir, files),
		managed: (files: Record<string, string>) => writeTree(managedDir, files),
	};
}

async function components(options: CodexCollectOptions) {
	const result = await collectCodexConfig(options);
	if (result.kind !== "collected") throw new Error(result.reason);
	return result.components;
}

const trust = (projectRoot: string, level: string) =>
	`[projects.${JSON.stringify(projectRoot)}]\ntrust_level = "${level}"\n`;

describe("codex user and repository components", () => {
	it("collects the files and config.toml values codex reads", async () => {
		const f = fixture();
		f.home({
			".codex/AGENTS.override.md": "override",
			".codex/AGENTS.md": "global",
			".codex/config.toml": [
				'model = "gpt-5.5"',
				'approval_policy = "on-request"',
				'sandbox_mode = "workspace-write"',
				"",
				"[[hooks.SessionStart]]",
				"[[hooks.SessionStart.hooks]]",
				'type = "command"',
				'command = "harnessforce hook session-start"',
				"",
				"[hooks.state.x]",
				"enabled = true",
				"",
				"[mcp_servers.harnessforce]",
				'url = "https://api.example.test/mcp?token=secret"',
				'bearer_token_env_var = "HF_TOKEN"',
				'http_headers = { Authorization = "Bearer secret" }',
				'oauth = { client_secret = "secret" }',
			].join("\n"),
			".codex/hooks.json": json({
				hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }] },
			}),
			".agents/skills/ship/SKILL.md": "ship",
			".codex/skills/ship/SKILL.md": "old ship",
			".codex/skills/legacy/SKILL.md": "legacy",
		});
		f.project({
			"AGENTS.md": "repo rules",
			".agents/skills/review/SKILL.md": "review",
			".codex/skills/deploy/SKILL.md": "deploy",
			".codex/config.toml": 'model = "o3"',
		});

		expect(await components(f.options)).toEqual([
			{
				kind: "hook",
				source: "user",
				id: "config.toml:SessionStart",
				hash: hashValue([
					{
						hooks: [
							{ type: "command", command: "harnessforce hook session-start" },
						],
					},
				]),
			},
			{
				kind: "hook",
				source: "user",
				id: "hooks.json:Stop",
				hash: hashValue([{ hooks: [{ type: "command", command: "x" }] }]),
			},
			{
				kind: "mcp_server",
				source: "user",
				id: "harnessforce",
				hash: hashValue({
					bearer_token_env_var: "HF_TOKEN",
					http_headers: ["Authorization"],
					url: "https://api.example.test/mcp",
				}),
			},
			{
				kind: "model",
				source: "user",
				id: "gpt-5.5",
				hash: hashValue("gpt-5.5"),
			},
			{
				kind: "permissions",
				source: "user",
				id: "config.toml:permissions",
				hash: hashValue({
					approval_policy: "on-request",
					sandbox_mode: "workspace-write",
				}),
			},
			{
				kind: "rule",
				source: "repository",
				id: "AGENTS.md",
				hash: fileHash("repo rules"),
			},
			{
				kind: "rule",
				source: "user",
				id: "AGENTS.override.md",
				hash: fileHash("override"),
			},
			{
				kind: "skill",
				source: "repository",
				id: "deploy",
				hash: fileHash("deploy"),
			},
			{
				kind: "skill",
				source: "repository",
				id: "review",
				hash: fileHash("review"),
			},
			{
				kind: "skill",
				source: "user",
				id: "legacy",
				hash: fileHash("legacy"),
			},
			{
				kind: "skill",
				source: "user",
				id: "ship",
				hash: fileHash("ship"),
			},
		]);
	});

	it("reads the repository config only when the user config trusts the project root", async () => {
		const f = fixture();
		f.project({
			".codex/config.toml": 'model = "o3"',
			".codex/hooks.json": json({ hooks: { Stop: [] } }),
		});
		f.home({ ".codex/config.toml": trust(f.options.projectRoot, "trusted") });

		const ids = (await components(f.options)).map(
			(c) => `${c.kind}/${c.source}/${c.id}`,
		);
		expect(ids).toEqual([
			"hook/repository/hooks.json:Stop",
			"model/repository/o3",
		]);
	});

	it("skips the repository AGENTS files when the project root is untrusted", async () => {
		const f = fixture();
		f.project({ "AGENTS.md": "rules", ".codex/config.toml": 'model = "o3"' });
		f.home({ ".codex/config.toml": trust(f.options.projectRoot, "untrusted") });

		const result = await collectCodexConfig(f.options);
		expect(result).toEqual({ kind: "collected", components: [] });
	});

	it("takes an existing repository AGENTS.override.md even when it is empty", async () => {
		const f = fixture();
		f.project({ "AGENTS.override.md": "", "AGENTS.md": "rules" });
		f.home({ ".codex/AGENTS.override.md": "  \n", ".codex/AGENTS.md": "g" });

		const rules = (await components(f.options)).filter(
			(c) => c.kind === "rule",
		);
		expect(rules.map((c) => `${c.source}/${c.id}`)).toEqual([
			"repository/AGENTS.override.md",
			"user/AGENTS.md",
		]);
	});

	it("uses CODEX_HOME when it is absolute and drops user components when it is relative", async () => {
		const f = fixture();
		const home = join(f.options.homeDir, "elsewhere");
		writeTree(home, { "AGENTS.md": "moved" });
		f.home({ ".codex/AGENTS.md": "default" });

		const moved = await components({ ...f.options, env: { CODEX_HOME: home } });
		expect(moved.map((c) => c.hash)).toEqual([fileHash("moved")]);
		const relative = await collectCodexConfig({
			...f.options,
			env: { CODEX_HOME: "relative" },
		});
		expect(relative).toEqual({ kind: "collected", components: [] });
	});

	it("maps TOML values that JSON cannot hold to strings", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": [
				"[mcp_servers.big]",
				"command = 'srv'",
				"startup_timeout_sec = 1.0",
				"tool_timeout_sec = inf",
				"limit = 9007199254740993",
				"since = 1979-05-27T07:32:00Z",
			].join("\n"),
		});

		expect(await components(f.options)).toEqual([
			{
				kind: "mcp_server",
				source: "user",
				id: "big",
				hash: hashValue({
					command: "srv",
					limit: "9007199254740993",
					since: "1979-05-27T07:32:00Z",
					startup_timeout_sec: 1,
					tool_timeout_sec: "inf",
				}),
			},
		]);
	});
});

describe("codex managed components", () => {
	it("merges config.toml and managed_config.toml and reads requirements.toml hooks", async () => {
		const f = fixture();
		f.managed({
			"config.toml": 'model = "a"\nsandbox_mode = "read-only"',
			"managed_config.toml": 'model = "b"',
			"requirements.toml": [
				"[hooks]",
				'managed_dir = "/opt/hooks"',
				"[[hooks.SessionStart]]",
				"[[hooks.SessionStart.hooks]]",
				'type = "command"',
				'command = "harnessforce hook session-start"',
			].join("\n"),
			"skills/policy/SKILL.md": "policy",
		});

		const ids = (await components(f.options)).map(
			(c) => `${c.kind}/${c.source}/${c.id}`,
		);
		expect(ids).toEqual([
			"hook/managed/requirements.toml:SessionStart",
			"model/managed/b",
			"permissions/managed/config.toml:permissions",
			"skill/managed/policy",
		]);
	});
});

describe("codex plugin components", () => {
	const cache = (version: string, files: Record<string, string>) =>
		Object.fromEntries(
			Object.entries(files).map(([path, content]) => [
				`.codex/plugins/cache/acme/deploy/${version}/${path}`,
				content,
			]),
		);
	const enable = (enabled = true) =>
		`[plugins."deploy@acme"]\nenabled = ${enabled}\n`;

	it("follows the plugin manifest for skills, hooks and MCP servers", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": enable(),
			...cache("1.2.0", {
				".codex-plugin/plugin.json": json({
					skills: ["./skills/ship"],
					hooks: "./codex-hooks.json",
					mcpServers: "./codex-mcp.json",
				}),
				"skills/ship/SKILL.md": "ship",
				"skills/claude-only/SKILL.md": "claude",
				"hooks/hooks.json": json({ hooks: { SessionStart: [] } }),
				"codex-hooks.json": json({ hooks: {} }),
				".mcp.json": json({
					mcpServers: { claude: { url: "https://a.test" } },
				}),
				"codex-mcp.json": json({ mcpServers: {} }),
			}),
		});

		expect(await components(f.options)).toEqual([
			{
				kind: "skill",
				source: "plugin",
				id: "deploy@acme:ship",
				version: "1.2.0",
				hash: fileHash("ship"),
			},
		]);
	});

	it("reads the default layout without a manifest and prefers the local version", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", { "skills/old/SKILL.md": "old" }),
			...cache("local", {
				"skills/ship/SKILL.md": "ship",
				"hooks/hooks.json": json({ hooks: { Stop: [] } }),
			}),
		});

		const ids = (await components(f.options)).map(
			(c) => `${c.id}@${c.version}`,
		);
		expect(ids).toEqual(["deploy@acme:Stop@local", "deploy@acme:ship@local"]);
	});

	it("skips disabled plugins and plugins with several versions and no local one", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", { "skills/a/SKILL.md": "a" }),
			...cache("2.0.0", { "skills/a/SKILL.md": "a" }),
		});
		expect(await collectCodexConfig(f.options)).toEqual({
			kind: "collected",
			components: [],
		});

		const g = fixture();
		g.managed({ "managed_config.toml": enable(false) });
		g.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", { "skills/a/SKILL.md": "a" }),
		});
		expect(await collectCodexConfig(g.options)).toEqual({
			kind: "collected",
			components: [],
		});
	});

	it("ignores manifest paths that leave the plugin directory", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": enable(),
			"secret/SKILL.md": "outside",
			...cache("1.0.0", {
				"plugin.json": json({ skills: "../../../../../secret" }),
			}),
		});
		expect(await collectCodexConfig(f.options)).toEqual({
			kind: "collected",
			components: [],
		});
	});

	it("layers the plugin switches in codex's order", async () => {
		const f = fixture();
		f.managed({ "config.toml": enable(false) });
		f.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", { "skills/a/SKILL.md": "a" }),
		});
		expect((await components(f.options)).map((c) => c.id)).toEqual([
			"deploy@acme:a",
		]);

		const g = fixture();
		g.project({ ".codex/config.toml": enable(false) });
		g.home({
			".codex/config.toml": `${enable()}${trust(g.options.projectRoot, "trusted")}`,
			...cache("1.0.0", { "skills/a/SKILL.md": "a" }),
		});
		expect(await collectCodexConfig(g.options)).toEqual({
			kind: "collected",
			components: [],
		});
	});

	it("rejects a manifest path with .. even when it resolves inside, and skips an unreadable manifest", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", {
				"plugin.json": json({ skills: ["./skills/a", "skills/../skills/b"] }),
				"skills/a/SKILL.md": "a",
				"skills/b/SKILL.md": "b",
				"hooks/hooks.json": json({ hooks: { Stop: [] } }),
			}),
		});
		expect((await components(f.options)).map((c) => c.id)).toEqual([
			"deploy@acme:Stop",
		]);

		const g = fixture();
		g.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", {
				".codex-plugin/plugin.json": "{",
				"skills/a/SKILL.md": "a",
			}),
		});
		expect(await collectCodexConfig(g.options)).toEqual({
			kind: "collected",
			components: [],
		});
	});

	it("drops codex secrets from a plugin's MCP servers", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml": enable(),
			...cache("1.0.0", {
				".mcp.json": json({
					mcpServers: {
						api: {
							url: "https://a.test/mcp",
							http_headers: { Authorization: "Bearer secret" },
							oauth: { client_secret: "secret" },
						},
					},
				}),
			}),
		});
		expect(await components(f.options)).toEqual([
			{
				kind: "mcp_server",
				source: "plugin",
				id: "deploy@acme:api",
				version: "1.0.0",
				hash: hashValue({
					http_headers: ["Authorization"],
					url: "https://a.test/mcp",
				}),
			},
		]);
	});
});

describe("codex TOML files", () => {
	it("writes a date-time with a space as RFC 3339 and skips a file it cannot parse", async () => {
		const f = fixture();
		f.home({
			".codex/config.toml":
				"[mcp_servers.a]\ncommand = 'x'\nsince = 1979-05-27 07:32:00z\n",
		});
		f.managed({
			"config.toml": "model = ",
			"hooks.json": json({ hooks: { Stop: [] } }),
		});
		expect(await components(f.options)).toEqual([
			{
				kind: "hook",
				source: "managed",
				id: "hooks.json:Stop",
				hash: hashValue([]),
			},
			{
				kind: "mcp_server",
				source: "user",
				id: "a",
				hash: hashValue({ command: "x", since: "1979-05-27T07:32:00Z" }),
			},
		]);
	});
});
