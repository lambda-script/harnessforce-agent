import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rawPlugin } from "@harnessforce/agent-core/raw-plugin";
import { buildConfigFrom } from "@harnessforce/cli/scripts/build-config.mjs";
import { build } from "tsdown";

const pluginDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(pluginDir, "../..");
const HOOK_ENTRY = "scripts/harnessforce-hook.cjs";
// Claude CodeとGrok Buildが`command`の中で展開するplaceholder。
// biome-ignore lint/suspicious/noTemplateCurlyInString: JSのtemplateではなくClaude Codeのplaceholderである。
const PLUGIN_ROOT = "${CLAUDE_PLUGIN_ROOT}";
// scriptが止まった場合の保険（秒）。本体はgit 1秒、送信2秒で打ち切る。async hookにはtimeoutが強制されない。
const HOOK_TIMEOUT_SECONDS = 10;
// client-updates.md「版の申告」: 接続先を与えたbuildか。許可されない値は、出力を消す前にここで失敗させる。
const buildConfig = buildConfigFrom(process.env);
const isDevBuild = !buildConfig.isDefault;
// correlation.md「数えるhook」: Skill、Agent（旧名Task）とMCPのtoolだけを数える。src/usage/count.tsが数えるtoolと揃える。
// Grok BuildのMCPのtool名は`<server>__<tool>`で`mcp__`が付かないため、`__`で当てる。
const COUNTED_TOOLS = "^(Skill|Agent|Task)$|__";
// correlation.md「sessionの作業位置」: 作業位置を観測するtool。数えるhookとは別のgroupにする。Bashは先頭で移ったpathだけを
// 読み、失敗したcommand（PostToolUseFailure）は観測しない。
const WORK_LOCATION_TOOLS = "^(Write|Edit|Bash)$";
// correlation.md「agentの待ち」: 許可の確認を知らせるNotificationの種類。
const PERMISSION_PROMPT = "^permission_prompt$";
// eventごとのgroupの配列。Claude Codeのもの。
const EVENTS = {
	SessionStart: [{ arg: "session-start" }],
	// 過去の仕事を自前で数えるBashのcommandを拒む。拒否はstdoutで返すため、agentを待たせる同期のhookとする。
	PreToolUse: [{ arg: "pre-tool-use", matcher: "^Bash$" }],
	UserPromptSubmit: [
		{ arg: "user-prompt-submit" },
		{ arg: "session-wait", async: true },
	],
	SessionEnd: [{ arg: "session-end" }],
	// 数えるhookと作業位置のhookはagentを待たせない。
	PostToolUse: [
		{ arg: "post-tool-use", matcher: COUNTED_TOOLS, async: true },
		{ arg: "work-location", matcher: WORK_LOCATION_TOOLS, async: true },
		// correlation.md「agentの待ち」: 許可の確認はどのtoolにも出るため、matcherを付けない。
		{ arg: "session-wait", async: true },
	],
	PostToolUseFailure: [
		{ arg: "post-tool-use-failure", matcher: COUNTED_TOOLS, async: true },
		{ arg: "session-wait", async: true },
	],
	UserPromptExpansion: [{ arg: "user-prompt-expansion", async: true }],
	// directoryはPermissionRequestのhookを受け付けないため、許可の確認はNotificationで観測する。
	Notification: [
		{ arg: "permission-request", matcher: PERMISSION_PROMPT, async: true },
		{ arg: "session-wait", matcher: PERMISSION_PROMPT, async: true },
	],
	PostCompact: [{ arg: "post-compact", async: true }],
	// catch-layers.md「Weekly limit」: 上限に当たった回数。他の失敗では起動しない。画面の無い実行は
	// このhookを待たずに終わるため、未計測にする（src/hook.ts）。
	StopFailure: [{ arg: "stop-failure", matcher: "rate_limit", async: true }],
	CwdChanged: [{ arg: "cwd-changed", async: true }],
	Stop: [
		{ arg: "stop", async: true },
		{ arg: "session-wait", async: true },
	],
};

// agent-coverage.md「Grok Build」: Terminal UIのevent。Grok BuildはClaude Codeの`Notification`の入力を持たないため、
// `PermissionRequest`のままにする。
const { Notification, ...SHARED_EVENTS } = EVENTS;
const TERMINAL_UI_EVENTS = {
	...SHARED_EVENTS,
	PermissionRequest: [
		{ arg: "permission-request", async: true },
		{ arg: "session-wait", async: true },
	],
};
const TERMINAL_UI_HOOKS = "grok/terminal-hooks.json";

