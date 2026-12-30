import { MCP_PLUGIN_ID } from "@harnessforce/agent-core/mcp-plugin";
import type { SessionContextLevel } from "@harnessforce/agent-core/session-context";
import { parseAllowedUrl, withoutExtras } from "@harnessforce/agent-core/url";
import { readSendUsageLimits } from "@harnessforce/agent-core/usage-limits-choice";
import { AGENTS, type Agent, parseDeviceChoices } from "../allow/choices.js";
import { readPluginVersion } from "../allow/command.js";
import type { Decision } from "../allow/decide.js";
import { decideHereWithCopies } from "../allow/engine.js";
import { decisionJson, explain } from "../allow/messages.js";
import {
	type AllowState,
	identifyRepository,
	readAllowState,
} from "../allow/state.js";
import { keepVersionLine, presetLines } from "../config/collection.js";
import { readDeviceSettings } from "../config/device-settings.js";
import { managedLines } from "../config/managed-file.js";
import {
	type PresetName,
	type PresetStatus,
	presetStatus,
} from "../config/presets.js";
import { sendContentOf } from "../config/scopes.js";
import { claudeCodeContent, hasWorkspaceKey } from "../config/send-content.js";
import { readSettingsEnv } from "../destinations.js";
import { foundAgents } from "../login/choices.js";
import { type AgentRun, claudePluginVersion } from "../shared/agent-plugins.js";
import { isPluginServer, mcpServerUrl } from "../shared/claude-mcp-server.js";
import {
	codexConfigPath,
	codexMcpUrl,
	readExistingCodexConfig,
} from "../shared/codex-config.js";
import {
	type CollectionLimits,
	collectionLimits,
	limitLines,
} from "../shared/collection-limits.js";
import { fixedCliContext, recognizers } from "../shared/fixed-cli.js";
import { hasManagedContentEnv } from "../shared/login-settings.js";
import { MCP_CONNECTS_LINE, mcpCheckLines } from "../shared/mcp-guide.js";
import {
	SESSION_CONTEXT_NONE_LINE,
	USAGE_LIMITS_NOT_WRAPPED_LINE,
	USAGE_LIMITS_REPLACED_LINE,
} from "../shared/messages.js";
import {
	mcpPluginEntry,
	pluginAutoUpdateOf,
	readUserSettings,
	userSettingsPath,
} from "../shared/settings.js";
import { printable } from "../shared/terminal.js";
import { isOurStatusLine, readStatusLineRecord } from "../status-line/wrap.js";
import {
	AGENT_LABELS,
	readSending,
	type SendingDeps,
	type Sends,
	sendingLine,
} from "./sending.js";

// client-collection-control.md「端末で何が出るかの表示」: 実行したdirectoryについて、この端末から何が出るかを示す。
// 判定はhookとhelperと同じ関数で行い、serverへ問い合わせない（一度も取得していない写しの取得を除く）。

// 値の出どころ。`legacy_default`は、この仕様より前の端末の更新で記録した既定。
type Source = "device" | "legacy_default" | "managed_settings" | "not_chosen";

