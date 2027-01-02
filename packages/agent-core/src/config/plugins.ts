import { join } from "node:path";
import { isToken } from "@harnessforce/semconv";
import { isObject } from "../object.js";
import {
	exists,
	type Guard,
	listDirectories,
	readJsonObjectFile,
} from "./files.js";
import {
	collectHooks,
	collectLayout,
	collectMcpServers,
	type ScopeFactory,
	type Settings,
} from "./scope.js";

// marketplaceとして扱わないorigin（claude-code.md「plugin と marketplace」）。inlineはsession限り、
// skills-dirはcacheを使わず、syncedは配置が文書化されていない。
const NON_MARKETPLACE_ORIGINS = new Set(["inline", "skills-dir", "synced"]);
// repositoryのsettingsがplugins rootの外を指せないよう、pathの区切りを含まない名前だけを受け付ける。
export const PLUGIN_ID = /^([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+)$/;
export const isPathSegment = (name: string) => name !== "." && name !== "..";
// 更新または削除で前のversionのdirectoryに書かれる印。
const ORPHANED_MARK = ".orphaned_at";

// sourcesは優先度の低い順。pluginのidごとに、最後に現れた値を採る。
function pluginIdsSetTo(
	sources: readonly Settings[],
	wanted: boolean,
): string[] {
	const merged = new Map<string, unknown>();
	for (const settings of sources) {
		const enabled = settings?.enabledPlugins;
		if (isObject(enabled))
			for (const [id, value] of Object.entries(enabled)) merged.set(id, value);
	}
	return [...merged].filter(([, value]) => value === wanted).map(([id]) => id);
}

const enabledPluginIds = (sources: readonly Settings[]) =>
	pluginIdsSetTo(sources, true);
const disabledPluginIds = (sources: readonly Settings[]) =>
	pluginIdsSetTo(sources, false);

// .orphaned_atを持たないversionのdirectoryがちょうど1つのときだけ、それを導入先とみなす。
async function liveVersion(
	pluginDir: string,
	guard: Guard,
): Promise<string | undefined> {
	const live: string[] = [];
	for (const version of await listDirectories(pluginDir, guard))
		if (!(await exists(join(pluginDir, version, ORPHANED_MARK), guard)))
			live.push(version);
	return live.length === 1 ? live[0] : undefined;
}

export async function collectPlugins(
	pluginsRoot: string,
	settingsByPrecedence: readonly Settings[],
	scope: ScopeFactory,
	guard: Guard,
): Promise<ReadonlySet<string>> {
	const collected = new Set<string>();
	for (const id of enabledPluginIds(settingsByPrecedence)) {
		const [, name, marketplace] = PLUGIN_ID.exec(id) ?? [];
		if (
			!name ||
			!marketplace ||
			!isPathSegment(name) ||
			!isPathSegment(marketplace) ||
			NON_MARKETPLACE_ORIGINS.has(marketplace)
		)
			continue;
		const pluginDir = join(pluginsRoot, "cache", marketplace, name);
		const version = await liveVersion(pluginDir, guard);
		if (version === undefined) continue;
		await collectPlugin(join(pluginDir, version), id, version, scope, guard);
		collected.add(id);
	}
	return collected;
}

async function collectPlugin(
	root: string,
	id: string,
	version: string | undefined,
	scope: ScopeFactory,
	guard: Guard,
): Promise<void> {
	const s = scope(
		"plugin",
		`${id}:`,
		version !== undefined && isToken(version, 64) ? version : undefined,
	);
	await collectLayout(s, {
		skills: join(root, "skills"),
		agents: join(root, "agents"),
		commands: join(root, "commands"),
		workflows: join(root, "workflows"),
	});
	collectHooks(
		s,
		(await readJsonObjectFile(join(root, "hooks/hooks.json"), guard))?.hooks,
	);
	collectMcpServers(
		s,
		(await readJsonObjectFile(join(root, ".mcp.json"), guard))?.mcpServers,
	);
}

const isSegment = (value: unknown): value is string =>
	typeof value === "string" &&
	/^[A-Za-z0-9._-]+$/.test(value) &&
	isPathSegment(value);

/**
 * agent-coverage.md「Claude Codeのcloud」: cloudのVMは、claude.aiのaccountに足したpluginを
 * `plugins/synced/<account>/<directory>/`に置き、`enabledPlugins`に載せない。配置はdocsに無く、実物で確かめた。
 * marketplaceの名前はdirectoryの隣の`<directory>.meta.json`にあり、端末と同じ`<name>@<marketplace>`の識別子にする。
 */
export async function collectSyncedPlugins(
	pluginsRoot: string,
	settingsByPrecedence: readonly Settings[],
	scope: ScopeFactory,
	guard: Guard,
	installed: ReadonlySet<string>,
): Promise<void> {
	const disabled = new Set(
		disabledPluginIds(settingsByPrecedence).filter((id) => PLUGIN_ID.test(id)),
	);
	const collected = new Set(installed);
	const synced = join(pluginsRoot, "synced");
	for (const account of await listDirectories(synced, guard))
		for (const directory of await listDirectories(
			join(synced, account),
			guard,
		)) {
			const root = join(synced, account, directory);
			const manifest = await readJsonObjectFile(
				join(root, ".claude-plugin/plugin.json"),
				guard,
			);
			const name = manifest?.name;
			if (!isSegment(name)) continue;
			const meta = await readJsonObjectFile(`${root}.meta.json`, guard);
			const marketplace = isSegment(meta?.marketplace_name)
				? meta.marketplace_name
				: "synced";
			const id = `${name}@${marketplace}`;
			// 同じpluginが2つあると識別子が重なり、snapshot全体を送れなくなる。
			if (
				collected.has(id) ||
				disabled.has(id) ||
				disabled.has(`${name}@synced`)
			)
				continue;
			collected.add(id);
			const version = manifest?.version;
			await collectPlugin(
				root,
				id,
				typeof version === "string" ? version : undefined,
				scope,
				guard,
			);
		}
}
