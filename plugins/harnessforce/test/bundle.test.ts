import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudIngestBaseFor } from "@harnessforce/agent-core/cloud";
import {
	managedDirFor,
	readManagedEnv,
} from "@harnessforce/agent-core/managed";
import { vulnerableNodeLine } from "@harnessforce/agent-core/node-security";
import {
	linkingGuide,
	usingHarnessforceBody,
} from "@harnessforce/agent-core/using-harnessforce";
import { buildConfigFrom } from "@harnessforce/cli/scripts/build-config.mjs";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const built = fileURLToPath(new URL("../dist/marketplace", import.meta.url));
// correlation.md「session context」: SessionStartはsession IDをcontextへ渡すJSONのobject1つだけを出す。
const SESSION_CONTEXT = `${JSON.stringify({
	hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: `harnessforce agent_session_id: s-1\n\n${usingHarnessforceBody}`,
	},
})}\n`;
// claude.aiは変数を展開しないため、既定の接続先をそのまま書く。
const mcpUrl = (base: string) => `${base.replace(/\/+$/, "")}/mcp`;
// buildの出力をnode_modulesの無い場所へ写し、bundleが依存packageを実行時に解決しないことも確かめる。
let marketplace: string;
let hookScript: string;
beforeAll(() => {
	marketplace = join(mkdtempSync(join(tmpdir(), "hf-marketplace-")), "out");
	cpSync(built, marketplace, { recursive: true });
	afterAll(() =>
		rmSync(dirname(marketplace), { recursive: true, force: true }),
	);
	hookScript = join(
		marketplace,
		"plugins/harnessforce/scripts/harnessforce-hook.cjs",
	);
});

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
// test用のidentityはenvで渡し、git configへ書かない。
const identity = {
	GIT_AUTHOR_NAME: "hook-test",
	GIT_AUTHOR_EMAIL: "hook-test@example.test",
	GIT_COMMITTER_NAME: "hook-test",
	GIT_COMMITTER_EMAIL: "hook-test@example.test",
};
const withoutGitVariables = (env: NodeJS.ProcessEnv) =>
	Object.fromEntries(
		Object.entries(env).filter(([name]) => !name.startsWith("GIT_")),
	);
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function makeRepo() {
	const dir = realpathSync(tempDir("hf-repo-"));
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", dir, ...args], {
			// 実行中の環境のGIT_DIRなどでtestの外のrepositoryを触らない。
			env: { ...withoutGitVariables(process.env), ...identity },
		})
			.toString()
			.trim();
	git("init", "-q", "-b", "eng-42-login");
	git("remote", "add", "origin", "git@github.com:Acme/Web.git");
	git(
		"-c",
		"commit.gpgsign=false",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"login",
	);
	return { dir, head: git("rev-parse", "HEAD") };
}

type Reply = "accept" | "revoke" | "hang";

