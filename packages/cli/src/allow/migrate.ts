import { withLegacyMcpPlugin } from "@harnessforce/agent-core/mcp-plugin";
import type { Env } from "@harnessforce/agent-core/types";
import {
	readDeviceSettings,
	updateDeviceSettings,
} from "../config/device-settings.js";
import { readSettingsEnv } from "../destinations.js";
import {
	codexConfigPath,
	readExistingCodexConfig,
	withoutHarnessforce,
} from "../shared/codex-config.js";
import {
	readUserSettings,
	userSettingsPath,
	writeUserSettings,
} from "../shared/settings.js";
import { type Agent, LEGACY_DEFAULTS_KEY } from "./choices.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前の`harnessforce login`をした端末の`config.json`を、
// 新しいCLIの最初の実行で今の形へ移す。利用者が選んだ値は変えず、選んでいない鍵に従来の送信と同じ値を
// 「この仕様より前の既定」として書く。更新だけで送るものを変えないためである。

const hasFormatVersion = (value: Readonly<Record<string, unknown>>) =>
	Number.isInteger(value.format_version);

// 以前のloginがCodexの`config.toml`へ書いた項目（`[otel]`とhook）が残っているか。
async function hasCodexLogin(env: Env, homeDir: string): Promise<boolean> {
	try {
		const text = await readExistingCodexConfig(codexConfigPath(env, homeDir));
		return text !== undefined && withoutHarnessforce(text, () => true) !== text;
	} catch {
		return false;
	}
}

/**
 * 以前のloginの痕跡は、user settingsの`env`の`HARNESSFORCE_WORKSPACE_ID`で確かめる（以前のloginは必ず書いた）。
 * keychainは読まない。どのcommandの最初の実行でも、解錠の確認で待たせないためである。痕跡の無い端末には何も書かず、
 * `harnessforce login`が形の版を書く。
 */
export async function migrateDeviceSettings(
	env: Env,
	homeDir: string,
): Promise<void> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable" || hasFormatVersion(settings.value))
		return;
	const { HARNESSFORCE_WORKSPACE_ID: workspaceId } = await readSettingsEnv(
		userSettingsPath(env, homeDir),
	);
	if (!workspaceId) return;
	const agents: Agent[] = [
		"claude_code",
		...((await hasCodexLogin(env, homeDir)) ? (["codex"] as const) : []),
	];
	const defaults: Record<string, unknown> = {
		send_content: true,
		agents,
		include_projects: { [workspaceId]: "all" },
		require_link: false,
		omit_config_and_usage: false,
		// 以前のloginは、using-harnessforceの全文を注入し、MCP serverを書いていた。
		session_context: "full",
		mcp: true,
	};
	let isMigrated = false;
	const saved = await updateDeviceSettings(homeDir, (current) => {
		// 読んでから書くまでの間に、他のprocessが移し終えた。
		if (hasFormatVersion(current)) return undefined;
		isMigrated = true;
		const added = Object.keys(defaults).filter(
			(key) => !Object.hasOwn(current, key),
		);
		return {
			...current,
			...Object.fromEntries(added.map((key) => [key, defaults[key]])),
			[LEGACY_DEFAULTS_KEY]: added,
		};
	});
	if (saved === "ok" && isMigrated) await enableMcpPlugin(env, homeDir);
}

// 分かれたMCP serverのpluginを、loginの再実行を待たずに有効にする。移した回だけ行い、利用者が後で外したpluginを戻さない。
async function enableMcpPlugin(env: Env, homeDir: string): Promise<void> {
	const path = userSettingsPath(env, homeDir);
	const current = await readUserSettings(path);
	if (current.kind !== "ok") return;
	const next = withLegacyMcpPlugin(current.settings);
	if (next !== undefined) await writeUserSettings(path, next);
}