export type CollectionStatus = {
	decision: ReturnType<typeof decisionJson>;
	// `workspace`は、managed settingsが配ったWorkspace用のkey。この端末には許可の判定を当てない。
	key: "user" | "workspace";
	sends: Record<Agent, Sends>;
	choices: {
		agents: { value: Agent[]; source: Source };
		send_content: { value: boolean; source: Source };
		send_recordings: { value: boolean; source: Source };
		require_link: { value: boolean; source: Source };
		omit_config_and_usage: { value: boolean; source: Source };
		// `harnessforce config get plugin-auto-update`と同じく、`false`のときだけoff。`claude_code_auto_update`は、
		// user settingsのHarnessforceのmarketplaceの`autoUpdate`（真偽値でなければnull）。loginは既にある真偽値を変えない。
		plugin_auto_update: {
			value: boolean;
			source: Source;
			claude_code_auto_update: boolean | null;
		};
		// `claude_code_plugin`は、user settingsの`enabledPlugins`にある`harnessforce-mcp`の実際の状態。`claude_code_plugin_installed`は
		// `claude plugin list`で読み、読めなければnull。serverのURLは、agentの設定が指す先で、無ければnull。
		// 認証の有無と選んだProjectはagentとserverが持つため、ここには無い。
		mcp: {
			value: boolean;
			source: Source;
			claude_code_plugin: "enabled" | "disabled" | "absent";
			claude_code_plugin_installed: boolean | null;
			claude_code_server_url: string | null;
			codex_server_url: string | null;
		};
		session_context: { value: SessionContextLevel; source: Source };
	};
	// catch-layers.md「Weekly limit」: Claude Codeの利用枠の消費率を、この端末が取得できるか。Claude Codeを選んでいない端末と、
	// 送らないと選んだ端末はnull。`replaced`はstatusLineを他の道具が書き換えた端末。
	claude_code_usage_limits: "collected" | "replaced" | "not_wrapped" | null;
	// 選んだ構成と、今の版の構成との差（client-collection-control.md「構成」）。選んでいなければnull。
	preset: PresetStatus | null;
	// 組織が配った構成とWorkspace（`/etc/harnessforce/managed.json`）。fileが無ければnull。
	managed:
		| { readable: false }
		| {
				readable: true;
				preset: PresetName | null;
				workspaces: Record<string, string>;
		  }
		| null;
	// 端末で見つかったagentとOSに当てはまる、止められないものと欠けるもの。
	limits: CollectionLimits;
	// Workspaceごとの、同意したProject。
	consented_projects: Record<string, "all" | string[]>;
	consented_projects_source: Source;
	copies: { workspace: string; fetched_at: string | null }[];
	// 紐付けたrepository（`harnessforce link`）。`require_link`が`on`の端末では、送りうるrepositoryの一覧である。
	// `project`は写しで分かればkey、分からなければid。読めない`links`はnull。
	links:
		| {
				repository: string;
				workspace: string;
				project: string | null;
				request_waiting: boolean;
		  }[]
		| null;
	// forkの`origin`で、`upstream`が割り当て済みのとき（`fork_of_assigned`）の`upstream`。
	fork_upstream: string | null;
	cli_version: string;
	// pluginのhookが最後に渡した版。hookがまだ動いていなければnull。
	plugin_version: string | null;
	keep_version_notice: string | null;
};

export type CollectionStatusDeps = SendingDeps & {
	cliVersion: string;
	platform: NodeJS.Platform;
	agentRun: AgentRun;
};

async function claudeCodeAutoUpdate(
	deps: CollectionStatusDeps,
): Promise<boolean | null> {
	const read = await readUserSettings(userSettingsPath(deps.env, deps.homeDir));
	return read.kind === "ok"
		? (pluginAutoUpdateOf(read.settings) ?? null)
		: null;
}

// 利用者が書いたURLのuserinfoとqueryは、tokenを含みうるため示さない。
function shownUrl(value: string | null | undefined): string | null {
	if (!value) return null;
	try {
		return withoutExtras(new URL(value));
	} catch {
		return null;
	}
}

async function claudeCodeUsageLimits(
	deps: CollectionStatusDeps,
): Promise<CollectionStatus["claude_code_usage_limits"]> {
	if (!(await readSendUsageLimits(deps.homeDir))) return null;
	const path = userSettingsPath(deps.env, deps.homeDir);
	const read = await readUserSettings(path);
	const isWrapped =
		read.kind === "ok" &&
		isOurStatusLine(
			read.settings.statusLine,
			recognizers(fixedCliContext(deps)).isOurHead,
		);
	if (isWrapped) return "collected";
	const record = await readStatusLineRecord(deps.homeDir);
	return record[path] === undefined ? "not_wrapped" : "replaced";
}

