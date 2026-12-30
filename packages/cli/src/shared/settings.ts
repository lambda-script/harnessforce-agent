import { randomUUID } from "node:crypto";
import {
	chmod,
	mkdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import { MCP_PLUGIN_ID, PLUGIN_ID } from "@harnessforce/agent-core/mcp-plugin";
import { isObject } from "@harnessforce/agent-core/object";
import { MARKETPLACE_NAME } from "@harnessforce/agent-core/plugin-auto-update";
import {
	SESSION_END_TIMEOUT_ENV,
	SESSION_END_TIMEOUT_MS,
} from "@harnessforce/agent-core/telemetry-settings";
import type { Env } from "@harnessforce/agent-core/types";
import { CONTENT_ENV_NAMES, LOGIN_ENV_NAMES } from "./login-settings.js";

type Settings = Record<string, unknown>;
export type UserSettingsRead =
	{ kind: "ok"; settings: Settings } | { kind: "invalid" };

// user settingsは他のsecret（apiKeyHelperなど）を持ちうるため、新しいfileは所有者だけが読めるようにする。
const NEW_FILE_MODE = 0o600;

// 構成の収集のsource `user`と同じfile（configの基点のsettings.json）。
export function userSettingsPath(env: Env, homeDir: string): string {
	const configDir =
		absoluteEnv(env.CLAUDE_CONFIG_DIR) ?? join(homeDir, ".claude");
	return join(configDir, "settings.json");
}

export async function readUserSettings(
	path: string,
): Promise<UserSettingsRead> {
	let content: string;
	try {
		content = await readFile(path, "utf8");
	} catch (error) {
		const isMissing = (error as NodeJS.ErrnoException).code === "ENOENT";
		return isMissing ? { kind: "ok", settings: {} } : { kind: "invalid" };
	}
	try {
		const settings: unknown = JSON.parse(content);
		const isValid =
			isObject(settings) &&
			(settings.env === undefined || isObject(settings.env)) &&
			(settings.enabledPlugins === undefined ||
				isObject(settings.enabledPlugins));
		return isValid ? { kind: "ok", settings } : { kind: "invalid" };
	} catch {
		return { kind: "invalid" };
	}
}

// client-updates.md「Claude Codeのplugin」: 自動更新を書くmarketplaceの登録の鍵。別名だけがあるfileでは別名に書く。
const MARKETPLACE_KEYS = ["extraKnownMarketplaces", "additionalMarketplaces"];
const MARKETPLACE_SOURCE = {
	source: "github",
	repo: "lambda-script/harnessforce-agent",
} as const;

const isMarketplacesValid = (value: unknown) =>
	value === undefined ||
	(isObject(value) &&
		(value[MARKETPLACE_NAME] === undefined ||
			isObject(value[MARKETPLACE_NAME])));

// correlation.md「CLI」の手順1と6: loginが自動更新を書けるか。読み取りだけのcommandは確かめない。
export const hasWritableMarketplaces = (settings: Settings): boolean =>
	MARKETPLACE_KEYS.every((key) => isMarketplacesValid(settings[key]));

// client-collection-control.md「版の固定」: `on`は自動更新して固定を外し、`off`は自動更新を止めてtagへ固定する。
export type PluginPin =
	{ autoUpdate: true } | { autoUpdate: false; ref: string };

function marketplaceEntryOf(settings: Settings) {
	const key =
		settings.additionalMarketplaces !== undefined &&
		settings.extraKnownMarketplaces === undefined
			? "additionalMarketplaces"
			: "extraKnownMarketplaces";
	const marketplaces = (settings[key] as Settings | undefined) ?? {};
	const entry = (marketplaces[MARKETPLACE_NAME] as Settings | undefined) ?? {};
	return { key, marketplaces, entry };
}

/**
 * entryの`autoUpdate`が真偽値か（client-updates.md「Claude Codeのplugin」）。loginは、真偽値なら`autoUpdate`と`source.ref`を
 * 変えない。利用者が`/plugin`で切り替えた値を、loginの再実行で戻さないためである。
 */
export const hasPluginAutoUpdate = (settings: Settings): boolean =>
	typeof marketplaceEntryOf(settings).entry.autoUpdate === "boolean";

/** Harnessforceのmarketplaceのentryの`autoUpdate`。真偽値でなければundefined。 */
export function pluginAutoUpdateOf(settings: Settings): boolean | undefined {
	const { autoUpdate } = marketplaceEntryOf(settings).entry;
	return typeof autoUpdate === "boolean" ? autoUpdate : undefined;
}

const isHarnessforceSource = (source: unknown): source is Settings =>
	isObject(source) &&
	source.source === MARKETPLACE_SOURCE.source &&
	source.repo === MARKETPLACE_SOURCE.repo;

/**
 * marketplaceの登録の鍵の`harnessforce-agent`に、sourceを書き、pinがあれば`autoUpdate`と`source.ref`を書く。
 * 利用者が別のmarketplaceへ向けたsourceは変えない。自動更新が有効になったかも返す。
 */
export function withPluginAutoUpdate(
	settings: Settings,
	pin: PluginPin | undefined,
): { settings: Settings; isOn: boolean; isPinned: boolean } {
	const { key, marketplaces, entry } = marketplaceEntryOf(settings);
	const current = entry.source ?? MARKETPLACE_SOURCE;
	let source: unknown = current;
	// Harnessforceのmarketplaceへ`source`を書いたか。利用者が別のsourceへ向けたentryには書かない。
	const isPinned = pin !== undefined && isHarnessforceSource(current);
	if (isPinned) {
		const { ref: _ref, ...unpinned } = current;
		source = pin.autoUpdate ? unpinned : { ...unpinned, ref: pin.ref };
	}
	const autoUpdate = pin?.autoUpdate ?? entry.autoUpdate;
	return {
		settings: {
			...settings,
			[key]: {
				...marketplaces,
				[MARKETPLACE_NAME]: {
					...entry,
					source,
					...(autoUpdate === undefined ? {} : { autoUpdate }),
				},
			},
		},
		isOn: autoUpdate === true,
		isPinned,
	};
}

/** `enabledPlugins`にあるMCP serverのpluginのentry。 */
export const mcpPluginEntry = (settings: Settings): unknown =>
	isObject(settings.enabledPlugins)
		? settings.enabledPlugins[MCP_PLUGIN_ID]
		: undefined;

/** `claude plugin marketplace add`へ渡すsource。commandの引数で表せないsource（tagの名前の`ref`など）はundefined。 */
export function marketplaceSourceArg(settings: Settings): string | undefined {
	const source =
		marketplaceEntryOf(settings).entry.source ?? MARKETPLACE_SOURCE;
	if (!isObject(source)) return undefined;
	if (source.source === "directory" && typeof source.path === "string")
		return source.path;
	if (source.source !== "github" || typeof source.repo !== "string")
		return undefined;
	if (source.ref === undefined) return source.repo;
	return typeof source.ref === "string" && !source.ref.includes("@")
		? `${source.repo}@${source.ref}`
		: undefined;
}

/**
 * `harnessforce config set mcp`が書く値。`on`はMCP serverのpluginを有効にし（`/plugin`で外した`false`も戻す）、`off`はentryを消す。
 * `claude plugin marketplace add`はmarketplaceのentryの`autoUpdate`を落とすことがあるため、`on`は導入の前のentryを書く。
 */
export function withMcpPlugin(
	settings: Settings,
	isOn: boolean,
	beforeInstall: Settings,
): Settings {
	const plugins = (settings.enabledPlugins as Settings | undefined) ?? {};
	const { [MCP_PLUGIN_ID]: entry, ...others } = plugins;
	if (!isOn)
		return entry === undefined
			? settings
			: { ...settings, enabledPlugins: others };
	const { entry: marketplace } = marketplaceEntryOf(beforeInstall);
	const { key, marketplaces } = marketplaceEntryOf(settings);
	return withPluginAutoUpdate(
		{
			...settings,
			enabledPlugins: { ...plugins, [MCP_PLUGIN_ID]: true },
			[key]: { ...marketplaces, [MARKETPLACE_NAME]: marketplace },
		},
		undefined,
	).settings;
}

// loginが書かなかった、利用者の値。送信に要る値なら、何を書けば送れるかを示す。
export type UserValue = { key: string; expected: string };

export type UserSettingsMerge = {
	// 送信先のoriginがHarnessforceのものか（client-collection-control.md「loginが聞くこと、書くもの」）。
	isHarnessforceOrigin: (origin: string) => boolean;
	// `otelHeadersHelper`の値が`harnessforce login`の書く形か。
	isLoginHelper: (value: unknown) => boolean;
};

const ENDPOINT_ENV = "OTEL_EXPORTER_OTLP_ENDPOINT";

function originOf(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	try {
		return new URL(value).origin;
	} catch {
		return undefined;
	}
}

// Harnessforceの宛先を名乗る`HARNESSFORCE_*`以外の、loginが書くOTLPの設定。
const isOtelSetting = (name: string) => !name.startsWith("HARNESSFORCE_");

// 利用者が別の送信先へ向けた値か。無い値はHarnessforceが書いてよい。
const isUserEndpoint = (value: unknown, merge: UserSettingsMerge) => {
	if (value === undefined) return false;
	const origin = originOf(value);
	return origin === undefined || !merge.isHarnessforceOrigin(origin);
};

const isUserHelper = (value: unknown, merge: UserSettingsMerge) =>
	value !== undefined && !merge.isLoginHelper(value);

/**
 * 最上位はenv、otelHeadersHelper、enabledPluginsだけを変え、envとenabledPluginsの他の鍵は残す。
 * otelHeadersHelperはkeychainからheaderを作るhelperで、keyを設定ファイルに書かない（correlation.md「CLI」の手順6）。
 * 利用者が別の送信先や別のhelperにした値は変えず、userValuesに返す。pluginのentryを利用者が`false`にしていれば`true`に戻さない。
 * MCP serverのpluginは端末の選択`mcp`に合わせる（client-collection-control.md「MCP serverの切り替え」）。`off`ではentryを消す。
 */
export function mergeUserSettings(
	settings: Settings,
	env: Readonly<Record<string, string>>,
	otelHeadersHelper: string,
	merge: UserSettingsMerge,
	mcp: boolean,
	// このloginが`--mcp on`か`--preset`でMCP serverを選んだ。0.10.0と0.11.0のloginが書いた`false`は`/plugin`で外した`false`と
	// 見分けられないため、選び直したloginだけが`true`へ戻す。
	isMcpRequested = false,
): { settings: Settings; userValues: UserValue[] } {
	const currentEnv = (settings.env as Settings | undefined) ?? {};
	const userValues: UserValue[] = [];
	const nextEnv: Settings = { ...currentEnv };
	const isUserPipeline = isUserEndpoint(currentEnv[ENDPOINT_ENV], merge);
	for (const [name, value] of Object.entries(env)) {
		if (name === ENDPOINT_ENV && isUserPipeline) {
			userValues.push({ key: `env.${name}`, expected: value });
			continue;
		}
		// 利用者の送信先へ送る端末では、そのOTLPの設定（protocol、exporter、間隔、本文の区分）も利用者のものとして変えない。
		if (isUserPipeline && isOtelSetting(name)) continue;
		// SessionEndの予算は利用者の自分のhookにも使うため、大きくした値は小さくしない。
		if (
			name === SESSION_END_TIMEOUT_ENV &&
			Number(currentEnv[name]) > Number(value)
		)
			continue;
		nextEnv[name] = value;
	}
	const keepsHelper = isUserHelper(settings.otelHeadersHelper, merge);
	if (keepsHelper)
		userValues.push({ key: "otelHeadersHelper", expected: otelHeadersHelper });
	const plugins = (settings.enabledPlugins as Settings | undefined) ?? {};
	// loginはMCP pluginのentryに`false`を書かない。`false`が残るのは利用者が`/plugin`で外した場合だけで、利用者の選択として保つ。
	// `mcp`がoffならentryを消し、後で`mcp on`にしたときloginの書いた値と利用者の値を区別できるようにする。
	const { [MCP_PLUGIN_ID]: mcpEntry, ...otherPlugins } = plugins;
	return {
		settings: {
			...settings,
			env: nextEnv,
			otelHeadersHelper: keepsHelper
				? settings.otelHeadersHelper
				: otelHeadersHelper,
			enabledPlugins: {
				...otherPlugins,
				[PLUGIN_ID]: plugins[PLUGIN_ID] !== false,
				...(mcp && { [MCP_PLUGIN_ID]: mcpEntry !== false || isMcpRequested }),
			},
		},
		userValues,
	};
}

// loginが書き換えてよい鍵を除いた残り。書く前と書いた後でこれが変われば、Harnessforceの値以外を変える差分である。
export function withoutHarnessforceSettings(
	settings: Settings,
	merge: UserSettingsMerge & { includesStatusLine: boolean },
): Settings {
	const { env, otelHeadersHelper, enabledPlugins, statusLine, ...rest } =
		settings;
	const kept: Settings = { ...rest };
	const currentEnv = (env as Settings | undefined) ?? {};
	const isUserPipeline = isUserEndpoint(currentEnv[ENDPOINT_ENV], merge);
	const userEnv = Object.fromEntries(
		Object.entries(currentEnv).filter(
			([name]) =>
				!HARNESSFORCE_ENV_NAMES.includes(name) ||
				(isUserPipeline && (name === ENDPOINT_ENV || isOtelSetting(name))),
		),
	);
	if (Object.keys(userEnv).length > 0) kept.env = userEnv;
	if (isUserHelper(otelHeadersHelper, merge))
		kept.otelHeadersHelper = otelHeadersHelper;
	// `false`は利用者の選択として残し、`true`へ戻す差分を検出する。
	const plugins = Object.fromEntries(
		Object.entries((enabledPlugins as Settings | undefined) ?? {}).filter(
			([id, value]) =>
				id !== MCP_PLUGIN_ID && (id !== PLUGIN_ID || value === false),
		),
	);
	if (Object.keys(plugins).length > 0) kept.enabledPlugins = plugins;
	if (!merge.includesStatusLine && statusLine !== undefined)
		kept.statusLine = statusLine;
	for (const key of MARKETPLACE_KEYS) {
		const marketplaces = kept[key];
		if (!isObject(marketplaces)) continue;
		const { [MARKETPLACE_NAME]: _ours, ...others } = marketplaces;
		if (Object.keys(others).length > 0) kept[key] = others;
		else delete kept[key];
	}
	return kept;
}

// correlation.md「harnessforce logout」の手順5で消す鍵。loginが書くenvの鍵もこれと同じである。
const HARNESSFORCE_ENV_NAMES: readonly string[] = [
	...LOGIN_ENV_NAMES,
	...CONTENT_ENV_NAMES,
];
const LOGOUT_ENV_NAMES = HARNESSFORCE_ENV_NAMES;
// SessionEndの予算は、利用者が別の値にしていれば残す。
const isRemovedAtLogout = (name: string, value: unknown) =>
	LOGOUT_ENV_NAMES.includes(name) &&
	(name !== SESSION_END_TIMEOUT_ENV || value === SESSION_END_TIMEOUT_MS);

// `harnessforce login`が書いた項目のうち、logoutが消すものがあるか。
// isLoginHelperは`otelHeadersHelper`の値が`harnessforce login`の書く形か（名前の形と、CLIの固定の場所の形）。
export function hasLoginSettings(
	settings: Settings,
	isLoginHelper: (value: unknown) => boolean,
): boolean {
	const env = (settings.env as Settings | undefined) ?? {};
	return (
		Object.entries(env).some(([name, value]) =>
			isRemovedAtLogout(name, value),
		) || isLoginHelper(settings.otelHeadersHelper)
	);
}

// correlation.md「harnessforce logout」の手順5。他の鍵は残す。
// pluginを無効にし、keyの無い端末でhookがsessionのたびに警告を出すことを避ける。marketplaceの登録は、再びloginするときにpluginの導入をやり直さずに済むよう残す。
// 利用者が別のhelperを設定していれば、それは`harnessforce login`が書いたものではないため残す。
export function withoutLoginSettings(
	settings: Settings,
	isLoginHelper: (value: unknown) => boolean,
): Settings {
	const { otelHeadersHelper, env, ...rest } = settings;
	return {
		...rest,
		...(!isLoginHelper(otelHeadersHelper) && otelHeadersHelper !== undefined
			? { otelHeadersHelper }
			: {}),
		...(env !== undefined && {
			env: Object.fromEntries(
				Object.entries(env as Settings).filter(
					([name, value]) => !isRemovedAtLogout(name, value),
				),
			),
		}),
		enabledPlugins: {
			...(settings.enabledPlugins as Settings | undefined),
			[PLUGIN_ID]: false,
		},
	};
}

// `env`の与えた鍵だけを書き換える。最上位の他の鍵とenvの他の鍵は残す。
export function withEnvValues(
	settings: Settings,
	env: Readonly<Record<string, string>>,
): Settings {
	return {
		...settings,
		env: { ...(settings.env as Settings | undefined), ...env },
	};
}

// Claude Codeも同じfileを書くため、途中まで書かれたfileを読ませないよう一時fileからrenameで置き換える。
export async function writeUserSettings(
	path: string,
	settings: Settings,
): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const temporary = `${path}.${randomUUID()}.tmp`;
	// renameで置き換えても、既存のfileの権限を広げない。
	const mode = await stat(path).then(
		(existing) => existing.mode & 0o777,
		() => NEW_FILE_MODE,
	);
	try {
		await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, {
			mode,
			flag: "wx",
		});
		// umaskの影響を受けないよう、作った後に揃える。
		await chmod(temporary, mode);
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}
