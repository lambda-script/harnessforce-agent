import { stat } from "node:fs/promises";
import { MCP_PLUGIN_ID } from "@harnessforce/agent-core/mcp-plugin";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl, withoutExtras } from "@harnessforce/agent-core/url";
import {
	type Agent,
	LEGACY_DEFAULTS_KEY,
	parseDeviceChoices,
} from "../allow/choices.js";
import { readDeviceDestinations, readSettingsEnv } from "../destinations.js";
import { withAdditions } from "../login/choices.js";
import { tilde } from "../login/plan.js";
import { type AgentRun, installClaudePlugin } from "../shared/agent-plugins.js";
import {
	addClaudeUserServer,
	isPluginServer,
	mcpServerUrl,
	removeClaudeUserServer,
} from "../shared/claude-mcp-server.js";
import { codexConfigPath, withCodexMcpServer } from "../shared/codex-config.js";
import { MCP_CONNECTS_LINE, mcpNextSteps } from "../shared/mcp-guide.js";
import {
	DEVICE_SETTINGS_BUSY,
	MCP_PLUGIN_INSTALLING,
} from "../shared/messages.js";
import {
	hasWritableMarketplaces,
	marketplaceSourceArg,
	mcpPluginEntry,
	readUserSettings,
	userSettingsPath,
	withMcpPlugin,
	writeUserSettings,
} from "../shared/settings.js";
import {
	ChangedMeanwhile,
	readContent,
	type StagedFile,
	writeAllOrNothing,
} from "../shared/staged-write.js";
import { printable } from "../shared/terminal.js";
import {
	deviceSettingsPath,
	readDeviceSettings,
	withDeviceSettingsLock,
	withFormatVersion,
} from "./device-settings.js";
import { configDirOf, SCOPES_KEY } from "./scopes.js";

// client-collection-control.md「MCP serverの切り替え」: `harnessforce config set mcp on|off`は、`mcp`を書き、その場でagentの設定へ
// 当てる。loginを通さないため、keychainとHarnessforceのどちらにも触れず、送信の鍵は変わらない。