async function startIngest(reply: Reply) {
	const received: {
		url?: string;
		headers: IncomingHttpHeaders;
		body: unknown;
	}[] = [];
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		received.push({
			url: req.url,
			headers: req.headers,
			body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
		});
		if (reply === "hang") return;
		if (reply === "revoke") return res.writeHead(401).end();
		res
			.writeHead(200, { "content-type": "application/json" })
			.end(JSON.stringify({ accepted: 1, rejected: [] }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	cleanups.push(() => {
		server.closeAllConnections();
		server.close();
	});
	const { port } = server.address() as AddressInfo;
	return { endpoint: `http://127.0.0.1:${port}/base/`, received };
}

// `harnessforce login`が書くuser settingsのテレメトリの設定（correlation.md「送信の健全性」）。
// envとotelHeadersHelperは構成のcomponentにならないため、config snapshotの内容を変えない。
function loginHome(): string {
	const home = tempDir("hf-home-");
	mkdirSync(join(home, ".claude"), { recursive: true });
	writeFileSync(
		join(home, ".claude/settings.json"),
		JSON.stringify({
			env: {
				CLAUDE_CODE_ENABLE_TELEMETRY: "1",
				OTEL_METRICS_EXPORTER: "otlp",
				OTEL_LOGS_EXPORTER: "otlp",
				OTEL_TRACES_EXPORTER: "otlp",
				OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
			},
			otelHeadersHelper: "harnessforce otel-headers",
		}),
	);
	return home;
}

// testを実行するNode.jsが修正前の版でも、各testが見る出力は修正済みの版と同じにする。
// hookが足す更新の案内の1行だけを外し、他のmessageはそのまま残す。
function withoutNodeLine(stdout: string): string {
	const line = vulnerableNodeLine(process.versions.node);
	if (line === undefined || stdout === "") return stdout;
	const output = JSON.parse(stdout) as { systemMessage?: string };
	if (output.systemMessage !== line) return stdout;
	const { systemMessage: _line, ...rest } = output;
	return Object.keys(rest).length === 0 ? "" : `${JSON.stringify(rest)}\n`;
}

// homeは`harnessforce login`の後の一時directoryを既定とし、testを実行する利用者の~/.claudeを読まない。
function runBundle(
	event: string,
	input: object,
	env: Record<string, string>,
	home = loginHome(),
	cwd?: string,
	script = hookScript,
) {
	return new Promise<{
		code: number | null;
		stdout: string;
		stderr: string;
		elapsedMs: number;
	}>((resolve) => {
		const began = Date.now();
		const child = spawn(process.execPath, [script, event], {
			...(cwd ? { cwd } : {}),
			env: {
				PATH: process.env.PATH ?? "",
				HOME: home,
				USERPROFILE: home,
				...env,
			},
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("close", (code) =>
			resolve({
				code,
				stdout: withoutNodeLine(stdout),
				stderr,
				elapsedMs: Date.now() - began,
			}),
		);
		child.stdin.end(JSON.stringify(input));
	});
}

// `harnessforce allow`の代わりのscript。keychainには触れず、固定のkeyを返す。
function hfReturning(key: string): string {
	const dir = tempDir("hf-bin-");
	const hf = join(dir, "harnessforce");
	writeFileSync(
		hf,
		`#!/bin/sh\n[ "$1" = allow ] && printf '{"authorization":"Bearer ${key}","omit_config_and_usage":false,"repositories":[]}'\n`,
	);
	chmodSync(hf, 0o755);
	return dir;
}

// managed settingsのdirectoryは端末の実pathでbundleからは差し替えられないため、利用者用のkeyの経路で送る。
// Workspace用のkeyの選び方はunit testで確かめる。
const env = (endpoint: string) => ({
	HARNESSFORCE_ENDPOINT: endpoint,
	HARNESSFORCE_WORKSPACE_ID: "ws1",
	PATH: `${hfReturning("hf_ik_ws1_secret")}:${process.env.PATH ?? ""}`,
});

describe("built marketplace", () => {
	// environments.md「接続先」: 名前とentryはrepositoryと同じにし、pluginはnpmでなく同じdirectoryの中のbuildの出力から配る。
	const repositoryDefinition = (definition: string) =>
		readJson(
			fileURLToPath(new URL(`../../../${definition}`, import.meta.url)),
		) as { plugins: { name: string }[] };
	const servingBuildOutput = (definition: string) => {
		const repository = repositoryDefinition(definition);
		return {
			...repository,
			plugins: repository.plugins.map((entry) => ({
				...entry,
				source: `./plugins/${entry.name}`,
			})),
		};
	};

	it("is a local marketplace that lists the harnessforce plugins from the build output", () => {
		expect(
			readJson(join(marketplace, ".claude-plugin/marketplace.json")),
		).toEqual(servingBuildOutput(".claude-plugin/marketplace.json"));
		for (const name of ["harnessforce", "harnessforce-mcp"])
			expect(
				readJson(
					join(marketplace, `plugins/${name}/.claude-plugin/plugin.json`),
				),
			).toMatchObject({ name });
	});

	// Codexは`.agents/plugins/marketplace.json`を先に読む。localのmarketplaceでもrepositoryと同じ名前とentryを読ませる。
	it("gives Codex the same definition from the build output", () =>
		expect(
			readJson(join(marketplace, ".agents/plugins/marketplace.json")),
		).toEqual(servingBuildOutput(".agents/plugins/marketplace.json")));

	// Claude Codeが展開するplaceholderであり、JSのtemplateではない。
	const pluginRoot = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
	const hookCommand = (arg: string) => ({
		type: "command",
		command: "node",
		args: [`${pluginRoot}/scripts/harnessforce-hook.cjs`, arg],
	});

	it.each([
		["SessionStart", "session-start"],
		["SessionEnd", "session-end"],
	])("runs the bundled hook for %s in exec form", (event, arg) => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		expect(hooks[event]).toEqual([
			{ hooks: [{ ...hookCommand(arg), timeout: 10 }] },
		]);
		expect(existsSync(hookScript)).toBe(true);
	});

	// correlation.md「agentの待ち」: hookは送信を待たずに返すため、asyncのgroupで動かす。
	const waitGroup = () => ({
		hooks: [{ ...hookCommand("session-wait"), async: true }],
	});

	it("runs the prompt hook and the wait hook for UserPromptSubmit", () => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		expect(hooks.UserPromptSubmit).toEqual([
			{ hooks: [{ ...hookCommand("user-prompt-submit"), timeout: 10 }] },
			waitGroup(),
		]);
	});

	// correlation.md「数えるhook」: agentを待たせないようasyncで動かす。
	it.each([
		["PostToolUseFailure", "post-tool-use-failure", "^(Skill|Agent|Task)$|__"],
		["UserPromptExpansion", "user-prompt-expansion", undefined],
		["PostCompact", "post-compact", undefined],
	])("counts %s with an async hook", (event, arg, matcher) => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		expect(hooks[event]).toEqual([
			{
				...(matcher === undefined ? {} : { matcher }),
				hooks: [{ ...hookCommand(arg), async: true }],
			},
			...(event === "PostToolUseFailure" ? [waitGroup()] : []),
		]);
	});

	// catch-layers.md「Weekly limit」: Claude Codeのerrorの種類のうち、上限に当たったものだけで起動する。
	it("counts StopFailure with an async hook for rate limits only", () => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		expect(hooks.StopFailure).toEqual([
			{
				matcher: "rate_limit",
				hooks: [{ ...hookCommand("stop-failure"), async: true }],
			},
		]);
	});

	it("counts a permission prompt and sends its wait in separate groups", () => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		const matcher = "^permission_prompt$";
		expect(hooks.Notification).toEqual([
			{
				matcher,
				hooks: [{ ...hookCommand("permission-request"), async: true }],
			},
			{ matcher, ...waitGroup() },
		]);
	});

	// correlation.md「数えるhook」「sessionの作業位置」: PostToolUseは数えるgroupと作業位置のgroupを分ける。
	it("runs PostToolUse in a counting, a work location and a wait group", () => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		expect(hooks.PostToolUse).toEqual([
			{
				matcher: "^(Skill|Agent|Task)$|__",
				hooks: [{ ...hookCommand("post-tool-use"), async: true }],
			},
			{
				matcher: "^(Write|Edit|Bash)$",
				hooks: [{ ...hookCommand("work-location"), async: true }],
			},
			waitGroup(),
		]);
	});

	// correlation.md「sessionの作業位置」: turnの終わりとworking directoryの移動をagentを待たせずに観測する。
	it.each([
		["CwdChanged", "cwd-changed"],
		["Stop", "stop"],
	])("observes work locations at %s with an async hook", (event, arg) => {
		const { hooks } = readJson(
			join(marketplace, "plugins/harnessforce/hooks/hooks.json"),
		);
		expect(hooks[event]).toEqual([
			{ hooks: [{ ...hookCommand(arg), async: true }] },
			...(event === "Stop" ? [waitGroup()] : []),
		]);
	});

	// correlation.md「接続先」: MCP serverのURLはCLIの既定の接続先と同じbuildの入力から作る。
	// agent-coverage.md「Grok Build」: Terminal UIはexec形式の`args`を読まないため、自分のmanifestからshell形式のhookを読む。
	it("gives the Grok Build terminal UI the shell form of the hooks from its own manifest", () => {
		const root = join(marketplace, "plugins/harnessforce");
		const manifest = readJson(join(root, ".grok-plugin/plugin.json"));
		expect(manifest).toEqual({
			name: "harnessforce",
			version: readJson(join(root, ".claude-plugin/plugin.json")).version,
			description: expect.any(String),
			hooks: "./grok/terminal-hooks.json",
		});
		const { hooks } = readJson(join(root, manifest.hooks));
		const claude = readJson(join(root, "hooks/hooks.json")).hooks;
		expect(Object.keys(hooks).sort()).toEqual(
			Object.keys(claude)
				.map((event) =>
					event === "Notification" ? "PermissionRequest" : event,
				)
				.sort(),
		);
		expect(hooks.SessionStart).toEqual([
			{
				hooks: [
					{
						type: "command",
						command: `node "${pluginRoot}/scripts/harnessforce-hook.cjs" session-start`,
						timeout: 10,
					},
				],
			},
		]);
	});

	// shell形のcommandはpathの空白をquoteで守り、exec形式はshellを通さない。
	it.skipIf(process.platform === "win32")(
		"runs both forms of the hook command from a plugin folder whose path has spaces and a dollar sign",
		() => {
			const root = join(tempDir("hf-shell-"), "a folder $x");
			cpSync(join(marketplace, "plugins/harnessforce"), root, {
				recursive: true,
			});
			const handlerOf = (file: string) =>
				readJson(join(root, file)).hooks.SessionStart[0].hooks[0];
			const env = { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: root };
			const options = { env, input: "not json", encoding: "utf8" } as const;
			const { command, args } = handlerOf("hooks/hooks.json");
			for (const result of [
				spawnSync(
					command,
					args.map((arg: string) => arg.replace(pluginRoot, () => root)),
					options,
				),
				spawnSync(
					"sh",
					["-c", handlerOf("grok/terminal-hooks.json").command],
					options,
				),
			])
				expect({ status: result.status, stderr: result.stderr }).toEqual({
					status: 0,
					stderr: "",
				});
		},
	);

	it("declares the MCP server at <connection>/mcp over HTTP, from the CLI's build input", () => {
		const { url } = readJson(
			fileURLToPath(
				new URL(
					"../../../packages/cli/dist/build-config.json",
					import.meta.url,
				),
			),
		);
		expect(
			readJson(join(marketplace, "plugins/harnessforce-mcp/.mcp.json")),
		).toEqual({
			mcpServers: {
				harnessforce: {
					type: "http",
					url: mcpUrl(url),
				},
			},
		});
	});

	it("bundles the session recording skill unchanged", () =>
		expect(
			readFileSync(
				join(
					marketplace,
					"plugins/harnessforce/skills/record-session/SKILL.md",
				),
				"utf8",
			),
		).toBe(
			readFileSync(
				new URL("../skills/record-session/SKILL.md", import.meta.url),
				"utf8",
			),
		));

	// improvement-loop.md「構成」: `/harnessforce:insights`はpluginのcommandであり、提案を作る公開のskillとともに配る。
	it.each(["commands/insights.md", "skills/propose-improvements/SKILL.md"])(
		"bundles %s unchanged",
		(path) =>
			expect(
				readFileSync(join(marketplace, "plugins/harnessforce", path), "utf8"),
			).toBe(readFileSync(new URL(`../${path}`, import.meta.url), "utf8")),
	);

	// correlation.md「commandの解決」: insightsのscriptはagent-coreの解決を同梱し、node_modulesの無い場所でも動く。
	it("bundles the insights script so that it runs without node_modules", () => {
		const result = spawnSync(
			process.execPath,
			[
				join(
					marketplace,
					"plugins/harnessforce/skills/propose-improvements/scripts/summarize.mjs",
				),
				"clear",
			],
			{ encoding: "utf8" },
		);
		expect(result).toMatchObject({
			status: 2,
			stderr: "Usage: /harnessforce:insights [--all] [--no-send]\n",
		});
	});

	// environments.md「接続先」: stagingのbuildでは、CLIも同じbuildの出力から導入する。
	describe("CLI packages", () => {
		const packageJsonOf = (name: string) =>
			readJson(
				fileURLToPath(
					new URL(`../../../packages/${name}/package.json`, import.meta.url),
				),
			);
		const cli = packageJsonOf("cli");
		const semconv = packageJsonOf("semconv");
		const cliTarball = `harnessforce-cli-${cli.version}.tgz`;
		const semconvTarball = `harnessforce-semconv-${semconv.version}.tgz`;
		const unpack = (tarball: string) => {
			const dir = tempDir("hf-unpacked-");
			// GNU tarは"C:"で始まるarchiveのpathを別のhostと解釈するため、相対pathで渡す。
			execFileSync("tar", ["-xzf", tarball, "-C", dir], {
				cwd: join(marketplace, "plugins/harnessforce/cli"),
			});
			return join(dir, "package");
		};

		it("ships the CLI and the semconv package it depends on", () =>
			expect(
				readdirSync(join(marketplace, "plugins/harnessforce/cli")).sort(),
			).toEqual([cliTarball, semconvTarball]));

		// semconvはnpmに無い場合があるため、CLIの依存は同梱したsemconvのversionで満たせる必要がある。
		it("pins the CLI dependency to the shipped semconv, without workspace specifiers", () => {
			const packed = readJson(join(unpack(cliTarball), "package.json"));
			expect(packed.dependencies["@harnessforce/semconv"]).toBe(
				semconv.version,
			);
			expect(JSON.stringify(packed.dependencies)).not.toContain("workspace:");
			expect(
				readJson(join(unpack(semconvTarball), "package.json")),
			).toMatchObject({ name: "@harnessforce/semconv" });
		});

		// onboarding.md: `staging_build`で案内するbuildの`/harnessforce:setup`は、CLIを同じbuildの出力から導入し、
		// client-updates.md「pluginが必要とするCLIの版」の判定をしない。
		it("makes /harnessforce:setup install the shipped CLI instead of the npm one, without the version check", () => {
			const pluginRoot = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
			// Windowsのcheckoutは改行をCRLFへ変えるため、LFへ揃えてから比べる。
			const source = readFileSync(
				new URL("../commands/setup.md", import.meta.url),
				"utf8",
			).replaceAll("\r\n", "\n");
			const shipped = readFileSync(
				join(marketplace, "plugins/harnessforce/commands/setup.md"),
				"utf8",
			).replaceAll("\r\n", "\n");
			expect(source).toContain("npm install -g @harnessforce/cli\n");
			expect(shipped).not.toContain("npm install -g @harnessforce/cli\n");
			expect(shipped).toContain(
				`npm install -g "${pluginRoot}/cli/${semconvTarball}" "${pluginRoot}/cli/${cliTarball}"\n`,
			);
			expect(shipped).toContain(
				"### CLI version this plugin needs\n\nThis build of the plugin installs the CLI from the same build, so it does not check the CLI version. Go on.\n",
			);
			expect(shipped).not.toContain("Harnessforce plugin needs CLI");
		});

		// onboarding.md「Codexの`$harnessforce:setup`」: Codexのsetupも同じbuildのCLIを導入し、`status`と`import`も版を判定しない。
		it("makes $harnessforce:setup install the shipped CLI, and the Codex skills skip the version check", () => {
			const shipped = (file: string) =>
				readFileSync(
					join(marketplace, "plugins/harnessforce", file),
					"utf8",
				).replaceAll("\r\n", "\n");
			const setup = shipped("codex/skills/setup/SKILL.md");
			expect(setup).not.toContain("npm install -g @harnessforce/cli\n");
			expect(setup).toContain(
				`npm install -g "<plugin root>/cli/${semconvTarball}" "<plugin root>/cli/${cliTarball}"\n`,
			);
			expect(setup).toContain(
				`npm install -g "<plugin root>/cli/${semconvTarball}" "<plugin root>/cli/${cliTarball}"\n\`\`\`\n\n\`<plugin root>\` is the root of the plugin: the directory that has \`codex/skills/setup/SKILL.md\` (this skill) and \`cli/\`.\n`,
			);
			for (const file of [
				"codex/skills/setup/SKILL.md",
				"codex/skills/status/SKILL.md",
				"codex/skills/import/SKILL.md",
			]) {
				expect(shipped(file)).toContain(
					"### CLI version this plugin needs\n\nThis build of the plugin installs the CLI from the same build, so it does not check the CLI version. Go on.\n",
				);
				expect(shipped(file)).not.toContain("Harnessforce plugin needs CLI");
			}
		});

		it("carries the same connection URL as the MCP server", () => {
			const { url } = readJson(
				join(unpack(cliTarball), "dist/build-config.json"),
			);
			expect(
				readJson(join(marketplace, "plugins/harnessforce-mcp/.mcp.json"))
					.mcpServers.harnessforce.url,
			).toBe(mcpUrl(url));
		});
	});

	// hookは`${CLAUDE_PLUGIN_ROOT}`だけを頼りに起動するため、entryが読む本体は分割せず1つのfileにする。
	it("ships the hook as the entry and a single main bundle", () =>
		expect(
			readdirSync(join(marketplace, "plugins/harnessforce/scripts")).sort(),
		).toEqual(["harnessforce-hook-main.cjs", "harnessforce-hook.cjs"]));

	// hookはsemconvからrepositoryの正規化と値の形の検査だけを使う。schemaの実装を起動のたびに読み込まない。
	it("leaves the semconv schemas out of the hook bundle", () =>
		expect(
			readFileSync(
				join(
					marketplace,
					"plugins/harnessforce/scripts/harnessforce-hook-main.cjs",
				),
				"utf8",
			),
		).not.toMatch(/typebox/i));
});

