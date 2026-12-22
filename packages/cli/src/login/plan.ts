import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
	type FixedCliContext,
	fixedCommand,
} from "@harnessforce/agent-core/cli-location";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import { LEGACY_DEFAULTS_KEY } from "../allow/choices.js";
import {
	deviceSettingsPath,
	readDeviceSettings,
	withFormatVersion,
} from "../config/device-settings.js";
import {
	DEVICE_DESTINATION_KEYS,
	LOGGED_IN_WORKSPACES_KEY,
	readSettingsEnv,
} from "../destinations.js";
import { FORWARD_PORT_KEY, forwardPortOf } from "../forward/config.js";
import { forwardPaths } from "../forward/store.js";
import {
	codexConfigPath,
	mergeCodexConfig,
	parseCodexConfig,
	readCodexConfig,
	withoutHarnessforceCodex,
} from "../shared/codex-config.js";
import { type Change, changesOf, plain } from "../shared/config-diff.js";
import { loginCommands, recognizers } from "../shared/fixed-cli.js";
import {
	type ContentSettings,
	contentEnv,
	loginEnv,
} from "../shared/login-settings.js";
import { USAGE_LIMITS_REPLACED_LINE } from "../shared/messages.js";
import {
	hasWritableMarketplaces,
	mergeUserSettings,
	type PluginPin,
	readUserSettings,
	type UserSettingsMerge,
	userSettingsPath,
	withoutHarnessforceSettings,
	withPluginAutoUpdate,
} from "../shared/settings.js";
import { readContent, type StagedFile } from "../shared/staged-write.js";
import {
	parseStatusLineRecord,
	statusLineRecordPath,
	wrapStatusLine,
} from "../status-line/wrap.js";
import { type LoginChoices, withAdditions } from "./choices.js";
import {
	hasRetiredStatusLine,
	repairRetiredStatusLine,
} from "./retired-statusline.js";

// client-collection-control.md「loginが聞くこと、書くもの」: loginが書くすべてのfileの内容を先に求め、
// Harnessforceの値以外を変えないことを確かめてから、差分を示して書く。

// 発行された値。`--dry-run`では、前のloginが記録した値か、loginで決まる値の目印で代える。
export type IssuedValues = {
	workspaceId: string;
	ingestEndpoint: string;
	content: ContentSettings;
};

type Table = Record<string, unknown>;

type PlannedFile = StagedFile & {
	label: string;
	changes: Change[];
};

// loginが書かなかった、利用者の値。
type KeptUserValue = { file: string; key: string; expected: string };

export type LoginPlan = {
	files: PlannedFile[];
	userValues: KeptUserValue[];
	// Codexの設定を書く場合の、`config.toml`のpathと受け口の番号。
	codex: { path: string; port: number } | undefined;
	isPluginAutoUpdateOn: boolean;
	// pluginを固定した値に伴う1行（2.1.324より前のClaude Codeでtagの名前で固定した場合）。
	pinNotice: string | undefined;
	// Harnessforceのmarketplaceへ書いた自動更新と固定。書いた後にClaude Codeの写しへ当てる。
	claudePin: PluginPin | undefined;
	statusLineNotice: string | undefined;
	hasRetiredStatusLine: boolean;
	// 他の道具が置き換えたstatusLineを残したため、Claude Codeの消費率を取得しない端末の1行。
	usageLimitsNotice: string | undefined;
};

// user settingsと、書いた後の`config.json`の`plugin_auto_update`から、書く自動更新と固定を決める。固定できなければPinFailedを投げる。
// isFirstChoiceは、`plugin_auto_update`の値をこのloginが初めて書く（構成が最初に展開した既定）こと。
export type DecidePluginPin = (
	settings: Readonly<Record<string, unknown>>,
	pluginAutoUpdate: unknown,
	isFirstChoice: boolean,
) => Promise<{ pin: PluginPin | undefined; notice: string | undefined }>;

// Harnessforceの値以外を変える差分。何も書かずに終える。
export class ForeignChange extends Error {
	constructor(
		readonly file: string,
		readonly keys: readonly string[],
	) {
		super("would change settings other than Harnessforce's");
	}
}

// Codexの`config.toml`を読めない、または書き換えられない。
export class CodexPlanFailed extends Error {}

export type PlanDeps = {
	env: Env;
	homeDir: string;
	now: () => Date;
	context: FixedCliContext;
	choosePort: () => Promise<number | undefined>;
};

