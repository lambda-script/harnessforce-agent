import { isObject } from "@harnessforce/agent-core/object";
import {
	MARKETPLACE_NAME,
	marketplacesOf,
} from "@harnessforce/agent-core/plugin-auto-update";
import type { Env } from "@harnessforce/agent-core/types";
import { parseDeviceChoices } from "../allow/choices.js";
import { tilde } from "../login/plan.js";
import { applyClaudeMarketplace } from "../shared/claude-marketplace.js";
import { changesOf, formatChanges } from "../shared/config-diff.js";
import {
	codexAddFailedLine,
	DEVICE_SETTINGS_BUSY,
} from "../shared/messages.js";
import {
	type CodexPlugin,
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
import { readDeviceSettings, updateDeviceSettings } from "./device-settings.js";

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
	if (!isOn) {
		const ref = await claudeRef(deps);
		pin = { autoUpdate: false, ref: ref.ref };
		notice = ref.isTagName ? movableTagLine(ref) : undefined;
	}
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

	if (codex?.kind === "installed") {
		const pinned = await pinCodex(
			deps.agentRun,
			isOn ? undefined : codex.version,
		);
		if (pinned.kind === "remove-failed") {
			deps.stderr(
				"`codex plugin marketplace remove harnessforce-agent` failed, so the setting was not changed\n",
			);
			return 1;
		}
		if (pinned.kind === "add-failed") {
			deps.stderr(`${codexAddFailedLine(pinned.retry)}\n`);
			return 1;
		}
	}
	let isSynced = true;
	if (claude.kind === "apply") {
		await writeUserSettings(claude.path, claude.after);
		if (claude.pin !== undefined)
			isSynced = await applyClaudeMarketplace(
				deps.agentRun,
				claude.path,
				claude.pin,
			);
	}
	const saved = await updateDeviceSettings(deps.homeDir, (current) => ({
		...current,
		plugin_auto_update: isOn,
	}));
	if (saved !== "ok") {
		deps.stderr(
			`${saved === "busy" ? DEVICE_SETTINGS_BUSY : LINES.saveFailed}\n`,
		);
		return 1;
	}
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
