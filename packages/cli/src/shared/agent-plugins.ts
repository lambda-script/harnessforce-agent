import { execFile } from "node:child_process";
import {
	commandLineFor,
	findCommand,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";

// 端末のClaude CodeとCodexのpluginを、agentのcommandで読み、入れる（client-collection-control.md「MCP serverの切り替え」
// 「版の固定」）。agentの内部のfileを読まない。agentの版が変わっても、公開されたcommandの出力は保たれるためである。

type AgentCommand = "claude" | "codex";

// 見つからなければundefined。0以外で終わった、上限時間を超えた場合はokが偽。上限時間を超えた場合はisTimedOutが真。
export type AgentRun = (
	command: AgentCommand,
	args: readonly string[],
	timeoutMs: number,
) => Promise<{ ok: boolean; stdout: string; isTimedOut?: boolean } | undefined>;

// correlation.md「commandの解決」で絶対pathへ解決してから起動する。
export function createAgentRun(options: {
	platform: NodeJS.Platform;
	env: Env;
	cwd: string;
}): AgentRun {
	const context = {
		platform: options.platform,
		env: options.env,
		bases: [options.cwd],
	};
	const childEnv = Object.fromEntries(
		Object.entries(options.env).filter(
			(entry): entry is [string, string] => entry[1] !== undefined,
		),
	);
	return async (command, args, timeoutMs) => {
		const file = await findCommand(command, context);
		const line =
			file === undefined
				? undefined
				: await commandLineFor(file, [...args], context);
		if (line === undefined) return undefined;
		return new Promise((resolve) => {
			execFile(
				line.file,
				line.args,
				{
					encoding: "utf8",
					env: childEnv,
					timeout: timeoutMs,
					windowsHide: true,
					windowsVerbatimArguments: line.verbatim,
				},
				(error, stdout) =>
					resolve({ ok: !error, stdout, isTimedOut: error?.killed === true }),
			);
		});
	};
}

// `claude plugin list --json`はmarketplaceを読まない。導入はnpmとgitの取得を含む。
const LIST_TIMEOUT_MS = 10_000;
const INSTALL_TIMEOUT_MS = 120_000;

// 導入済みのpluginの版。入っていなければnull、読めなければundefined。
export type InstalledVersion = string | null | undefined;

/** `claude plugin list --json`が示す、そのpluginの版（client-collection-control.md「Claude Codeのplugin」）。 */
export async function claudePluginVersion(
	run: AgentRun,
	pluginId: string,
): Promise<InstalledVersion> {
	const listed = await run(
		"claude",
		["plugin", "list", "--json"],
		LIST_TIMEOUT_MS,
	).catch(() => undefined);
	if (!listed?.ok) return undefined;
	let plugins: unknown;
	try {
		plugins = JSON.parse(listed.stdout);
	} catch {
		return undefined;
	}
	if (!Array.isArray(plugins)) return undefined;
	const found = plugins.find(
		(plugin: unknown) =>
			typeof plugin === "object" &&
			plugin !== null &&
			(plugin as { id?: unknown }).id === pluginId,
	) as { version?: unknown } | undefined;
	if (found === undefined) return null;
	return typeof found.version === "string" ? found.version : undefined;
}

export type PluginInstall =
	"installed" | "present" | "no-agent" | "deferred" | "failed";

const install = (run: AgentRun, pluginId: string) =>
	run("claude", ["plugin", "install", pluginId], INSTALL_TIMEOUT_MS).catch(
		() => undefined,
	);

/**
 * 入っていなければ`claude plugin install`で入れる（client-collection-control.md「MCP serverの切り替え」）。
 * 端末のmarketplaceの写しが分ける前のものなら、写しを更新して入れ直す。
 * marketplaceをまだ取得していない端末（user settingsに書いただけ）では、marketplaceSourceを足してから入れる。
 * `claude`が無い端末と、足すsourceをcommandで表せない端末は、Claude Codeが次の起動で`enabledPlugins`の有効なpluginを入れる。
 */
export async function installClaudePlugin(
	run: AgentRun,
	pluginId: string,
	options: {
		marketplaceSource: string | undefined;
		// 導入は通信を待つため、始める前に呼ぶ。`claude`が無いと分かる端末では呼ばない。
		onInstall?: () => void;
	},
): Promise<PluginInstall> {
	const version = await claudePluginVersion(run, pluginId);
	if (typeof version === "string") return "present";
	if (version === null) options.onInstall?.();
	const first = await install(run, pluginId);
	if (first === undefined) return "no-agent";
	if (first.ok) return "installed";
	// 通信できない端末では、やり直しても同じだけ待って失敗する。
	if (first.isTimedOut) return "failed";
	const marketplace = pluginId.slice(pluginId.indexOf("@") + 1);
	const updated = await run(
		"claude",
		["plugin", "marketplace", "update", marketplace],
		INSTALL_TIMEOUT_MS,
	).catch(() => undefined);
	if (!updated?.ok) {
		const { marketplaceSource } = options;
		if (marketplaceSource === undefined) return "deferred";
		const added = await run(
			"claude",
			["plugin", "marketplace", "add", marketplaceSource],
			INSTALL_TIMEOUT_MS,
		).catch(() => undefined);
		if (!added?.ok) return "failed";
	}
	return (await install(run, pluginId))?.ok ? "installed" : "failed";
}
