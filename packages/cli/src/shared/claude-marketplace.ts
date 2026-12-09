import type { AgentRun } from "./agent-plugins.js";
import { syncClaudeMarketplace } from "./plugin-pin.js";
import {
	type PluginPin,
	readUserSettings,
	withPluginAutoUpdate,
	writeUserSettings,
} from "./settings.js";

// client-collection-control.md「版の固定」: settingsに書いた固定を、Claude Codeが取得済みのmarketplaceの写しへその場で当てる。
// 当てられなくても、settingsの`autoUpdate`と`source.ref`は書いてあるため失敗にしない。当てられたかを返す。
export async function applyClaudeMarketplace(
	run: AgentRun,
	path: string,
	pin: PluginPin,
): Promise<boolean> {
	const synced = await syncClaudeMarketplace(
		run,
		pin.autoUpdate ? undefined : pin.ref,
	);
	// `claude`が無い端末と、tagの名前で固定した端末は、次の取得でsettingsのとおりになる。
	if (synced !== "synced") return synced !== "failed";
	// `add`が消した`autoUpdate`を書き戻す。
	const current = await readUserSettings(path);
	if (current.kind !== "ok") return false;
	const { settings } = withPluginAutoUpdate(current.settings, pin);
	await writeUserSettings(path, settings);
	return true;
}