export type PlanArgs = {
	issued: IssuedValues;
	connection: string;
	choices: LoginChoices;
	// loginで決めた選択のうち、`config.json`へ足すもの。差分に含め、他のfileと一緒に書く。
	additions: Record<string, unknown>;
	decidePluginPin: DecidePluginPin;
	// `--mcp on`か`--preset`でMCP serverを選んだlogin。`/plugin`で外された`false`も`true`へ戻す。
	isMcpRequested: boolean;
	// loginした接続先のMCP serverをpluginが指すか。偽なら、MCP serverを選んでもpluginを有効にせず、user scopeのserverを足す。
	isMcpPluginServer: boolean;
	// `--dry-run`は、statusLineの修復のbackupも書かない。
	isDryRun: boolean;
};

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

// 差分の見出し。homeの下のfileは、どのOSでも`~/`と`/`の区切りで示す（Windowsのpathの区切りは`\\`）。
export const tilde = (path: string, homeDir: string) =>
	path.startsWith(`${homeDir}/`) || path.startsWith(`${homeDir}\\`)
		? `~${path.slice(homeDir.length).replaceAll("\\", "/")}`
		: path;

const originOf = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	try {
		return new URL(value).origin;
	} catch {
		return undefined;
	}
};

const harnessforceEnvOf = (settings: Table): unknown[] => {
	const env = isObject(settings.env) ? settings.env : {};
	return [env.HARNESSFORCE_URL, env.HARNESSFORCE_ENDPOINT];
};

/** Harnessforceの値を除いた前後が一致しなければ、変わる鍵を挙げて止める。どのfileも書く前に呼ぶ。 */
export function guard(file: string, before: Table, after: Table) {
	if (isDeepStrictEqual(plain(before), plain(after))) return;
	throw new ForeignChange(
		file,
		changesOf(before, after).map((change) => change.path),
	);
}

const modeOf = (path: string) =>
	stat(path).then(
		(found) => found.mode & 0o777,
		() => FILE_MODE,
	);

// 除外は「この端末から出さない」として、login済みのすべてのWorkspaceに書かれる。後からloginしたWorkspaceにも同じ除外を付ける。
// 付けなければ、除外したrepositoryを、新しくloginしたWorkspaceが割り当てていると送る。形の読めない除外には触れない
// （判定は、読めない除外をすべてのrepositoryの除外として読む）。
function withExclusionsOfOtherWorkspaces(
	device: Readonly<Table>,
	workspaceId: string,
): { exclude_repositories?: Table } {
	const excluded = device.exclude_repositories;
	if (!isObject(excluded)) return {};
	const lists = Object.values(excluded);
	if (!lists.every(Array.isArray)) return {};
	const names = lists.flat().filter((name) => typeof name === "string");
	if (names.length === 0) return {};
	return {
		exclude_repositories: { ...excluded, [workspaceId]: [...new Set(names)] },
	};
}

export async function planLogin(
	args: PlanArgs,
	loggedIn: readonly string[],
	deps: PlanDeps,
): Promise<LoginPlan> {
	const { issued, connection, choices } = args;
	const devicePath = deviceSettingsPath(deps.homeDir);
	const deviceContent = await readContent(devicePath);
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable") throw new Error("config.json");
	const files: PlannedFile[] = [];
	const userValues: KeptUserValue[] = [];
	const codex = choices.agents.has("codex")
		? await planCodex(args, device.value, deps, files, userValues).catch(
				(error: unknown) => {
					if (error instanceof ForeignChange) throw error;
					throw new CodexPlanFailed();
				},
			)
		: undefined;

	// 接続先と送信先、loginしたWorkspaceは、対象のagentによらず`config.json`へ書く（correlation.md「CLIの宛先の決め方」）。
	const nextDevice = withFormatVersion({
		...withAdditions(device.value, args.additions, LEGACY_DEFAULTS_KEY),
		[DEVICE_DESTINATION_KEYS.HARNESSFORCE_URL]: connection,
		[DEVICE_DESTINATION_KEYS.HARNESSFORCE_ENDPOINT]: issued.ingestEndpoint,
		[DEVICE_DESTINATION_KEYS.HARNESSFORCE_WORKSPACE_ID]: issued.workspaceId,
		...withExclusionsOfOtherWorkspaces(device.value, issued.workspaceId),
		[LOGGED_IN_WORKSPACES_KEY]: [
			...new Set([...loggedIn, issued.workspaceId]),
		].sort(),
		...(codex === undefined ? {} : { [FORWARD_PORT_KEY]: codex.port }),
	});
	files.unshift({
		path: devicePath,
		label: tilde(devicePath, deps.homeDir),
		content: `${JSON.stringify(nextDevice)}\n`,
		readContent: deviceContent,
		mode: FILE_MODE,
		dirMode: DIR_MODE,
		changes: changesOf(device.value, nextDevice),
	});

	const claude = choices.agents.has("claude_code")
		? await planClaudeCode(
				args,
				device.value,
				nextDevice,
				deps,
				files,
				userValues,
			)
		: undefined;
	return {
		files,
		userValues,
		codex,
		isPluginAutoUpdateOn: claude?.isPluginAutoUpdateOn ?? false,
		pinNotice: claude?.pinNotice,
		claudePin: claude?.claudePin,
		statusLineNotice: claude?.statusLineNotice,
		hasRetiredStatusLine: claude?.hasRetiredStatusLine ?? true,
		usageLimitsNotice: claude?.usageLimitsNotice,
	};
}