export type McpConfigDeps = {
	env: Env;
	homeDir: string;
	agentRun: AgentRun;
	// buildの既定の接続先。Claude CodeのpluginのMCP serverは、これをそのまま書いたURLを指す。loginした接続先が違えば、
	// pluginの代わりにuser scopeのserverを足す。
	defaultUrl: string;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

const FILE_MODE = 0o600;
const PLUGIN = "harnessforce-mcp plugin";

const LINES = {
	deviceUnreadable:
		"Cannot read the device settings (`~/.harnessforce/config.json`), so the setting was not changed",
	claudeUnreadable:
		"Cannot read the Claude Code user settings, so the setting was not changed. Fix the file, then run this command again",
	codexUnreadable: (path: string) =>
		`Cannot update the Codex configuration (${path}), so the setting was not changed. Fix the file, then run this command again`,
	writeFailed: (path: string) =>
		`Could not write the settings (${path}), so nothing was changed. Check that the file can be written, then run this command again`,
	changedMeanwhile: (path: string) =>
		`${path} changed while this command was running, so nothing was changed. Run it again`,
	notLoggedIn:
		"Saved, but not applied: this machine is not logged in to Harnessforce. Run `harnessforce login --mcp on`",
	noAgent:
		"Saved, but not applied: no agent is set up on this machine yet. Install Claude Code or Codex, then run `harnessforce login --mcp on`",
	claudeNotSetUp:
		"Claude Code: not applied, because `harnessforce login` has not set it up yet. Run `harnessforce login --mcp on`",
	keysUnchanged: "The login and the ingest key of this machine did not change",
} as const;

const onOff = (isOn: boolean) => (isOn ? "on" : "off");

// 導入できなかったときは、何も書いていない。前からonの端末では、設定とpluginの食い違いが残るため、それを示す。
const installFailedLines = (wasOn: boolean) => [
	`Could not install the ${PLUGIN} in Claude Code, so nothing was changed: mcp is still ${onOff(wasOn)}`,
	...(wasOn
		? [
				`Claude Code has no MCP tools of Harnessforce until the plugin is installed. Codex is not affected`,
			]
		: []),
	"Claude Code downloads the plugin from GitHub and npm. Check the network and proxy of this machine, then run `harnessforce config set mcp on` again",
];

const USER_SERVER_REMOVED =
	"Claude Code: removed the MCP server harnessforce that this command added to the user scope for another endpoint";

// 足せなかったときは、何も書いていない。
const userServerFailedLines = (
	server: string,
	wasOn: boolean,
	added: "no-agent" | "failed",
) => [
	`Could not add the MCP server harnessforce for ${server} to Claude Code, so nothing was changed: mcp is still ${onOff(wasOn)}`,
	added === "no-agent"
		? "`claude` was not found. Install Claude Code, then run `harnessforce config set mcp on` again"
		: "`claude mcp add` failed. Check that `claude mcp list` works, then run `harnessforce config set mcp on` again",
];

type ClaudePlan = {
	path: string;
	// 書く前の`enabledPlugins`のentry。導入の後で書けなかったときに戻す。
	entry: unknown;
	// 導入の前の設定。導入のcommandがmarketplaceのentryから落とす値を書き戻す。
	before: Readonly<Record<string, unknown>>;
	isInstalling: boolean;
	// pluginの代わりに足すuser scopeのserverのURL。loginした接続先をpluginが指すならundefined。
	userServer: string | undefined;
};

const urlOf = (value: string | undefined): string | undefined => {
	const url = value === undefined ? undefined : parseAllowedUrl(value);
	return url && withoutExtras(url);
};

const modeOf = (path: string) =>
	stat(path).then(
		(found) => found.mode & 0o777,
		() => FILE_MODE,
	);

// 今の内容から書くfileを求める。変わらないfileは含めず、利用者の整形を残す。
async function stage(
	path: string,
	mode: number,
	edit: (text: string | null) => string | null,
): Promise<StagedFile[]> {
	const before = await readContent(path);
	const content = edit(before);
	return content === null || content === before
		? []
		: [{ path, content, mode, readContent: before }];
}

const parsed = (text: string | null) =>
	JSON.parse(text ?? "{}") as Record<string, unknown>;

const isSame = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

// `login --config-dir`が登録した、このcommandが書かないconfig directory。
function otherConfigDirs(
	device: Readonly<Record<string, unknown>>,
	deps: McpConfigDeps,
): string[] {
	const scopes = device[SCOPES_KEY];
	if (!isObject(scopes)) return [];
	const current = (["claude_code", "codex"] as const).map((agent) =>
		configDirOf(agent, deps.env, deps.homeDir),
	);
	return Object.keys(scopes).filter((dir) => !current.includes(dir));
}

export async function setMcp(
	isOn: boolean,
	deps: McpConfigDeps,
): Promise<number> {
	const fail = (...lines: string[]) => {
		deps.stderr(`${lines.join("\n")}\n`);
		return 1;
	};
	const label = (path: string) => tilde(path, deps.homeDir);
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable") return fail(LINES.deviceUnreadable);
	const wasOn = device.value.mcp === true;
	const chosen = parseDeviceChoices(device).agents;

	const claudePath = userSettingsPath(deps.env, deps.homeDir);
	const codexPath = codexConfigPath(deps.env, deps.homeDir);
	const claudeUrl = urlOf((await readSettingsEnv(claudePath)).HARNESSFORCE_URL);
	const codexUrl =
		urlOf((await readDeviceDestinations(deps.homeDir)).HARNESSFORCE_URL) ??
		claudeUrl;
	const isLoggedIn = codexUrl !== undefined;

	// offは、対象から外したagentに残るentryも消す。onは、loginが設定したagentだけに当てる。
	const appliesTo = (agent: Agent) =>
		!isOn || (isLoggedIn && chosen.has(agent));
	let claude: ClaudePlan | undefined;
	if (appliesTo("claude_code")) {
		const read = await readUserSettings(claudePath);
		if (read.kind === "invalid" || !hasWritableMarketplaces(read.settings))
			return fail(LINES.claudeUnreadable);
		const { settings } = read;
		if (!isOn || claudeUrl !== undefined)
			claude = {
				path: claudePath,
				entry: mcpPluginEntry(settings),
				before: settings,
				isInstalling: false,
				userServer:
					isOn &&
					claudeUrl !== undefined &&
					!isPluginServer(claudeUrl, deps.defaultUrl)
						? mcpServerUrl(claudeUrl)
						: undefined,
			};
	}
	const editCodex = (text: string | null) =>
		text === null && !isOn
			? null
			: withCodexMcpServer(text ?? "", isOn ? codexUrl : undefined);
	const writesCodex = appliesTo("codex");
	// 導入は戻しにくいため、書けないfileは導入の前に見つける。
	if (writesCodex)
		try {
			await stage(codexPath, FILE_MODE, editCodex);
		} catch {
			return fail(LINES.codexUnreadable(label(codexPath)));
		}

	// 設定を書く前に導入する。導入できなければ何も書かずに終え、`mcp`の値と実際の状態を食い違わせない。
	if (claude?.userServer !== undefined) {
		const added = await addClaudeUserServer(deps.agentRun, claude.userServer);
		if (added !== "added")
			return fail(...userServerFailedLines(claude.userServer, wasOn, added));
	} else if (isOn && claude) {
		const installed = await installClaudePlugin(deps.agentRun, MCP_PLUGIN_ID, {
			marketplaceSource: marketplaceSourceArg(claude.before),
			onInstall: () => deps.stderr(`${MCP_PLUGIN_INSTALLING}\n`),
		});
		if (installed === "failed") {
			await restoreEntry(claude);
			return fail(...installFailedLines(wasOn));
		}
		// `claude`が無い、またはmarketplaceをcommandで足せない端末では、Claude Codeが起動したときに自分で入れる。
		claude.isInstalling = installed === "no-agent" || installed === "deferred";
	}

	let isCodexChanged = false;
	let writing = claudePath;
	const write = async (): Promise<"ok"> => {
		const files: StagedFile[] = [];
		if (claude) {
			const { before: beforeInstall } = claude;
			files.push(
				...(await stage(claudePath, await modeOf(claudePath), (text) => {
					const before = parsed(text);
					// user scopeのserverを足した端末では、pluginのserverを並べないよう、pluginのentryを消す。
					const after = withMcpPlugin(
						before,
						isOn && claude?.userServer === undefined,
						beforeInstall,
					);
					return isSame(before, after)
						? text
						: `${JSON.stringify(after, null, 2)}\n`;
				})),
			);
		}
		writing = codexPath;
		if (writesCodex) {
			const staged = await stage(codexPath, FILE_MODE, editCodex);
			isCodexChanged = staged.length > 0;
			files.push(...staged);
		}
		const devicePath = deviceSettingsPath(deps.homeDir);
		writing = devicePath;
		files.push(
			...(await stage(
				devicePath,
				FILE_MODE,
				(text) =>
					`${JSON.stringify(withFormatVersion(withAdditions(parsed(text), { mcp: isOn }, LEGACY_DEFAULTS_KEY)))}\n`,
			)),
		);
		await writeAllOrNothing(files);
		return "ok";
	};
	let written: "ok" | "busy" | ChangedMeanwhile | "failed";
	try {
		written = await withDeviceSettingsLock(deps.homeDir, write);
	} catch (error) {
		written = error instanceof ChangedMeanwhile ? error : "failed";
	}
	if (written !== "ok") {
		if (claude?.userServer !== undefined)
			await removeClaudeUserServer(deps.agentRun);
		else if (isOn && claude) await restoreEntry(claude);
		if (written === "busy") return fail(DEVICE_SETTINGS_BUSY);
		return fail(
			written === "failed"
				? LINES.writeFailed(label(writing))
				: LINES.changedMeanwhile(label(written.path)),
		);
	}

	const skipped = otherConfigDirs(device.value, deps).map(
		(dir) =>
			`Not applied to ${printable(dir)}, which has its own settings. Run the command again with CLAUDE_CONFIG_DIR or CODEX_HOME set to it`,
	);
	// 前に別の接続先で足したserverを、pluginに戻すときとoffにするときに消す。
	const isUserServerRemoved =
		claude !== undefined &&
		claude.userServer === undefined &&
		(await removeClaudeUserServer(deps.agentRun));
	const pluginServer = mcpServerUrl(deps.defaultUrl);
	const lines = isOn
		? onLines()
		: [
				claude?.entry === undefined
					? `Claude Code: the ${PLUGIN} was already off`
					: `Claude Code: turned off the ${PLUGIN}. Run /reload-plugins in an open session, or restart Claude Code`,
				...(isUserServerRemoved ? [USER_SERVER_REMOVED] : []),
				isCodexChanged
					? `Codex: removed the harnessforce MCP server from ${label(codexPath)}. Restart Codex`
					: "Codex: the harnessforce MCP server was already off",
				LINES.keysUnchanged,
				...skipped,
			];
	deps.stdout(`${[`mcp is ${onOff(isOn)}`, ...lines].join("\n")}\n`);
	return 0;

	function claudeLines(plan: ClaudePlan): string[] {
		if (plan.userServer !== undefined)
			return [
				`Claude Code: added the MCP server harnessforce for ${plan.userServer} to the user scope, because the ${PLUGIN} connects only to ${pluginServer}`,
				...(plan.entry === undefined
					? []
					: [`Claude Code: turned off the ${PLUGIN}`]),
			];
		return [
			plan.isInstalling
				? `Claude Code: turned on the ${PLUGIN} for ${pluginServer}. It is not installed yet: Claude Code installs it when it starts`
				: `Claude Code: installed and turned on the ${PLUGIN} for ${pluginServer}`,
			...(isUserServerRemoved ? [USER_SERVER_REMOVED] : []),
		];
	}

	function onLines(): string[] {
		if (!isLoggedIn) return [LINES.notLoggedIn];
		if (chosen.size === 0) return [LINES.noAgent];
		const isClaudeSkipped = chosen.has("claude_code") && !claude;
		const agents = [
			...(claude ? (["claude_code"] as const) : []),
			...(writesCodex ? (["codex"] as const) : []),
		];
		return [
			...(claude ? claudeLines(claude) : []),
			...(isClaudeSkipped ? [LINES.claudeNotSetUp] : []),
			...(writesCodex
				? [
						`Codex: ${isCodexChanged ? "wrote" : "already has"} the harnessforce MCP server ${codexUrl}/mcp in ${label(codexPath)}`,
					]
				: []),
			LINES.keysUnchanged,
			...skipped,
			MCP_CONNECTS_LINE,
			...mcpNextSteps(agents, {
				isInstalling: claude?.isInstalling ?? false,
				isClaudeUserServer: claude?.userServer !== undefined,
			}),
		];
	}
}

// `claude plugin install`は、取得に失敗しても、pluginを有効にした値をuser settingsに残すことがある（2.1.348）。導入か、続く
// 書き込みに失敗したら、その値だけを前へ戻す。
async function restoreEntry(claude: ClaudePlan): Promise<void> {
	const now = await readUserSettings(claude.path);
	if (now.kind === "invalid" || mcpPluginEntry(now.settings) === claude.entry)
		return;
	const { [MCP_PLUGIN_ID]: _entry, ...others } = (now.settings.enabledPlugins ??
		{}) as Record<string, unknown>;
	await writeUserSettings(claude.path, {
		...now.settings,
		enabledPlugins: {
			...others,
			...(claude.entry === undefined ? {} : { [MCP_PLUGIN_ID]: claude.entry }),
		},
	}).catch(() => undefined);
}
