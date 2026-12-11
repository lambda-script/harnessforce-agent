import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "./object.js";

// client-collection-control.md「MCP serverの切り替え」: hookとskillの`harnessforce`と、MCP serverだけの`harnessforce-mcp`。
export const PLUGIN_ID = "harnessforce@harnessforce-agent";
export const MCP_PLUGIN_ID = "harnessforce-mcp@harnessforce-agent";
// issue #241: `harnessforce`の代わりに入れる、テレメトリのhookだけのplugin。
export const COLLECTOR_PLUGIN_ID = "harnessforce-collector@harnessforce-agent";

type Settings = Record<string, unknown>;

/**
 * client-collection-control.md「既存の端末の更新」: `harnessforce`のpluginを有効にしていたこの仕様より前の端末では、
 * `harnessforce-mcp`も有効にする。自動更新でpluginが分かれた時点で、MCP serverが消えないためである。
 * 鍵が既にある（利用者が`false`にした場合を含む）なら変えない。書く必要が無ければundefined。
 */
export function withLegacyMcpPlugin(settings: Settings): Settings | undefined {
	const plugins = settings.enabledPlugins;
	if (!isObject(plugins) || plugins[PLUGIN_ID] !== true) return undefined;
	if (Object.hasOwn(plugins, MCP_PLUGIN_ID)) return undefined;
	return {
		...settings,
		enabledPlugins: { ...plugins, [MCP_PLUGIN_ID]: true },
	};
}

/**
 * この仕様より前の端末: `config.json`が形の版を持たず、user settingsに以前のloginの痕跡
 * （`env`の`HARNESSFORCE_WORKSPACE_ID`）がある（client-collection-control.md「既存の端末の更新」）。
 */
export function isLegacyDevice(
	deviceSettings: Settings | undefined,
	settings: Settings,
): boolean {
	if (Number.isInteger(deviceSettings?.format_version)) return false;
	const env = settings.env;
	return isObject(env) && typeof env.HARNESSFORCE_WORKSPACE_ID === "string";
}

const readJsonObject = async (path: string): Promise<Settings | undefined> => {
	const text = await readFile(path, "utf8").catch(() => undefined);
	if (text === undefined) return undefined;
	try {
		const value: unknown = JSON.parse(text);
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
};

const isMissing = (path: string) =>
	stat(path).then(
		() => false,
		(error: NodeJS.ErrnoException) => error.code === "ENOENT",
	);

/**
 * `isLegacyDevice`を、`config.json`とuser settingsのfileから判定する。読めない`config.json`は、この仕様より前の
 * 端末と判定しない（無いfileだけを、形の版を持たない端末として読む）。
 */
export async function isLegacyDeviceAt(options: {
	userSettingsPath: string;
	homeDir: string;
}): Promise<boolean> {
	const deviceSettingsPath = join(
		options.homeDir,
		".harnessforce",
		"config.json",
	);
	const device = await readJsonObject(deviceSettingsPath);
	if (device === undefined && !(await isMissing(deviceSettingsPath)))
		return false;
	const settings = await readJsonObject(options.userSettingsPath);
	return settings !== undefined && isLegacyDevice(device, settings);
}

/**
 * 新しいpluginのSessionStartが行う、この仕様より前の端末の`harnessforce-mcp`の有効化。CLIが`config.json`を
 * 今の形へ移した後は、CLIの最初の実行が同じことを済ませているため、形の版の無い端末だけを対象にする。
 * Claude Codeも同じfileを書くため、一時fileからrenameで置き換える。書けなくても何もしない。
 */
export async function enableLegacyMcpPlugin(options: {
	userSettingsPath: string;
	homeDir: string;
}): Promise<boolean> {
	const deviceSettingsPath = join(
		options.homeDir,
		".harnessforce",
		"config.json",
	);
	const device = await readJsonObject(deviceSettingsPath);
	if (device === undefined && !(await isMissing(deviceSettingsPath)))
		return false;
	const settings = await readJsonObject(options.userSettingsPath);
	if (settings === undefined || !isLegacyDevice(device, settings)) return false;
	const next = withLegacyMcpPlugin(settings);
	if (next === undefined) return false;
	const mode = await stat(options.userSettingsPath).then(
		(found) => found.mode & 0o777,
		() => 0o600,
	);
	const temporary = `${options.userSettingsPath}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
			mode,
			flag: "wx",
		});
		await rename(temporary, options.userSettingsPath);
		return true;
	} catch {
		return false;
	} finally {
		await rm(temporary, { force: true }).catch(() => undefined);
	}
}