async function planClaudeCode(
	args: PlanArgs,
	device: Readonly<Table>,
	// このloginが書く`config.json`。
	nextDevice: Readonly<Table>,
	deps: PlanDeps,
	files: PlannedFile[],
	userValues: KeptUserValue[],
): Promise<{
	isPluginAutoUpdateOn: boolean;
	pinNotice: string | undefined;
	claudePin: PluginPin | undefined;
	statusLineNotice: string | undefined;
	hasRetiredStatusLine: boolean;
	usageLimitsNotice: string | undefined;
}> {
	const { issued, connection, choices } = args;
	const path = userSettingsPath(deps.env, deps.homeDir);
	const label = tilde(path, deps.homeDir);
	const settingsContent = await readContent(path);
	const current = await readUserSettings(path);
	if (current.kind === "invalid" || !hasWritableMarketplaces(current.settings))
		throw new Error("settings.json");
	const before = current.settings;
	const harnessforceOrigins = new Set(
		[
			connection,
			issued.ingestEndpoint,
			device[DEVICE_DESTINATION_KEYS.HARNESSFORCE_URL],
			device[DEVICE_DESTINATION_KEYS.HARNESSFORCE_ENDPOINT],
			// この仕様より前のloginは、送信先をuser settingsの`env`にだけ書いた。
			...harnessforceEnvOf(current.settings),
		]
			.map(originOf)
			.filter((origin) => origin !== undefined),
	);
	const merge: UserSettingsMerge = {
		isHarnessforceOrigin: (origin) => harnessforceOrigins.has(origin),
		isLoginHelper: recognizers(deps.context).isLoginHelper,
	};
	const repair = args.isDryRun
		? { settings: before, notice: undefined }
		: await repairRetiredStatusLine(before, path, deps.homeDir, deps.now());
	const env = {
		...loginEnv({
			connection,
			ingestEndpoint: issued.ingestEndpoint,
			workspaceId: issued.workspaceId,
		}),
		...contentEnv(issued.content, choices.sendContent),
	};
	const { otelHeadersHelper } = await loginCommands(deps.context);
	const merged = mergeUserSettings(
		repair.settings,
		env,
		otelHeadersHelper,
		merge,
		choices.mcp && args.isMcpPluginServer,
		args.isMcpRequested,
	);
	const decided = await args.decidePluginPin(
		before,
		nextDevice.plugin_auto_update,
		device.plugin_auto_update === undefined,
	);
	const { settings, isOn, isPinned } = withPluginAutoUpdate(
		merged.settings,
		decided.pin,
	);
	const statusLine = await planStatusLine(
		settings,
		path,
		args,
		nextDevice.send_usage_limits,
		deps,
		files,
	);
	const includesStatusLine =
		repair.settings !== before || statusLine.settings !== settings;
	guard(
		label,
		withoutHarnessforceSettings(before, { ...merge, includesStatusLine }),
		withoutHarnessforceSettings(statusLine.settings, {
			...merge,
			includesStatusLine,
		}),
	);
	for (const value of merged.userValues)
		userValues.push({ file: label, ...value });
	files.push({
		path,
		label,
		content: `${JSON.stringify(statusLine.settings, null, 2)}\n`,
		readContent: settingsContent,
		mode: await modeOf(path),
		changes: changesOf(before, statusLine.settings),
	});
	return {
		isPluginAutoUpdateOn: isOn,
		pinNotice: decided.notice,
		claudePin: isPinned ? decided.pin : undefined,
		statusLineNotice: repair.notice,
		hasRetiredStatusLine: hasRetiredStatusLine(settings),
		usageLimitsNotice: statusLine.notice,
	};
}

