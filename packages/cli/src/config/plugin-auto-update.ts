import { isObject } from "@harnessforce/agent-core/object";
import {
	MARKETPLACE_NAME,
	marketplacesOf,
} from "@harnessforce/agent-core/plugin-auto-update";
import type { Env } from "@harnessforce/agent-core/types";
import { parseDeviceChoices } from "../allow/choices.js";
import { writeJsonFile } from "../insights/store.js";
import { tilde } from "../login/plan.js";
import { applyClaudeMarketplace } from "../shared/claude-marketplace.js";
import { changesOf, formatChanges } from "../shared/config-diff.js";
import {
	codexAddFailedLine,
	DEVICE_SETTINGS_BUSY,
} from "../shared/messages.js";
import {
	type CodexPlugin,
	checkCodexPin,
	claudeRef,
	codexPlugin,
	movableTagLine,
	type PinDeps,
	PinFailed,
	pinCodex,
} from "../shared/plugin-pin.js";
import {
	type PluginPin,
	readUserSettings,
	userSettingsPath,
	withPluginAutoUpdate,
	writeUserSettings,
} from "../shared/settings.js";
import {
	deviceSettingsPath,
	readDeviceSettings,
	withDeviceSettingsLock,
	withFormatVersion,
} from "./device-settings.js";

// client-collection-control.md「端末の選択」: `harnessforce config set plugin-auto-update on|off`は、`plugin_auto_update`を書き、
// その場でagentの設定へ当てる。値が前と同じでも当てる。

export type PluginAutoUpdateArgs =
	| { kind: "get" }
	| { kind: "set"; isOn: boolean };

export function parsePluginAutoUpdateArgs(
	args: readonly string[],
): PluginAutoUpdateArgs | undefined {
	const [action, name, value, ...rest] = args;
	if (name !== "plugin-auto-update" || rest.length > 0) return undefined;
	if (action === "get" && value === undefined) return { kind: "get" };
	return action === "set" && (value === "on" || value === "off")
		? { kind: "set", isOn: value === "on" }
		: undefined;
}

export type PluginAutoUpdateDeps = PinDeps & {
	env: Env;
	homeDir: string;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

const LINES = {
	deviceUnreadable:
		"Cannot read the device settings (`~/.harnessforce/config.json`), so the setting was not changed",
	settingsUnreadable:
		"Cannot read the Claude Code user settings, so the setting was not changed",
	codexFailed:
		"`codex plugin list` failed, so the setting was not changed. Run it to see why",
	saveFailed: "Could not save the device settings",
	claudeNotChosen:
		"Not applied to Claude Code, which is not a chosen agent on this machine",
	claudeNoEntry:
		"Not applied to Claude Code yet: `harnessforce login` has not registered the Harnessforce marketplace. The next `harnessforce login` applies it",
	claudeNotSynced:
		"Wrote the Claude Code settings, but could not apply them to the copy of the Harnessforce marketplace Claude Code has. Run `harnessforce config set plugin-auto-update` again",
	settingsChanged:
		"The Claude Code settings changed while harnessforce config was running, so nothing was changed. Run it again",
	settingsWriteFailed:
		"Could not write the Claude Code settings, so nothing was changed",
	codexRemoveFailed:
		"`codex plugin marketplace remove harnessforce-agent` failed, so the setting was not changed",
	codexNotChosen:
		"Not applied to Codex, which is not a chosen agent on this machine",
	codexMissing:
		"Not applied to Codex: the `codex` command is not found. The install command `harnessforce login` shows applies it",
	codexAbsent:
		"Not applied to Codex: the Harnessforce plugin is not installed. The install command `harnessforce login` shows applies it",
} as const;

const onOff = (isOn: boolean) => (isOn ? "on" : "off");

async function get(deps: PluginAutoUpdateDeps): Promise<number> {
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable") {
		deps.stderr(`${LINES.deviceUnreadable}\n`);
		return 1;
	}
	// 既定は固定しない（client-collection-control.md「構成によらない選択」）。
	deps.stdout(`${onOff(device.value.plugin_auto_update !== false)}\n`);
	return 0;
}

type ClaudeTarget =
	| { kind: "skip"; line: string }
	| {
			kind: "apply";
			path: string;
			before: Record<string, unknown>;
			after: Record<string, unknown>;
			// Harnessforceのsourceへ書いた固定。Claude Codeの写しへ当てる。
			pin: PluginPin | undefined;
			notice: string | undefined;
	  };

async function planClaude(
	isOn: boolean,
	isChosen: boolean,
	deps: PluginAutoUpdateDeps,
): Promise<ClaudeTarget> {
	if (!isChosen) return { kind: "skip", line: LINES.claudeNotChosen };
	const path = userSettingsPath(deps.env, deps.homeDir);
	const current = await readUserSettings(path);
	if (current.kind === "invalid") throw new PinFailed(LINES.settingsUnreadable);
	const entry = marketplacesOf(current.settings)?.[MARKETPLACE_NAME];
	if (!isObject(entry)) return { kind: "skip", line: LINES.claudeNoEntry };
	let pin: PluginPin = { autoUpdate: true };
	let notice: string | undefined;
	// 利用者が別のsourceへ向けたentryは`autoUpdate`だけを変えるため、固定する版を問い合わせない。
	const isHarnessforce = withPluginAutoUpdate(current.settings, pin).isPinned;
	if (!isOn && isHarnessforce) {
		const ref = await claudeRef(deps);
		pin = { autoUpdate: false, ref: ref.ref };
		notice = ref.isTagName ? movableTagLine(ref) : undefined;
	}
	// 別のsourceのentryでは`ref`を書かないため、`off`の値の`ref`は使われない。
	if (!isOn && !isHarnessforce) pin = { autoUpdate: false, ref: "" };
	const { settings, isPinned } = withPluginAutoUpdate(current.settings, pin);
	return {
		kind: "apply",
		path,
		before: current.settings,
		after: settings,
		pin: isPinned ? pin : undefined,
		notice,
	};
}