async function readMcpState(deps: CollectionStatusDeps, isOn: boolean) {
	const settingsPath = userSettingsPath(deps.env, deps.homeDir);
	const read = await readUserSettings(settingsPath);
	const entry = read.kind === "ok" ? mcpPluginEntry(read.settings) : undefined;
	const plugin =
		entry === true ? "enabled" : entry === false ? "disabled" : "absent";
	const codexText = await readExistingCodexConfig(
		codexConfigPath(deps.env, deps.homeDir),
	).catch(() => undefined);
	const version =
		isOn && plugin === "enabled"
			? await claudePluginVersion(deps.agentRun, MCP_PLUGIN_ID)
			: undefined;
	// pluginの`.mcp.json`はbuildの接続先を指す。別の接続先へloginした端末では、loginと`config set mcp on`がpluginの代わりに
	// user scopeのserverを足すため、loginした接続先を示す。
	async function claudeServerUrl(): Promise<string | null> {
		if (plugin === "enabled") return shownUrl(mcpServerUrl(deps.defaultUrl));
		const loggedIn = parseAllowedUrl(
			(await readSettingsEnv(settingsPath)).HARNESSFORCE_URL,
		);
		return isOn &&
			loggedIn !== undefined &&
			!isPluginServer(loggedIn.href, deps.defaultUrl)
			? shownUrl(mcpServerUrl(loggedIn.href))
			: null;
	}
	return {
		claude_code_plugin: plugin,
		claude_code_plugin_installed:
			version === undefined ? null : version !== null,
		claude_code_server_url: await claudeServerUrl(),
		codex_server_url: codexText ? shownUrl(codexMcpUrl(codexText)) : null,
	} as const;
}