// catch-layers.md「Weekly limit」: 消費率を送る端末のstatusLineを包み、元の記録を`settings.json`より先に書く。
async function planStatusLine(
	settings: Table,
	settingsPath: string,
	args: PlanArgs,
	sendUsageLimits: unknown,
	deps: PlanDeps,
	files: PlannedFile[],
): Promise<{ settings: Table; notice: string | undefined }> {
	if (sendUsageLimits !== undefined && sendUsageLimits !== true)
		return { settings, notice: undefined };
	const recordPath = statusLineRecordPath(deps.homeDir);
	const recordContent = await readContent(recordPath);
	const record = parseStatusLineRecord(recordContent ?? undefined);
	const wrapped = wrapStatusLine({
		settings,
		settingsPath,
		record,
		fixedCommand: await fixedCommand(deps.context),
		isOurHead: recognizers(deps.context).isOurHead,
		isRequested: args.additions.send_usage_limits === true,
	});
	if (wrapped.record !== record)
		files.push({
			path: recordPath,
			label: tilde(recordPath, deps.homeDir),
			content: `${JSON.stringify(wrapped.record)}\n`,
			readContent: recordContent,
			mode: FILE_MODE,
			dirMode: DIR_MODE,
			changes: changesOf(record, wrapped.record),
		});
	return {
		// 包んだ内容が同じなら、元のobjectを返す。
		settings: isDeepStrictEqual(wrapped.settings, settings)
			? settings
			: wrapped.settings,
		notice: wrapped.isReplaced ? USAGE_LIMITS_REPLACED_LINE : undefined,
	};
}

// correlation.md「Codex」: keyもApiTokenも書かず、keyは転送口がkeychainから読む。`[otel]`を転送口へ向ける。
async function planCodex(
	args: PlanArgs,
	device: Readonly<Table>,
	deps: PlanDeps,
	files: PlannedFile[],
	userValues: KeptUserValue[],
): Promise<{ path: string; port: number }> {
	const { issued, connection, choices } = args;
	const path = codexConfigPath(deps.env, deps.homeDir);
	const label = tilde(path, deps.homeDir);
	const { codexHeads, codexHeadersHelper } = await loginCommands(deps.context);
	const previousForwardPort = forwardPortOf({
		kind: "ok",
		value: { ...device },
	});
	const port = await deps.choosePort();
	if (port === undefined) throw new Error("no free port");
	const codexContent = await readContent(path);
	const text = await readCodexConfig(path);
	const input = {
		heads: codexHeads,
		headersHelper: codexHeadersHelper,
		isOurHead: recognizers(deps.context).isOurHead,
		connection,
		ingestEndpoint: issued.ingestEndpoint,
		logUserPrompt: choices.sendContent && issued.content.isPromptsStored,
		logAgentResponses:
			choices.sendContent && issued.content.isModelAndToolsStored,
		forward: { port, caCertPath: forwardPaths(deps.homeDir).caCert },
		previousForwardPort,
		// `--dry-run`と書く前の確かめでは、発行される送信先を知らない。前のloginが書いた送信先も自分のものとして見分ける。
		previousIngestEndpoints: [
			device[DEVICE_DESTINATION_KEYS.HARNESSFORCE_ENDPOINT],
			(await readSettingsEnv(userSettingsPath(deps.env, deps.homeDir)))
				.HARNESSFORCE_ENDPOINT,
		],
		mcp: choices.mcp,
	};
	const merged = mergeCodexConfig(text, input);
	const before = parseCodexConfig(text);
	const after = parseCodexConfig(merged.text);
	guard(
		label,
		withoutHarnessforceCodex(before, input),
		withoutHarnessforceCodex(after, input),
	);
	for (const value of merged.userValues)
		userValues.push({ file: label, ...value });
	files.push({
		path,
		label,
		content: merged.text,
		readContent: codexContent,
		mode: FILE_MODE,
		changes: changesOf(plain(before) as Table, plain(after) as Table),
	});
	return { path, port };
}