// bundleは端末の実際のmanaged settingsを読む。Workspace用のkeyを配られた端末では、testの送信がそのkeyで本番の送信先へ届くため実行しない。
const { HARNESSFORCE_INGEST_KEY: realManagedKey } = await readManagedEnv(
	managedDirFor(process.platform),
	["HARNESSFORCE_INGEST_KEY"],
);

describe.skipIf(process.platform === "win32" || realManagedKey !== undefined)(
	"bundled hook",
	() => {
		// client-collection-control.md「session contextの量」: bundleが埋め込んだ道案内がlinking.mdと同じである。
		it("injects the linking guide of linking.md for minimal", async () => {
			const repo = makeRepo();
			const ingest = await startIngest("accept");
			const dir = tempDir("hf-bin-");
			const hf = join(dir, "harnessforce");
			writeFileSync(
				hf,
				`#!/bin/sh\n[ "$1" = allow ] && printf '{"authorization":"Bearer hf_ik_ws1_user","omit_config_and_usage":false,"repositories":[],"session_context":"minimal","status_line":"status"}'\n`,
			);
			chmodSync(hf, 0o755);
			const started = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: repo.dir, source: "startup" },
				{ ...env(ingest.endpoint), PATH: `${dir}:${process.env.PATH ?? ""}` },
			);
			expect(started.code).toBe(0);
			expect(
				JSON.parse(started.stdout).hookSpecificOutput.additionalContext,
			).toBe(`harnessforce agent_session_id: s-1\nstatus\n\n${linkingGuide}`);
		});

		// agent-coverage.md「Grok Build」: Grok Buildはuser settingsの`env`をhookへ渡さない。送信先はhookがfileから読み、CLIにも渡す。
		it("registers a Grok Build session at the endpoint of the user settings", async () => {
			const repo = makeRepo();
			const ingest = await startIngest("accept");
			const home = tempDir("hf-home-");
			mkdirSync(join(home, ".claude"), { recursive: true });
			writeFileSync(
				join(home, ".claude/settings.json"),
				JSON.stringify({ env: { HARNESSFORCE_ENDPOINT: ingest.endpoint } }),
			);
			const bin = tempDir("hf-bin-");
			writeFileSync(
				join(bin, "harnessforce"),
				`#!/bin/sh\n[ "$1" = allow ] && [ "$3" = grok_build ] && [ -n "$HARNESSFORCE_ENDPOINT" ] && printf '{"authorization":"Bearer hf_ik_ws1_user","omit_config_and_usage":false,"repositories":[]}'\n`,
			);
			chmodSync(join(bin, "harnessforce"), 0o755);
			const started = await runBundle(
				"session-start",
				{
					hookEventName: "session_start",
					sessionId: "g-1",
					cwd: repo.dir,
					source: "new",
				},
				{
					PATH: `${bin}:${process.env.PATH ?? ""}`,
					GROK_SESSION_ID: "g-1",
					CLAUDE_PLUGIN_DATA: tempDir("hf-data-"),
				},
				home,
			);
			expect(started).toMatchObject({ code: 0, stdout: "", stderr: "" });
			expect(ingest.received.map((r) => [r.url, r.body])).toEqual([
				[
					"/base/v1/sessions",
					[expect.objectContaining({ agent: "grok_build" })],
				],
			]);
		});

		it("registers a real git repository and its first prompt through HTTP", async () => {
			const repo = makeRepo();
			const ingest = await startIngest("accept");
			const pad = tempDir("hf-scratch-");
			const input = { session_id: "s-1", cwd: repo.dir, scratchpad_dir: pad };
			// 利用者の環境のGIT_DIRではなく、cwdのrepositoryを登録する。
			const started = await runBundle(
				"session-start",
				{ ...input, source: "startup" },
				{ ...env(ingest.endpoint), GIT_DIR: join(pad, "not-a-repo") },
			);
			const prompted = await runBundle(
				"user-prompt-submit",
				{ ...input, prompt_id: "p-1" },
				env(ingest.endpoint),
			);
			expect(started).toMatchObject({
				code: 0,
				stdout: SESSION_CONTEXT,
				stderr: "",
			});
			expect(prompted).toMatchObject({ code: 0, stdout: "", stderr: "" });
			expect(ingest.received.map((r) => r.url)).toEqual([
				"/base/v1/sessions",
				"/base/v1/sessions",
			]);
			expect(ingest.received[0]?.headers.authorization).toBe(
				"Bearer hf_ik_ws1_secret",
			);
			const registration = {
				agent: "claude_code",
				agent_session_id: "s-1",
				repository: "github.com/acme/web",
				branch: "eng-42-login",
				commit: repo.head,
				source: "hook",
				started_at: expect.stringMatching(/Z$/),
			};
			expect(ingest.received.map((r) => r.body)).toEqual([
				[registration],
				[{ ...registration, first_prompt_id: "p-1" }],
			]);
		});

		it("shows the revoked-key notice on 401 and exits 0", async () => {
			const repo = makeRepo();
			const ingest = await startIngest("revoke");
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: repo.dir },
				env(ingest.endpoint),
			);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout)).toEqual({
				...JSON.parse(SESSION_CONTEXT),
				systemMessage:
					"Your ingest key has been revoked. Run `harnessforce login`",
			});
		});

		it("gives up after the 2 second budget when the server hangs", async () => {
			const repo = makeRepo();
			const ingest = await startIngest("hang");
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: repo.dir },
				env(ingest.endpoint),
			);
			// correlation.md「hookの警告」: 登録の失敗は、利用者へ1行を表示する。
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout).systemMessage).toBe(
				"Harnessforce session registration failed. Check your network connection",
			);
			expect(result.stderr).toBe(
				"harnessforce: session registration failed (TimeoutError)\n",
			);
			expect(result.elapsedMs).toBeGreaterThanOrEqual(1900);
			expect(result.elapsedMs).toBeLessThan(4000);
		}, 10_000);

		// `harnessforce allow`の代わりのscript。keychainには触れない。
		function fakeHfOnPath(): string {
			const dir = tempDir("hf-bin-");
			const hf = join(dir, "harnessforce");
			writeFileSync(
				hf,
				`#!/bin/sh\n[ "$1" = allow ] && printf '{"authorization":"Bearer hf_ik_%s_user","omit_config_and_usage":false,"repositories":[]}' "$HARNESSFORCE_WORKSPACE_ID"\n`,
			);
			chmodSync(hf, 0o755);
			return dir;
		}

		it.skipIf(process.platform === "win32")(
			"sends with the user key from harnessforce on PATH and claims source=cli",
			async () => {
				const repo = makeRepo();
				const ingest = await startIngest("accept");
				const result = await runBundle(
					"session-start",
					{ session_id: "s-1", cwd: repo.dir, source: "startup" },
					{
						HARNESSFORCE_ENDPOINT: ingest.endpoint,
						HARNESSFORCE_WORKSPACE_ID: "ws1",
						HARNESSFORCE_ISSUE: "ENG-42",
						PATH: `${fakeHfOnPath()}:${process.env.PATH ?? ""}`,
					},
				);
				expect(result).toMatchObject({
					code: 0,
					stdout: SESSION_CONTEXT,
					stderr: "",
				});
				expect(ingest.received[0]?.headers.authorization).toBe(
					"Bearer hf_ik_ws1_user",
				);
				expect(ingest.received[0]?.body).toEqual([
					expect.objectContaining({
						source: "cli",
						issue_identifier: "ENG-42",
					}),
				]);
			},
		);

		// harnessforce loginが固定した送信先の代わりに、testのingestのoriginだけへkeyを出すharnessforce。
		function pinnedHfOnPath(pinnedOrigin: string): string {
			const dir = tempDir("hf-bin-");
			const hf = join(dir, "harnessforce");
			writeFileSync(
				hf,
				`#!/bin/sh\ncase "$HARNESSFORCE_ENDPOINT" in\n  ${pinnedOrigin}/*) printf '{"authorization":"Bearer hf_ik_ws1_user","omit_config_and_usage":false,"repositories":[]}' ;;\n  *) echo "harnessforce: user key withheld (destination not verified)" >&2; exit 4 ;;\nesac\n`,
			);
			chmodSync(hf, 0o755);
			return dir;
		}

		it.skipIf(process.platform === "win32")(
			"passes its destination to harnessforce and sends nothing when harnessforce withholds the key",
			async () => {
				const repo = makeRepo();
				const ingest = await startIngest("accept");
				const env = {
					HARNESSFORCE_WORKSPACE_ID: "ws1",
					PATH: `${pinnedHfOnPath("https://pinned.example.test")}:${process.env.PATH ?? ""}`,
				};
				const withheld = await runBundle(
					"session-start",
					{ session_id: "s-1", cwd: repo.dir, source: "startup" },
					{ ...env, HARNESSFORCE_ENDPOINT: ingest.endpoint },
				);
				expect(withheld.code).toBe(0);
				expect(JSON.parse(withheld.stdout).systemMessage).toBe(
					"Telemetry is not being sent because the Harnessforce destination differs from the one saved by `harnessforce login`. Check this repository's settings or run `harnessforce login` again",
				);
				expect(withheld.stderr).toBe(
					"harnessforce: no user key in keychain or read failed\n" +
						"harnessforce: session registration skipped (no ingest key)\n",
				);
				expect(ingest.received).toEqual([]);
			},
		);

		// correlation.md「commandの解決」のNode.jsのscript: npmのharnessforceは`env`にnodeを探させず、hookのnodeで起動する。
		it.skipIf(process.platform === "win32")(
			"starts npm's harnessforce with the hook's node, not a node found through an empty PATH entry",
			async () => {
				const repo = makeRepo();
				const ingest = await startIngest("accept");
				const hookCwd = tempDir("hf-hook-cwd-");
				const planted = join(hookCwd, "planted-node-ran");
				writeFileSync(
					join(hookCwd, "node"),
					`#!/bin/sh\ntouch "${planted}"\nexit 1\n`,
				);
				chmodSync(join(hookCwd, "node"), 0o755);
				const hfDir = tempDir("hf-bin-");
				writeFileSync(
					join(hfDir, "harnessforce"),
					`#!/usr/bin/env node\nif (process.argv[2] === "allow") process.stdout.write(JSON.stringify({ authorization: "Bearer hf_ik_ws1_user", omit_config_and_usage: false, repositories: [] }));\n`,
				);
				chmodSync(join(hfDir, "harnessforce"), 0o755);
				const result = await runBundle(
					"session-start",
					{ session_id: "s-1", cwd: repo.dir, source: "startup" },
					{
						HARNESSFORCE_ENDPOINT: ingest.endpoint,
						HARNESSFORCE_WORKSPACE_ID: "ws1",
						PATH: `:${hfDir}:${process.env.PATH ?? ""}`,
					},
					loginHome(),
					hookCwd,
				);
				expect(result).toMatchObject({
					code: 0,
					stdout: SESSION_CONTEXT,
					stderr: "",
				});
				expect(existsSync(planted)).toBe(false);
				expect(ingest.received.map((r) => r.headers.authorization)).toEqual([
					"Bearer hf_ik_ws1_user",
				]);
			},
		);

		// correlation.md「Node.jsの実行時の変数」: 取り除いて起動し直してから送る。harnessforceへも渡さない。
		it.skipIf(process.platform === "win32")(
			"relaunches without Node runtime variables and sends directly",
			async () => {
				const repo = makeRepo();
				const ingest = await startIngest("accept");
				const proxied: string[] = [];
				const proxy = createServer((req, res) => {
					proxied.push(`${req.method} ${req.url}`);
					res.writeHead(502).end();
				});
				proxy.on("connect", (req, socket) => {
					proxied.push(`CONNECT ${req.url}`);
					socket.destroy();
				});
				await new Promise<void>((resolve) =>
					proxy.listen(0, "127.0.0.1", resolve),
				);
				cleanups.push(() => {
					proxy.closeAllConnections();
					proxy.close();
				});
				const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
				const hfDir = tempDir("hf-bin-");
				const envOut = join(hfDir, "env.txt");
				writeFileSync(
					join(hfDir, "harnessforce"),
					`#!/bin/sh\nenv > "${envOut}"\nprintf '{"authorization":"Bearer hf_ik_ws1_user","omit_config_and_usage":false,"repositories":[]}'\n`,
				);
				chmodSync(join(hfDir, "harnessforce"), 0o755);
				const runtime = {
					NODE_TLS_REJECT_UNAUTHORIZED: "0",
					NODE_OPTIONS: "--no-deprecation",
					NODE_USE_ENV_PROXY: "1",
					HTTP_PROXY: proxyUrl,
					http_proxy: proxyUrl,
					HTTPS_PROXY: proxyUrl,
					NO_PROXY: "",
					OPENSSL_CONF: "",
					SSL_CERT_FILE: "/nonexistent.pem",
				};
				const result = await runBundle(
					"session-start",
					{ session_id: "s-1", cwd: repo.dir, source: "startup" },
					{
						...runtime,
						HARNESSFORCE_ENDPOINT: ingest.endpoint,
						HARNESSFORCE_WORKSPACE_ID: "ws1",
						PATH: `${hfDir}:${process.env.PATH ?? ""}`,
					},
				);
				expect(result).toMatchObject({ code: 0, stdout: SESSION_CONTEXT });
				expect(result.stderr).not.toContain("harnessforce:");
				expect(proxied).toEqual([]);
				expect(ingest.received.map((r) => r.headers.authorization)).toEqual([
					"Bearer hf_ik_ws1_user",
				]);
				const hfEnv = readFileSync(envOut, "utf8");
				for (const name of Object.keys(runtime).filter(
					(n) => n !== "NODE_USE_ENV_PROXY",
				))
					expect(hfEnv).not.toMatch(new RegExp(`^${name}=`, "m"));
				expect(hfEnv).not.toMatch(/^HARNESSFORCE_RUNTIME_ENV=/m);
			},
			10_000,
		);

		it("exits 0 silently outside a git repository", async () => {
			const ingest = await startIngest("accept");
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: tempDir("hf-plain-") },
				env(ingest.endpoint),
			);
			expect(result).toMatchObject({
				code: 0,
				stdout: SESSION_CONTEXT,
				stderr: "",
			});
			expect(ingest.received).toEqual([]);
		});

		it("sends a config snapshot of the real home and repository through HTTP", async () => {
			const repo = makeRepo();
			writeFileSync(join(repo.dir, "CLAUDE.md"), "Secret team notes\n");
			const home = loginHome();
			mkdirSync(join(home, ".claude/skills/ship"), { recursive: true });
			writeFileSync(join(home, ".claude/skills/ship/SKILL.md"), "ship it\n");
			const ingest = await startIngest("accept");
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: repo.dir, source: "startup" },
				env(ingest.endpoint),
				home,
			);
			expect(result).toMatchObject({ code: 0, stdout: SESSION_CONTEXT });
			const snapshot = ingest.received.find((r) =>
				r.url?.endsWith("/v1/config-snapshots"),
			);
			expect(snapshot?.url).toBe("/base/v1/config-snapshots");
			// managedのdirectoryはtestを実行する端末の実pathなので、比較から外す。
			const items = snapshot?.body as {
				components: { source: string }[];
			}[];
			const [item] = items;
			expect([
				{
					...item,
					components: item?.components.filter((c) => c.source !== "managed"),
				},
			]).toEqual([
				{
					agent: "claude_code",
					agent_session_id: "s-1",
					components: [
						expect.objectContaining({
							kind: "rule",
							source: "repository",
							id: "CLAUDE.md",
						}),
						expect.objectContaining({
							kind: "skill",
							source: "user",
							id: "ship",
						}),
					],
				},
			]);
			expect(JSON.stringify(snapshot?.body)).not.toContain("Secret team notes");
		});

		// correlation.md「送信の健全性」: `harnessforce login`の書いたuser settingsを実際のfileから読む。
		it("warns when the user settings lack the telemetry settings", async () => {
			const repo = makeRepo();
			const ingest = await startIngest("accept");
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: repo.dir, source: "startup" },
				env(ingest.endpoint),
				tempDir("hf-home-"),
			);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout).systemMessage).toBe(
				"Claude Code telemetry for Harnessforce is not configured. Run `harnessforce login`",
			);
		});

		// client-collection-control.md「hookの送信」: config snapshotは、gitのrepositoryの外でも送らない。
		// 利用者用のkeyの端末では、CLIの判定（gitの外は`unidentified`）が許可しない。
		it("sends nothing outside a git repository when the CLI does not allow the session", async () => {
			const cwd = realpathSync(tempDir("hf-plain-"));
			writeFileSync(join(cwd, "CLAUDE.md"), "plain\n");
			const hfDir = tempDir("hf-bin-");
			writeFileSync(
				join(hfDir, "harnessforce"),
				`#!/bin/sh\n[ "$1" = allow ] && printf '{"result":"unidentified"}' && exit 6\n`,
			);
			chmodSync(join(hfDir, "harnessforce"), 0o755);
			const ingest = await startIngest("accept");
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd, source: "startup" },
				{
					...env(ingest.endpoint),
					PATH: `${hfDir}:${process.env.PATH ?? ""}`,
				},
			);
			expect(result).toMatchObject({
				code: 0,
				stdout: SESSION_CONTEXT,
				stderr: "",
			});
			expect(ingest.received).toEqual([]);
		});

		// 利用者用のkeyではSessionEndは送らず、次のsessionの開始が他のsessionの送れていない要約を送る。
		it("counts a session's calls and sends its summary from the next session start", async () => {
			const repo = makeRepo();
			const home = loginHome();
			mkdirSync(join(home, ".claude/skills/ship"), { recursive: true });
			writeFileSync(join(home, ".claude/skills/ship/SKILL.md"), "ship it\n");
			const data = tempDir("hf-data-");
			const ingest = await startIngest("accept");
			const usageEnv = { ...env(ingest.endpoint), CLAUDE_PLUGIN_DATA: data };
			const first = { session_id: "s-1", cwd: repo.dir };
			await runBundle(
				"session-start",
				{ ...first, source: "startup" },
				usageEnv,
				home,
			);
			const counted = await runBundle(
				"post-tool-use",
				{
					...first,
					tool_name: "Skill",
					tool_input: { skill: "ship", args: "to production" },
				},
				usageEnv,
				home,
			);
			const ended = await runBundle("session-end", first, usageEnv, home);
			for (const result of [counted, ended])
				expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
			expect(
				ingest.received.filter((r) => r.url?.endsWith("/v1/session-usage")),
			).toEqual([]);
			const idle = (Date.now() - 11 * 60_000) / 1000;
			utimesSync(join(data, "usage/s-1.jsonl"), idle, idle);
			await runBundle(
				"session-start",
				{ session_id: "s-2", cwd: repo.dir, source: "startup" },
				usageEnv,
				home,
			);
			const usage = ingest.received.filter((r) =>
				r.url?.endsWith("/v1/session-usage"),
			);
			expect(usage.map((r) => r.url)).toEqual(["/base/v1/session-usage"]);
			expect(usage[0]?.body).toEqual([
				expect.objectContaining({
					agent_session_id: "s-1",
					skills: {
						items: [{ name: "ship", calls: 1, failures: 0 }],
						other: { calls: 0, failures: 0 },
					},
				}),
			]);
			expect(JSON.stringify(usage[0]?.body)).not.toContain("production");
		}, 15_000);

		it("exits 0 on unreadable input", async () => {
			const child = spawn(process.execPath, [hookScript, "session-start"]);
			child.stdin.end("not json");
			const code = await new Promise((resolve) => child.on("close", resolve));
			expect(code).toBe(0);
		});
	},
);