// agent-coverage.md「Grok Build」: Agents Windowのeventと、起動するhookの引数。
const AGENTS_WINDOW_EVENTS = {
	sessionStart: ["session-start"],
	beforeSubmitPrompt: ["user-prompt-submit"],
	postToolUse: ["post-tool-use", "work-location"],
	postToolUseFailure: ["post-tool-use-failure"],
	subagentStop: ["subagent-stop"],
	stop: ["stop"],
};
// `Stop`は利用の要約と作業位置を送るため、他のhookより長くする。
const AGENTS_WINDOW_STOP_TIMEOUT_SECONDS = 30;

const agentsWindowHooksJson = () => ({
	version: 1,
	hooks: Object.fromEntries(
		Object.entries(AGENTS_WINDOW_EVENTS).map(([event, args]) => [
			event,
			args.map((arg) => ({
				command: `node "${PLUGIN_ROOT}/${HOOK_ENTRY}" ${arg} grok_build`,
				timeout:
					event === "stop"
						? AGENTS_WINDOW_STOP_TIMEOUT_SECONDS
						: HOOK_TIMEOUT_SECONDS,
			})),
		]),
	),
});

// agent-coverage.md「Antigravity」: pluginの根の`hooks.json`（native形式）。commandは、pluginの根をcwdにして動く。
// `Stop`は利用の要約と作業位置を送るため、他のhookより長くする。
const antigravityHook = (arg, timeout = HOOK_TIMEOUT_SECONDS) => ({
	type: "command",
	command: `node ./${HOOK_ENTRY} ${arg} antigravity`,
	timeout,
});
const antigravityHooksJson = () => ({
	harnessforce: {
		SessionStart: [antigravityHook("session-start")],
		PreInvocation: [antigravityHook("pre-invocation")],
		PostToolUse: [
			{
				matcher: "invoke_subagent|call_mcp_tool|mcp_.*",
				hooks: [antigravityHook("post-tool-use")],
			},
			{
				matcher: "run_command|write_file|edit_file",
				hooks: [antigravityHook("work-location")],
			},
		],
		Stop: [antigravityHook("stop", AGENTS_WINDOW_STOP_TIMEOUT_SECONDS)],
	},
});

const hooksJson = (events, commandOf) => ({
	description:
		"Register Claude Code sessions with Harnessforce and send their usage summaries, work locations and waits",
	hooks: Object.fromEntries(
		Object.entries(events).map(([event, groups]) => [
			event,
			groups.map(({ arg, matcher, async }) => ({
				...(matcher ? { matcher } : {}),
				hooks: [
					{
						type: "command",
						...commandOf(arg),
						...(async ? { async } : { timeout: HOOK_TIMEOUT_SECONDS }),
					},
				],
			})),
		]),
	),
});
// Claude Codeはshellを通さず起動するexec形式とする。pathは引用符で守らなくてよい。
const execForm = (arg) => ({
	command: "node",
	args: [`${PLUGIN_ROOT}/${HOOK_ENTRY}`, arg],
});
// Grok Buildはexec形式の`args`を読まないため、shell形式にする。pathの空白は引用符で保つ。
const shellForm = (arg) => ({
	command: `node "${PLUGIN_ROOT}/${HOOK_ENTRY}" ${arg}`,
});

/**
 * environments.md「接続先」: stagingの検証者は、CLIも同じbuildの出力から導入する。
 * CLIが依存するsemconvはnpmに無い場合があるため、同じversionのtarballを一緒に置く。
 * `pnpm pack`はworkspaceの依存をそのversionへ書き換える。
 */
function packCli(destination) {
	const pnpm = process.env.npm_execpath;
	if (!pnpm) throw new Error("Run the plugin build through pnpm (pnpm build)");
	const [command, prefix] = /\.[cm]?js$/.test(pnpm)
		? [process.execPath, [pnpm]]
		: [pnpm, []];
	return ["packages/semconv", "packages/cli"].map((dir) => {
		const packed = execFileSync(
			command,
			[...prefix, "pack", "--json", "--pack-destination", destination],
			{ cwd: join(repoRoot, dir), encoding: "utf8" },
		);
		return basename(JSON.parse(packed).filename);
	});
}

// public（repositoryのcopy）はnpmのCLIを導入する。buildの出力のsetupは、同梱したtarballを導入する。
const NPM_INSTALL = "npm install -g @harnessforce/cli";
// A checkout with CRLF line endings (Windows) keeps them, so the block matches either line ending.
const NPM_INSTALL_BLOCK =
	/```sh(\r?\n)npm install -g @harnessforce\/cli\r?\n```/;