const codexSkipLine = (plugin: CodexPlugin): string | undefined => {
	if (plugin.kind === "no-agent") return LINES.codexMissing;
	if (plugin.kind === "absent") return LINES.codexAbsent;
	return undefined;
};

// 成功なら"ok"、失敗ならstderrへ出す1行を返す。呼び出し側が`config.json`のlockを持つ。
async function applyAll(
	isOn: boolean,
	claude: ClaudeTarget,
	codex: CodexPlugin | undefined,
	deps: PluginAutoUpdateDeps,
): Promise<"ok" | string> {
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable") return LINES.deviceUnreadable;
	if (claude.kind === "apply") {
		// 読んでから今までの間に、Claude Codeか利用者がsettingsを変えていれば、その変更を上書きしない。
		const now = await readUserSettings(claude.path);
		if (
			now.kind === "invalid" ||
			JSON.stringify(now.settings) !== JSON.stringify(claude.before)
		)
			return LINES.settingsChanged;
		try {
			await writeUserSettings(claude.path, claude.after);
		} catch {
			return LINES.settingsWriteFailed;
		}
	}
	const restoreClaude = async () => {
		if (claude.kind === "apply")
			await writeUserSettings(claude.path, claude.before).catch(() => {});
	};
	try {
		await writeJsonFile(
			deviceSettingsPath(deps.homeDir),
			withFormatVersion({ ...device.value, plugin_auto_update: isOn }),
		);
	} catch {
		await restoreClaude();
		return LINES.saveFailed;
	}
	if (codex?.kind !== "installed") return "ok";
	const pinned = await pinCodex(
		deps.agentRun,
		isOn ? undefined : codex.version,
	);
	if (pinned.kind === "ok") return "ok";
	await restoreClaude();
	await writeJsonFile(
		deviceSettingsPath(deps.homeDir),
		withFormatVersion(device.value),
	).catch(() => {});
	return pinned.kind === "remove-failed"
		? LINES.codexRemoveFailed
		: codexAddFailedLine(pinned.retry);
}

async function set(isOn: boolean, deps: PluginAutoUpdateDeps): Promise<number> {
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable") {
		deps.stderr(`${LINES.deviceUnreadable}\n`);
		return 1;
	}
	const { agents } = parseDeviceChoices(device);
	const codex = agents.has("codex")
		? await codexPlugin(deps.agentRun)
		: undefined;
	if (codex?.kind === "unreadable") {
		deps.stderr(`${LINES.codexFailed}\n`);
		return 1;
	}
	// 書く前に、当てる値をすべて決める。決められなければ、どれも変えずに終える。
	let claude: ClaudeTarget;
	try {
		if (codex?.kind === "installed" && !isOn)
			await checkCodexPin(deps.lookupFetch, codex.version);
		claude = await planClaude(isOn, agents.has("claude_code"), deps);
	} catch (error) {
		if (!(error instanceof PinFailed)) throw error;
		deps.stderr(`${error.line}\n`);
		return 1;
	}
	if (claude.kind === "apply") {
		const diff = formatChanges(
			tilde(claude.path, deps.homeDir),
			changesOf(claude.before, claude.after),
		);
		if (diff.length > 0) deps.stderr(`${diff.join("\n")}\n`);
	}

	// 手元の2つのfileを書いてから、外のcommandで戻しにくいCodexを最後に付け直す。Codexが失敗したら、2つのfileを前の内容へ戻す。
	const applied = await withDeviceSettingsLock(deps.homeDir, () =>
		applyAll(isOn, claude, codex, deps),
	);
	if (applied !== "ok") {
		deps.stderr(`${applied === "busy" ? DEVICE_SETTINGS_BUSY : applied}\n`);
		return 1;
	}
	let isSynced = true;
	if (claude.kind === "apply" && claude.pin !== undefined)
		isSynced = await applyClaudeMarketplace(
			deps.agentRun,
			claude.path,
			claude.pin,
		);
	const skipped = [
		...(claude.kind === "skip" ? [claude.line] : []),
		...(claude.kind === "apply" && claude.notice ? [claude.notice] : []),
		...(isSynced ? [] : [LINES.claudeNotSynced]),
		...(codex === undefined
			? [LINES.codexNotChosen]
			: [codexSkipLine(codex)].filter((line) => line !== undefined)),
	];
	deps.stdout(
		`${[`plugin-auto-update is ${onOff(isOn)}`, ...skipped].join("\n")}\n`,
	);
	return 0;
}

export function pluginAutoUpdateCommand(
	args: PluginAutoUpdateArgs,
	deps: PluginAutoUpdateDeps,
): Promise<number> {
	return args.kind === "get" ? get(deps) : set(args.isOn, deps);
}