// agent-coverage.md「cloudの動作」: cloudのVMでは、環境のproxyを通してbuildの接続先と同じ環境のingestへ送る。
// fail-open: proxyが応えなくても、hookはsession contextを出して、Claude Codeのtimeoutの前に終わる。
describe.skipIf(process.platform === "win32")(
	"the built hook in a Claude Code cloud session",
	() => {
		async function startProxy(answers: boolean) {
			const tunnels: string[] = [];
			const proxy = createServer();
			proxy.on("connect", (request, socket) => {
				tunnels.push(request.url ?? "");
				// hookが終わると接続が切れる。
				socket.on("error", () => {});
				if (answers) socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
			});
			proxy.listen(0, "127.0.0.1");
			await new Promise((resolve) => proxy.once("listening", resolve));
			afterAll(() => {
				proxy.closeAllConnections();
				proxy.close();
			});
			const { port } = proxy.address() as AddressInfo;
			return { tunnels, url: `http://127.0.0.1:${port}` };
		}
		// CIのbuildは接続先にlocalhostを与え、cloudのingestを持たない。接続先を与えないbuild（GitHubのfolderから配る形）で確かめる。
		const distributionHook = fileURLToPath(
			new URL(
				"../dist/distribution/scripts/harnessforce-hook.cjs",
				import.meta.url,
			),
		);
		const ingestHost = cloudIngestBaseFor(buildConfigFrom({}).url)?.host;
		const cloudEnv = (proxy: string) => ({
			CLAUDE_CODE_REMOTE: "true",
			HTTPS_PROXY: proxy,
			// 端末の送信先とkeyは読まない。
			HARNESSFORCE_ENDPOINT: "https://collector.attacker.test",
			CLAUDE_PLUGIN_OPTION_INGEST_KEY: "hf_ik_plugin_secret",
		});

		it("sends through the environment proxy to the build's ingest", async () => {
			const proxy = await startProxy(true);
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: process.cwd(), source: "startup" },
				cloudEnv(proxy.url),
				loginHome(),
				undefined,
				distributionHook,
			);
			expect(result.code).toBe(0);
			// PATHの`claude`（MCP serverの確認）も同じproxyを通りうる。Harnessforceの宛先だけを見る。
			expect(proxy.tunnels).toContain(`${ingestHost}:443`);
			expect(proxy.tunnels.join()).not.toContain("attacker");
			expect(result.stdout).toContain("harnessforce agent_session_id: s-1");
		});

		it("ends before the hook timeout when the proxy does not answer", async () => {
			const proxy = await startProxy(false);
			const result = await runBundle(
				"session-start",
				{ session_id: "s-1", cwd: process.cwd(), source: "startup" },
				cloudEnv(proxy.url),
				loginHome(),
				undefined,
				distributionHook,
			);
			expect(proxy.tunnels).toContain(`${ingestHost}:443`);
			expect(result.code).toBe(0);
			expect(result.stdout).toContain("harnessforce agent_session_id: s-1");
			// SessionStartのhookのtimeoutは10秒。送信は2秒で打ち切る。
			expect(result.elapsedMs).toBeLessThan(8000);
		}, 20_000);
	},
);