const CLI_VERSION_CHECK = "### CLI version this plugin needs";
const SHIPPED_CLI_VERSION_CHECK = `${CLI_VERSION_CHECK}

This build of the plugin installs the CLI from the same build, so it does not check the CLI version. Go on.
`;
// Codexのskillには`${CLAUDE_PLUGIN_ROOT}`が無いため、installのcommandの後に、pluginのrootの見つけ方を書く。
const CODEX_PLUGIN_ROOT = "<plugin root>";
const CODEX_PLUGIN_ROOT_NOTE = `\n\n\`${CODEX_PLUGIN_ROOT}\` is the root of the plugin: the directory that has \`codex/skills/setup/SKILL.md\` (this skill) and \`cli/\`.`;

/**
 * client-updates.md「pluginが必要とするCLIの版」: 同じbuildのCLIと組で使うbuildは、CLIの版を判定しない。
 * 判定の節の本文だけを置き換え、手順からの参照は残す。
 */
function withoutCliVersionCheck(source, name) {
	const start = source.indexOf(CLI_VERSION_CHECK);
	const end = source.indexOf("\n## ", start);
	if (start < 0 || end < 0)
		throw new Error(
			`${name} must have "${CLI_VERSION_CHECK}" followed by a step`,
		);
	return `${source.slice(0, start)}${SHIPPED_CLI_VERSION_CHECK}${source.slice(end)}`;
}

/**
 * onboarding.md「Codexの`$harnessforce:setup`」: `commands/setup.md`と`codex/skills/setup/SKILL.md`は、npmのCLIの代わりに
 * 同じbuildのtarballを導入する。`codex/skills/`の`status`と`import`も版を判定しない。
 */
function writeShippedCliSteps(plugin, tarballs) {
	const install = (root) =>
		`npm install -g ${tarballs.map((tarball) => `"${root}/cli/${tarball}"`).join(" ")}`;
	const files = [
		{ name: "commands/setup.md", install: install(PLUGIN_ROOT) },
		{
			name: "codex/skills/setup/SKILL.md",
			install: install(CODEX_PLUGIN_ROOT),
			note: CODEX_PLUGIN_ROOT_NOTE,
		},
		{ name: "codex/skills/status/SKILL.md" },
		{ name: "codex/skills/import/SKILL.md" },
	];
	for (const { name, install: shipped, note = "" } of files) {
		const source = readFileSync(join(pluginDir, name), "utf8");
		if (shipped !== undefined && !NPM_INSTALL_BLOCK.test(source))
			throw new Error(
				`${name} must contain "${NPM_INSTALL}" in a sh code block`,
			);
		const checked = withoutCliVersionCheck(source, name);
		writeFileSync(
			join(plugin, name),
			shipped === undefined
				? checked
				: checked.replace(
						NPM_INSTALL_BLOCK,
						(_, eol) =>
							`\`\`\`sh${eol}${shipped}${eol}\`\`\`${note.replaceAll("\n", eol)}`,
					),
		);
	}
}

