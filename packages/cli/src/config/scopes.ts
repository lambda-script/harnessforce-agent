import { join, resolve } from "node:path";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import { isObject } from "@harnessforce/agent-core/object";
import { sessionContextLevelOf } from "@harnessforce/agent-core/session-context";
import type { Env } from "@harnessforce/agent-core/types";
import type { SessionAgent } from "../allow/choices.js";
import { codexHomeOf } from "../shared/codex-config.js";
import { type DeviceSettings, readDeviceSettings } from "./device-settings.js";
import { PRESETS, type PresetName } from "./presets.js";

// client-collection-control.md「config directoryごとの設定」: `config.json`の`scopes`は、agentのconfig directoryの絶対pathごとに、
// 端末の設定を狭める値を持つ。scopeは端末の設定を狭めるだけで、広げない。config directoryはprocessの環境変数が選ぶため、
// repositoryのsettingsも選べる。狭めるだけなら、repositoryがどのscopeを選んでも端末の設定より広くは送れない。

export const SCOPES_KEY = "scopes";

/** `harnessforce login --config-dir`が記録するscope。構成を渡さなければ何も狭めない。 */
export function scopeOfPreset(
	name: PresetName | undefined,
): Record<string, unknown> {
	if (name === undefined) return {};
	const { version, values, firstChoice } = PRESETS[name];
	return {
		preset: name,
		preset_version: version,
		send_content: values.send_content,
		send_recordings: values.send_recordings,
		session_context: values.session_context,
		require_link: firstChoice.require_link,
		omit_config_and_usage: firstChoice.omit_config_and_usage,
	};
}

/** agentが使うconfig directory。Codexは`CODEX_HOME`、Claude Codeは`CLAUDE_CONFIG_DIR`。絶対pathでなければ既定の場所。 */
export function configDirOf(
	agent: SessionAgent,
	env: Env,
	homeDir: string,
): string {
	// `login --config-dir`と同じく、末尾の`/`や`..`を除いた形をscopeの鍵にする。
	return resolve(
		agent === "codex"
			? codexHomeOf(env, homeDir)
			: (absoluteEnv(env.CLAUDE_CONFIG_DIR) ?? join(homeDir, ".claude")),
	);
}

const CONTEXT_ORDER = ["none", "minimal", "full"] as const;

// scopeが狭めるのは送るかを決める鍵だけで、宛先や同意（`include_projects`、`links`）は端末の設定に従う。
// 真偽値でない、読めない値は送らない側として読む。
function narrow(
	device: Readonly<Record<string, unknown>>,
	scope: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const value: Record<string, unknown> = { ...device };
	if ("send_content" in scope && scope.send_content !== true)
		value.send_content = false;
	if ("send_recordings" in scope && scope.send_recordings !== true)
		value.send_recordings = false;
	for (const key of ["require_link", "omit_config_and_usage"] as const)
		if (key in scope && scope[key] !== false) value[key] = true;
	if ("session_context" in scope) {
		const levels = [device.session_context, scope.session_context].map(
			(level) => CONTEXT_ORDER.indexOf(sessionContextLevelOf(level)),
		);
		value.session_context = CONTEXT_ORDER[Math.min(...levels)];
	}
	return value;
}

/**
 * config directoryのscopeで狭めた端末の設定。scopeの無いdirectoryは端末の設定のまま。`scopes`かそのdirectoryの値が
 * objectでなければ、何を狭めるかを読めないため、読めない設定（何も送らない）とする。
 */
export function scopedDeviceSettings(
	settings: DeviceSettings,
	configDir: string,
): DeviceSettings {
	if (settings.kind === "unreadable") return settings;
	const scopes = settings.value[SCOPES_KEY];
	if (scopes === undefined) return settings;
	if (!isObject(scopes)) return { kind: "unreadable" };
	if (!Object.hasOwn(scopes, configDir)) return settings;
	const scope = scopes[configDir];
	return isObject(scope)
		? { kind: "ok", value: narrow(settings.value, scope) }
		: { kind: "unreadable" };
}

/** `readSendContent`と同じ読み方で、scopeで狭めた本文の送信の設定を読む。 */
export function sendContentOf(
	settings: DeviceSettings,
): boolean | "unreadable" {
	if (settings.kind === "unreadable") return "unreadable";
	if (!("send_content" in settings.value)) return true;
	const sendContent = settings.value.send_content;
	return typeof sendContent === "boolean" ? sendContent : "unreadable";
}

/** agentのconfig directoryのscopeで狭めた端末の設定を読む。envはagentのprocessから受け継いだ環境変数。 */
export async function readScopedSettings(
	homeDir: string,
	agent: SessionAgent,
	env: Env,
): Promise<DeviceSettings> {
	return scopedDeviceSettings(
		await readDeviceSettings(homeDir),
		configDirOf(agent, env, homeDir),
	);
}
