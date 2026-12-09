import { pinnedPluginUpdateCommand } from "@harnessforce/agent-core/client-update";
import { PLUGIN_ID } from "@harnessforce/agent-core/mcp-plugin";
import { isPluginPinned } from "@harnessforce/agent-core/plugin-auto-update";
import type { Env } from "@harnessforce/agent-core/types";
import { readRecordedPlugin } from "../allow/command.js";
import { isOlder, parseVersion } from "../status/agent-versions.js";
import { type AgentRun, claudePluginVersion } from "./agent-plugins.js";
import { userSettingsPath } from "./settings.js";

// client-updates.md「pluginが必要とするCLIの版」の逆向き: CLIが受け付けるpluginの最小の版。hookが自身の版をCLIへ渡し、
// 送る前にCLIの判定（`harnessforce allow`）を呼ぶ最初のpluginの版である。pluginがCLIの新しい判定に依存し始める版で上げる。
export const MINIMUM_PLUGIN_VERSION = "0.10.0";

const AUTO_UPDATE_COMMAND =
	"claude plugin update harnessforce@harnessforce-agent";

// versionがundefinedなら、版を渡さないplugin（0.9.0まで）。
const pluginBelowMinimumLine = (
	version: string | undefined,
	isPinned: boolean,
) =>
	`${version === undefined ? "The Harnessforce plugin" : `Harnessforce plugin ${version}`} is older than ${MINIMUM_PLUGIN_VERSION}, the oldest version this CLI supports. Update it: \`${isPinned ? pinnedPluginUpdateCommand(undefined) : AUTO_UPDATE_COMMAND}\``;

/**
 * 最後にCLIを起動したhookが渡したpluginの版が、受け付ける最小の版より古いときの1行。agentRunを渡すと、版を渡さない古いpluginも
 * `claude plugin list`の版で判定する。版が分からなければ判定しない。
 */
export async function stalePluginLine(options: {
	env: Env;
	homeDir: string;
	agentRun?: AgentRun;
}): Promise<string | undefined> {
	const recorded = await readRecordedPlugin(options.homeDir);
	const installed =
		recorded === undefined && options.agentRun !== undefined
			? await claudePluginVersion(options.agentRun, PLUGIN_ID)
			: undefined;
	const version =
		recorded?.kind === "no-version"
			? undefined
			: parseVersion(
					(recorded?.kind === "version" ? recorded.version : installed) ??
						undefined,
				);
	const isStale =
		recorded?.kind === "no-version" ||
		(version !== undefined && isOlder(version, MINIMUM_PLUGIN_VERSION));
	if (!isStale) return undefined;
	const isPinned = await isPluginPinned(
		userSettingsPath(options.env, options.homeDir),
	).catch(() => false);
	return pluginBelowMinimumLine(version, isPinned);
}