function copy(from, to) {
	mkdirSync(dirname(to), { recursive: true });
	copyFileSync(from, to);
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/**
 * correlation.md「Codexのplugin」: CodexはClaude Codeが読まない`.codex-plugin/plugin.json`を先に読む。
 * 指定が無いとCodexはClaude Code向けの`hooks/hooks.json`、`.mcp.json`、commandを既定で読んで壊れるため、
 * sourceのmanifestは空のhookとMCP serverのfileを指し、commandを空にする。buildはそれらを写し、manifestにだけ版を足す。
 */
function writeCodexManifest(plugin, version) {
	cpSync(join(pluginDir, "codex"), join(plugin, "codex"), { recursive: true });
	mkdirSync(join(plugin, ".codex-plugin"), { recursive: true });
	writeFileSync(
		join(plugin, ".codex-plugin/plugin.json"),
		`${JSON.stringify({ ...readJson(join(pluginDir, ".codex-plugin/plugin.json")), version }, null, 2)}\n`,
	);
}

/**
 * AntigravityとGrok BuildのAgents Windowは、`.antigravity-plugin/plugin.json`と`.cursor-plugin/plugin.json`を読む。
 * buildはmanifestに版を足し、manifestが指すlogoのあるassetsを写す。
 */
function writeLogoManifest(plugin, manifest, version) {
	cpSync(join(pluginDir, "assets"), join(plugin, "assets"), {
		recursive: true,
	});
	mkdirSync(dirname(join(plugin, manifest)), { recursive: true });
	writeFileSync(
		join(plugin, manifest),
		`${JSON.stringify({ ...readJson(join(pluginDir, manifest)), version }, null, 2)}\n`,
	);
}

/**
 * agent-coverage.md「Grok Build」: Terminal UIは`.grok-plugin/plugin.json`を`.claude-plugin/plugin.json`より先に読み、
 * `hooks`の指定で`hooks/hooks.json`を置き換える。skillとcommandは指定が無ければ同じ場所から読む。
 */
function writeGrokManifest(plugin, version) {
	const { name, description } = readJson(
		join(pluginDir, ".claude-plugin/plugin.json"),
	);
	mkdirSync(join(plugin, ".grok-plugin"), { recursive: true });
	writeFileSync(
		join(plugin, ".grok-plugin/plugin.json"),
		`${JSON.stringify({ name, version, description, hooks: `./${TERMINAL_UI_HOOKS}` }, null, 2)}\n`,
	);
	mkdirSync(join(plugin, "grok"), { recursive: true });
	writeFileSync(
		join(plugin, TERMINAL_UI_HOOKS),
		`${JSON.stringify(hooksJson(TERMINAL_UI_EVENTS, shellForm), null, 2)}\n`,
	);
}

/**
 * pluginの本体（plugin.json、skill、command、hook）を`plugin`に書く。MCP serverは`harnessforce-mcp`のpluginが持つ。
 * npmへpublishするpackageのroot（dist/npm）と、localのmarketplaceの中のplugin（dist/marketplace）は、この内容を共有する。
 * repositoryのhooks/hooks.jsonは空のままにし、scriptを持つこの出力にだけhookを配線する。
 * devは、接続先を与えたbuildか（`__HF_DEV_BUILD__`）、urlはその接続先（`__HF_BUILD_URL__`）。
 */
async function writePlugin(
	plugin,
	version,
	dev = isDevBuild,
	url = buildConfig.url,
) {
	rmSync(plugin, { recursive: true, force: true });
	// changesetsが上げるのはpackage.jsonのversionだけであるため、配るpluginのversionをそれに合わせる。
	mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
	writeFileSync(
		join(plugin, ".claude-plugin/plugin.json"),
		`${JSON.stringify({ ...readJson(join(pluginDir, ".claude-plugin/plugin.json")), version }, null, 2)}\n`,
	);
	copy(
		join(pluginDir, ".claude-plugin/icon.png"),
		join(plugin, ".claude-plugin/icon.png"),
	);
	writeCodexManifest(plugin, version);
	writeLogoManifest(plugin, ".antigravity-plugin/plugin.json", version);
	writeLogoManifest(plugin, ".cursor-plugin/plugin.json", version);
	mkdirSync(join(plugin, "grok"), { recursive: true });
	writeFileSync(
		join(plugin, "grok/hooks.json"),
		`${JSON.stringify(agentsWindowHooksJson(), null, 2)}\n`,
	);
	writeFileSync(
		join(plugin, "hooks.json"),
		`${JSON.stringify(antigravityHooksJson(), null, 2)}\n`,
	);
	writeGrokManifest(plugin, version);
	copy(join(repoRoot, "LICENSE"), join(plugin, "LICENSE"));
	cpSync(join(pluginDir, "skills"), join(plugin, "skills"), {
		recursive: true,
	});
	cpSync(join(pluginDir, "commands"), join(plugin, "commands"), {
		recursive: true,
	});
	mkdirSync(join(plugin, "hooks"), { recursive: true });
	writeFileSync(
		join(plugin, "hooks/hooks.json"),
		`${JSON.stringify(hooksJson(EVENTS, execForm), null, 2)}\n`,
	);
	copy(join(pluginDir, "src/entry.cjs"), join(plugin, HOOK_ENTRY));
	await build({
		config: false,
		cwd: pluginDir,
		entry: { "harnessforce-hook-main": join(pluginDir, "src/main.ts") },
		outDir: join(plugin, "scripts"),
		// outDirには先に写したentryがある。
		clean: false,
		platform: "node",
		format: "cjs",
		fixedExtension: true,
		target: "node18",
		plugins: [rawPlugin()],
		// client-updates.md「版の申告」: hookの`User-Agent`に載せる版と、接続先を与えたbuildか。
		// agent-coverage.md「cloudの動作」: cloudのsessionは、接続先と同じ環境のingestへだけ送る。
		define: {
			__HF_PLUGIN_VERSION__: JSON.stringify(version),
			__HF_DEV_BUILD__: JSON.stringify(dev),
			__HF_BUILD_URL__: JSON.stringify(url),
		},
		dts: false,
		logLevel: "warn",
	});
	// improvement-loop.md「構成」: `/harnessforce:insights`のscript。依存なしに動くよう、agent-coreのcommandの解決をまとめる。
	await build({
		config: false,
		cwd: pluginDir,
		entry: { summarize: join(pluginDir, "src/insights-summary.mjs") },
		outDir: join(plugin, "skills/propose-improvements/scripts"),
		clean: false,
		platform: "node",
		format: "esm",
		fixedExtension: true,
		target: "node18",
		dts: false,
		define: {
			__HF_DEV_BUILD__: JSON.stringify(dev),
		},
		logLevel: "warn",
	});
}

/**
 * environments.md「接続先」: npmへpublishする`@harnessforce/claude-code-plugin`。
 * dist/npmがpackageのrootであり（package.jsonの`publishConfig.directory`）、CLIのtarballは同梱しない。
 */
async function buildNpmPackage() {
	const outDir = join(pluginDir, "dist/npm");
	const manifest = readJson(join(pluginDir, "package.json"));
	await writePlugin(outDir, manifest.version);
	copy(join(pluginDir, "README.md"), join(outDir, "README.md"));
	// directoryはsource側がpublishするdirectoryを指す設定であり、publishされるpackageには含めない。
	const publishConfig = Object.fromEntries(
		Object.entries(manifest.publishConfig).filter(
			([key]) => key !== "directory",
		),
	);
	writeFileSync(
		join(outDir, "package.json"),
		`${JSON.stringify(
			{
				name: manifest.name,
				version: manifest.version,
				description: manifest.description,
				keywords: manifest.keywords,
				license: manifest.license,
				homepage: manifest.homepage,
				bugs: manifest.bugs,
				repository: manifest.repository,
				publishConfig,
				engines: manifest.engines,
			},
			null,
			"\t",
		)}\n`,
	);
}

// 同じbuildで作るMCP serverのplugin（client-collection-control.md「MCP serverの切り替え」）。
const mcpPluginDir = join(repoRoot, "plugins/harnessforce-mcp");

/**
 * dist/marketplaceに、localのmarketplaceとして登録できるdirectoryを作る
 * （environments.md「接続先」: 開発者はbuildの出力を`/plugin marketplace add`する）。
 * npmのpackageと同じpluginに、同じbuildのCLIとsemconvのtarballを足し、setupがそれを導入する形にする。
 */
async function buildMarketplace() {
	const outDir = join(pluginDir, "dist/marketplace");
	const plugin = join(outDir, "plugins/harnessforce");
	rmSync(outDir, { recursive: true, force: true });
	// environments.md「接続先」: 名前とentryはrepositoryと同じにし、pluginはnpmでなく同じdirectoryの中のbuildの出力から配る。
	for (const definition of [
		".claude-plugin/marketplace.json",
		".agents/plugins/marketplace.json",
	]) {
		const marketplace = readJson(join(repoRoot, definition));
		const to = join(outDir, definition);
		mkdirSync(dirname(to), { recursive: true });
		writeFileSync(
			to,
			`${JSON.stringify(
				{
					...marketplace,
					plugins: marketplace.plugins.map((entry) => ({
						...entry,
						source: `./plugins/${entry.name}`,
					})),
				},
				null,
				"\t",
			)}\n`,
		);
	}
	cpSync(join(pluginDir, "dist/npm"), plugin, {
		recursive: true,
		filter: (from) => !["package.json", "README.md"].includes(basename(from)),
	});
	writeShippedCliSteps(plugin, packCli(join(plugin, "cli")));
	cpSync(
		join(mcpPluginDir, "dist/npm"),
		join(outDir, "plugins/harnessforce-mcp"),
		{
			recursive: true,
			filter: (from) => !["package.json", "README.md"].includes(basename(from)),
		},
	);
}

/**
 * GitHubのfolderから配る形（repositoryの`distribution/harnessforce`）。接続先を与えたbuildでも、接続先を与えないbuildの内容を書き、
 * testがcommitした`distribution/`と比べる（`node scripts/write-distribution.mjs`が写す）。
 */
async function buildDistribution() {
	const outDir = join(pluginDir, "dist/distribution");
	await writePlugin(
		outDir,
		readJson(join(pluginDir, "package.json")).version,
		false,
		buildConfigFrom({}).url,
	);
	copy(join(pluginDir, "README.md"), join(outDir, "README.md"));
}

await buildNpmPackage();
await buildMarketplace();
await buildDistribution();