export async function readCollectionStatus(
	deps: CollectionStatusDeps,
): Promise<{
	status: CollectionStatus;
	decision: Decision;
	hasPreset: boolean;
	sendingLine: string;
}> {
	const settings = await readDeviceSettings(deps.homeDir);
	const choices = parseDeviceChoices(settings);
	const value = settings.kind === "ok" ? settings.value : {};
	const sourceOf = (key: string): Source => {
		if (choices.legacyDefaults.has(key)) return "legacy_default";
		return key in value ? "device" : "not_chosen";
	};
	const hasManagedKey = await hasWorkspaceKey(deps.managedDir);
	const isContentManaged = await hasManagedContentEnv(deps.managedDir);
	// 構成もWorkspace用のkeyも無い端末は、managed settingsが本文の変数を配っていても何も送らない。
	const isSending = choices.hasPreset || hasManagedKey;
	const isChosen = sendContentOf(settings) === true;
	const isContentOn =
		isSending &&
		(isContentManaged || hasManagedKey
			? (
					await claudeCodeContent(
						deps,
						isChosen,
						hasManagedKey ? "workspace" : "user",
					)
				).isSent
			: isChosen);
	const decisionOf = (agent: Agent | undefined) =>
		decideHereWithCopies(deps, deps.cwd, agent);
	const sending = await readSending(deps, decisionOf);
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	const decision = await decisionOf(undefined);
	const { repository } = await identifyRepository(deps.cwd, deps.git);
	const status: CollectionStatus = {
		decision: decisionJson(decision),
		key: hasManagedKey ? "workspace" : "user",
		sends: {
			claude_code: sending.claude_code.sends,
			codex: sending.codex.sends,
		},
		choices: {
			agents: { value: [...choices.agents], source: sourceOf("agents") },
			send_content: {
				value: isContentOn,
				// 構成を選ばずに保存した`on`は効かないため、この端末の選択とは示さない。
				source: !isSending
					? isChosen
						? "not_chosen"
						: sourceOf("send_content")
					: isContentManaged
						? "managed_settings"
						: sourceOf("send_content"),
			},
			// 送る側（`recordings upload`）と同じく、`true`のときだけon。
			send_recordings: {
				value:
					settings.kind === "ok" && settings.value.send_recordings === true,
				source: sourceOf("send_recordings"),
			},
			require_link: {
				value: choices.requireLink,
				source: sourceOf("require_link"),
			},
			omit_config_and_usage: {
				value: choices.omitConfigAndUsage,
				source: sourceOf("omit_config_and_usage"),
			},
			plugin_auto_update: {
				value: value.plugin_auto_update !== false,
				source: sourceOf("plugin_auto_update"),
				claude_code_auto_update: await claudeCodeAutoUpdate(deps),
			},
			mcp: {
				value: value.mcp === true,
				source: sourceOf("mcp"),
				...(await readMcpState(deps, value.mcp === true)),
			},
			// Workspace用のkeyの端末は判定の対象外で、どちらのhookも全文を注入する。
			session_context: hasManagedKey
				? { value: "full", source: "managed_settings" }
				: {
						value: choices.sessionContext,
						source: sourceOf("session_context"),
					},
		},
		claude_code_usage_limits:
			choices.hasPreset && choices.agents.has("claude_code")
				? await claudeCodeUsageLimits(deps)
				: null,
		preset: presetStatus(value),
		managed:
			state.managed.kind === "absent"
				? null
				: state.managed.kind === "invalid"
					? { readable: false }
					: {
							readable: true,
							preset: state.managed.preset ?? null,
							workspaces: Object.fromEntries(state.managed.workspaces),
						},
		limits: collectionLimits(
			await foundAgents(deps.env, deps.homeDir),
			deps.platform,
		),
		consented_projects: Object.fromEntries(
			state.workspaces.map(({ workspaceId }) => {
				const included = choices.includedProjects(workspaceId);
				return [workspaceId, included === "all" ? "all" : [...included]];
			}),
		),
		consented_projects_source: sourceOf("include_projects"),
		links:
			choices.links === "invalid"
				? null
				: [...choices.links].map(([repository, link]) => ({
						repository,
						workspace: link.workspaceId,
						project:
							projectKeyOf(state, link.workspaceId, link.projectId) ??
							link.projectId ??
							null,
						request_waiting: link.assignmentRequestId !== undefined,
					})),
		fork_upstream:
			decision.result === "fork_of_assigned"
				? ((await identifyRepository(deps.cwd, deps.git)).upstream ?? null)
				: null,
		copies: state.workspaces.map(({ workspaceId, copy }) => ({
			workspace: workspaceId,
			fetched_at: copy ? new Date(copy.fetchedAtMs).toISOString() : null,
		})),
		cli_version: deps.cliVersion,
		plugin_version: (await readPluginVersion(deps.homeDir)) ?? null,
		keep_version_notice: (await keepVersionLine(deps.homeDir)) ?? null,
	};
	return {
		status,
		decision,
		hasPreset: choices.hasPreset,
		sendingLine: sendingLine(sending, repository),
	};
}

const SOURCE_LABELS: Record<Source, string> = {
	device: "this machine's choice",
	legacy_default: "default from before collection presets",
	managed_settings: "managed settings",
	not_chosen: "not chosen",
};

const onOff = (value: boolean) => (value ? "on" : "off");
const yesNo = (value: boolean) => (value ? "sent" : "not sent");

function sendsLine(agent: Agent, sends: Sends): string {
	const parts = [
		`session registration and work locations ${yesNo(sends.hooks)}`,
		`config snapshot ${yesNo(sends.config_snapshot)}`,
		`usage summary ${yesNo(sends.usage_summary)}`,
		`logs, metrics, and traces ${yesNo(sends.telemetry)}`,
		`content ${yesNo(sends.content)}`,
	];
	return `${AGENT_LABELS[agent]}: ${parts.join(", ")}`;
}

const MCP_ON = "Run `harnessforce config set mcp on`";

// 選択`mcp`と、agentの設定の実際の状態。食い違えば、揃えるcommandを示す。
function mcpLines(
	mcp: CollectionStatus["choices"]["mcp"],
	agents: readonly Agent[],
): string[] {
	const claudeUrl = mcp.claude_code_server_url;
	const codexUrl = mcp.codex_server_url;
	if (!mcp.value)
		return [
			...(mcp.claude_code_plugin === "enabled"
				? [
						"  Claude Code: the harnessforce-mcp plugin is still enabled while mcp is off. Run `harnessforce config set mcp off` to turn it off, or `harnessforce config set mcp on` to keep it",
					]
				: []),
			...(codexUrl
				? [
						"  Codex: the harnessforce MCP server is still configured while mcp is off. Run `harnessforce config set mcp off` to remove it, or `harnessforce config set mcp on` to keep it",
					]
				: []),
		];
	// pluginを有効にしていない端末にserverのURLがあれば、loginした接続先をpluginが指さず、user scopeのserverで指す端末である。
	const isClaudeUserServer =
		mcp.claude_code_plugin !== "enabled" && claudeUrl !== null;
	const claudeLine = () => {
		if (isClaudeUserServer)
			return `uses the MCP server harnessforce in the user scope, server ${printable(claudeUrl)}, in place of the harnessforce-mcp plugin, which connects only to the default endpoint. This command does not check it: run \`claude mcp get harnessforce\`, or \`harnessforce config set mcp on\` to add it again`;
		if (mcp.claude_code_plugin === "disabled")
			return `the harnessforce-mcp plugin is disabled. ${MCP_ON} to turn it on again, or \`harnessforce config set mcp off\` so the choice matches`;
		if (mcp.claude_code_plugin === "absent")
			return `the harnessforce-mcp plugin is not turned on. ${MCP_ON}`;
		if (mcp.claude_code_plugin_installed === false)
			return `the harnessforce-mcp plugin is turned on but not installed. ${MCP_ON} to install it`;
		return `the harnessforce-mcp plugin is enabled, server ${printable(claudeUrl ?? "unknown")}${mcp.claude_code_plugin_installed === null ? " (could not check that it is installed)" : ""}`;
	};
	return [
		...(agents.includes("claude_code")
			? [`  Claude Code: ${claudeLine()}`]
			: []),
		...(agents.includes("codex")
			? [
					codexUrl
						? `  Codex: the harnessforce MCP server is configured, server ${printable(codexUrl)}`
						: `  Codex: the harnessforce MCP server is not configured. ${MCP_ON}`,
				]
			: []),
		...[MCP_CONNECTS_LINE, ...mcpCheckLines(agents, isClaudeUserServer)].map(
			(line) => `  ${line}`,
		),
	];
}

/** `harnessforce status`の、収集の節の行。 */
export function collectionLines(
	status: CollectionStatus,
	decision: Decision,
	hasPreset: boolean,
): string[] {
	const { reason, nextCommand } = explain(decision);
	const next = nextCommand ? `. Run \`${nextCommand}\`` : "";
	const { choices } = status;
	const consented = Object.entries(status.consented_projects).map(
		([workspace, projects]) =>
			`Projects this machine agreed to send to Workspace ${printable(workspace)}: ${
				projects === "all"
					? "all"
					: projects.length === 0
						? "none"
						: projects.map(printable).join(", ")
			} (${SOURCE_LABELS[status.consented_projects_source]})`,
	);
	return [
		decision.result === "send"
			? `Collection here: ${reason}${decision.workspaceId ? ` (Workspace ${printable(decision.workspaceId)})` : ""}`
			: `Collection here: not sending: ${reason}${next}`,
		...(status.key === "workspace"
			? [
					"Claude Code sends with a Workspace key from managed settings, so this machine's choices do not limit it",
				]
			: []),
		...AGENTS.map((agent) => sendsLine(agent, status.sends[agent])),
		...(status.claude_code_usage_limits === "replaced"
			? [USAGE_LIMITS_REPLACED_LINE]
			: status.claude_code_usage_limits === "not_wrapped"
				? [USAGE_LIMITS_NOT_WRAPPED_LINE]
				: []),
		...presetLines(status.preset, hasPreset, status.key === "workspace"),
		...managedStatusLines(status.managed),
		`Agents: ${choices.agents.value.map((agent) => AGENT_LABELS[agent]).join(", ") || "none"} (${SOURCE_LABELS[choices.agents.source]})`,
		`send-content: ${onOff(choices.send_content.value)} (${SOURCE_LABELS[choices.send_content.source]})`,
		`send-recordings: ${onOff(choices.send_recordings.value)} (${SOURCE_LABELS[choices.send_recordings.source]})`,
		`require-link: ${onOff(choices.require_link.value)} (${SOURCE_LABELS[choices.require_link.source]})`,
		`omit-config-and-usage: ${onOff(choices.omit_config_and_usage.value)} (${SOURCE_LABELS[choices.omit_config_and_usage.source]})`,
		`plugin-auto-update: ${onOff(choices.plugin_auto_update.value)} (${SOURCE_LABELS[choices.plugin_auto_update.source]})`,
		...(!choices.plugin_auto_update.value &&
		choices.plugin_auto_update.claude_code_auto_update === true
			? [
					"Claude Code still updates the Harnessforce plugin automatically, because `harnessforce login` keeps the autoUpdate already in its settings. Run `harnessforce config set plugin-auto-update off` to pin it",
				]
			: []),
		`session-context: ${choices.session_context.value} (${SOURCE_LABELS[choices.session_context.source]})`,
		...(choices.session_context.value === "none"
			? [SESSION_CONTEXT_NONE_LINE]
			: []),
		`mcp: ${onOff(choices.mcp.value)} (${SOURCE_LABELS[choices.mcp.source]})`,
		...mcpLines(choices.mcp, choices.agents.value),
		...forkLines(status.fork_upstream),
		...linkLines(status.links, choices.require_link.value),
		...consented,
		...status.copies.map(
			({ workspace, fetched_at }) =>
				`List of assigned repositories for Workspace ${printable(workspace)}: ${fetched_at ? `fetched ${fetched_at}` : "not fetched"}`,
		),
		`CLI ${status.cli_version}, plugin ${status.plugin_version ?? "not seen yet"}`,
		...(status.keep_version_notice ? [status.keep_version_notice] : []),
		...limitLines(status.limits),
	];
}

// 写しにある、そのProjectのkey。
function projectKeyOf(
	state: AllowState,
	workspaceId: string,
	projectId: string | undefined,
): string | undefined {
	if (projectId === undefined) return undefined;
	const copy = state.workspaces.find(
		(w) => w.workspaceId === workspaceId,
	)?.copy;
	for (const entry of copy?.repositories.values() ?? [])
		if (entry.projectId === projectId) return entry.projectKey;
	return undefined;
}

const forkLines = (upstream: string | null): string[] =>
	upstream === null
		? []
		: [
				`origin is a fork and its upstream ${printable(upstream)} is assigned. Run \`harnessforce link\` to assign the fork, or point origin at ${printable(upstream)}`,
			];

function linkLines(
	links: CollectionStatus["links"],
	isRequired: boolean,
): string[] {
	const title = isRequired
		? "Linked repositories (require-link is on, so only these can be sent)"
		: "Linked repositories";
	if (links === null)
		return [`${title}: cannot be read from ~/.harnessforce/config.json`];
	if (links.length === 0) return [`${title}: none`];
	return [
		`${title}:`,
		...links.map(
			(link) =>
				`  ${printable(link.repository)}: Workspace ${printable(link.workspace)}, ${
					link.request_waiting
						? `request to add it to Project ${printable(link.project ?? "")} waiting`
						: `Project ${printable(link.project ?? "unknown")}`
				}`,
		),
	];
}

function managedStatusLines(managed: CollectionStatus["managed"]): string[] {
	if (managed === null) return [];
	if (!managed.readable) return managedLines({ kind: "invalid" });
	return managedLines({
		kind: "ok",
		preset: managed.preset ?? undefined,
		workspaces: new Map(Object.entries(managed.workspaces)),
	});
}
