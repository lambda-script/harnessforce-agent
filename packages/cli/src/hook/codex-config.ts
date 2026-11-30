import { basename, isAbsolute, join, win32 } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import {
	byCodeUnit,
	sortComponents,
} from "@harnessforce/agent-core/config/canonical";
import type { CollectResult } from "@harnessforce/agent-core/config/collect";
import {
	CollectionExpired,
	exists,
	type Guard,
	listDirectories,
	readFileIfExists,
	readJsonObjectFile,
} from "@harnessforce/agent-core/config/files";
import {
	isPathSegment,
	PLUGIN_ID,
} from "@harnessforce/agent-core/config/plugins";
import {
	collectMcpServers,
	type Scope,
	Sink,
	TooManyComponents,
} from "@harnessforce/agent-core/config/scope";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import { isToken } from "@harnessforce/semconv";

// agent-telemetry.md「構成の置き場所」: Codexのsystemの置き場所。Windowsは`ProgramData`が絶対pathの場合だけ。
export function codexManagedDirFor(
	platform: NodeJS.Platform,
	env: Env,
): string | undefined {
	if (platform !== "win32") return "/etc/codex";
	const programData = env.ProgramData;
	return programData && win32.isAbsolute(programData)
		? win32.join(programData, "OpenAI", "Codex")
		: undefined;
}

export type CodexCollectOptions = {
	projectRoot: string;
	homeDir: string;
	// Codexのsystemの置き場所（macOSとLinuxは`/etc/codex`）。無い端末ではundefined。
	managedDir: string | undefined;
	env: Env;
	isExpired: () => boolean;
};

type Table = Record<string, unknown>;

// agent-telemetry.md「hook、MCP」のCodexのhookのevent名。`[hooks]`の他の鍵（`managed_dir`など）はhookではない。
const HOOK_EVENTS = new Set([
	"PreToolUse",
	"PermissionRequest",
	"PostToolUse",
	"PreCompact",
	"PostCompact",
	"UserPromptSubmit",
	"SubagentStop",
	"Stop",
	"Interrupt",
	"SessionStart",
	"SubagentStart",
	"SessionEnd",
]);
const PERMISSION_KEYS = [
	"approval_policy",
	"sandbox_mode",
	"sandbox_workspace_write",
	"default_permissions",
	"permissions",
] as const;
// agent-telemetry.md「pluginとskill」: manifestを探す順。
const MANIFESTS = [
	"plugin.json",
	".codex-plugin/plugin.json",
	".claude-plugin/plugin.json",
	".cursor-plugin/plugin.json",
];

// 日時はtoml-patchがDateの派生で返し、`toISOString`が元のTOMLの表記を返す。TOMLは日付と時刻の区切りの空白と小文字の`t`、`z`を
// 許すため、RFC 3339の`T`と`Z`へ揃える。日付だけ、時刻だけの値は変えない。
function tomlDateTime(text: string): string {
	if (!/^\d{4}-\d{2}-\d{2}[Tt ]/.test(text)) return text;
	return `${text.slice(0, 10)}T${text.slice(11).replace(/z$/, "Z")}`;
}

// correlation.md「Codexの構成の収集」: JSONで表せないTOMLの値は文字列にする。
function tomlToJson(value: unknown): unknown {
	if (typeof value === "bigint") return value.toString();
	if (typeof value === "number") {
		if (Number.isFinite(value)) return value;
		if (Number.isNaN(value)) return "nan";
		return value > 0 ? "inf" : "-inf";
	}
	if (value instanceof Date) return tomlDateTime(value.toISOString());
	if (Array.isArray(value)) return value.map(tomlToJson);
	if (isObject(value))
		return Object.fromEntries(
			Object.entries(value).map(([key, v]) => [key, tomlToJson(v)]),
		);
	return value;
}

async function readToml(
	path: string,
	guard: Guard,
): Promise<Table | undefined> {
	const content = await readFileIfExists(path, guard);
	if (!content) return undefined;
	try {
		const value = tomlToJson(parse(content.toString("utf8")));
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

const tableAt = (value: Table | undefined, key: string): Table | undefined => {
	const found = value?.[key];
	return isObject(found) ? found : undefined;
};

function collectHookEvents(s: Scope, prefix: string, hooks: unknown): void {
	if (!isObject(hooks)) return;
	for (const [event, value] of Object.entries(hooks))
		if (HOOK_EVENTS.has(event)) s.addValue("hook", `${prefix}${event}`, value);
}

// correlation.md「Codexの構成の収集」: `http_headers`の値はheaderそのもの、`oauth`は`client_secret`を持ちうる。
function withoutCodexSecrets(servers: unknown): Table {
	const result: Table = {};
	if (!isObject(servers)) return result;
	for (const [name, value] of Object.entries(servers)) {
		if (!isObject(value)) continue;
		const { http_headers: headers, oauth: _oauth, ...rest } = value;
		result[name] = isObject(headers)
			? { ...rest, http_headers: Object.keys(headers).sort(byCodeUnit) }
			: rest;
	}
	return result;
}

function collectToml(s: Scope, toml: Table | undefined): void {
	if (!toml) return;
	collectHookEvents(s, "config.toml:", toml.hooks);
	const permissions = Object.fromEntries(
		PERMISSION_KEYS.filter((key) => key in toml).map((key) => [key, toml[key]]),
	);
	if (Object.keys(permissions).length > 0)
		s.addValue("permissions", "config.toml:permissions", permissions);
	if (typeof toml.model === "string")
		s.addValue("model", toml.model, toml.model);
	collectMcpServers(s, withoutCodexSecrets(toml.mcp_servers));
}

async function collectHooksJson(s: Scope, path: string): Promise<void> {
	collectHookEvents(
		s,
		"hooks.json:",
		(await readJsonObjectFile(path, s.guard))?.hooks,
	);
}

// 同じ名前は先に渡した置き場所のskillを採る。
async function collectSkills(s: Scope, dirs: readonly string[]): Promise<void> {
	const seen = new Set<string>();
	for (const dir of dirs)
		for (const name of await listDirectories(dir, s.guard)) {
			if (seen.has(name)) continue;
			seen.add(name);
			await s.addFile("skill", name, join(dir, name, "SKILL.md"));
		}
}

// globalは空白だけのAGENTS.override.mdを飛ばし、projectは存在するAGENTS.override.mdを採る（agent-telemetry.md「構成の置き場所」）。
async function collectAgentsFile(
	s: Scope,
	dir: string,
	skipBlankOverride: boolean,
): Promise<void> {
	const override = join(dir, "AGENTS.override.md");
	const content = await readFileIfExists(override, s.guard);
	const useOverride =
		content !== undefined &&
		(!skipBlankOverride || content.toString("utf8").trim() !== "");
	if (useOverride) await s.addFile("rule", "AGENTS.override.md", override);
	else await s.addFile("rule", "AGENTS.md", join(dir, "AGENTS.md"));
}

function trustLevel(user: Table | undefined, projectRoot: string) {
	const level = tableAt(tableAt(user, "projects"), projectRoot)?.trust_level;
	return typeof level === "string" ? level : undefined;
}

// manifestのpathはpluginのdirectoryの中だけを指せる。`..`を含むpathは、正規化すると中に戻る場合も受け付けない。
function insidePlugin(root: string, value: unknown): string | undefined {
	if (typeof value !== "string" || isAbsolute(value) || win32.isAbsolute(value))
		return undefined;
	if (value.split(/[/\\]/).includes("..")) return undefined;
	return join(root, value);
}

// manifestに鍵が無ければ既定のpath、あればその値のpath（不正な値ならundefined）。
const declaredPath = (
	root: string,
	manifest: Table | undefined,
	key: string,
	fallback: string,
) => insidePlugin(root, manifest && key in manifest ? manifest[key] : fallback);

async function collectPluginSkills(
	s: Scope,
	root: string,
	manifest: Table | undefined,
): Promise<void> {
	const declared =
		manifest && "skills" in manifest ? manifest.skills : "skills";
	const values = Array.isArray(declared) ? declared : [declared];
	const dirs = values.map((value) => insidePlugin(root, value));
	// 1つでも不正な値があれば、その種類のcomponentを集めない（correlation.md「Codexの構成の収集」）。
	if (dirs.some((dir) => dir === undefined)) return;
	for (const dir of dirs as string[]) {
		const own = join(dir, "SKILL.md");
		if (await exists(own, s.guard))
			await s.addFile("skill", basename(dir), own);
		else await collectSkills(s, [dir]);
	}
}

async function pluginVersion(
	pluginDir: string,
	guard: Guard,
): Promise<string | undefined> {
	const versions = await listDirectories(pluginDir, guard);
	if (versions.includes("local")) return "local";
	return versions.length === 1 ? versions[0] : undefined;
}

async function readManifest(
	root: string,
	guard: Guard,
): Promise<Table | undefined | "invalid"> {
	for (const path of MANIFESTS) {
		const file = join(root, path);
		if (!(await exists(file, guard))) continue;
		return (await readJsonObjectFile(file, guard)) ?? "invalid";
	}
	return undefined;
}

async function collectPlugin(
	sink: Sink,
	pluginsRoot: string,
	id: string,
	guard: Guard,
): Promise<void> {
	const [, name, marketplace] = PLUGIN_ID.exec(id) ?? [];
	if (
		!name ||
		!marketplace ||
		!isPathSegment(name) ||
		!isPathSegment(marketplace)
	)
		return;
	const pluginDir = join(pluginsRoot, "cache", marketplace, name);
	const version = await pluginVersion(pluginDir, guard);
	if (version === undefined) return;
	const root = join(pluginDir, version);
	const manifest = await readManifest(root, guard);
	if (manifest === "invalid") return;
	const s = sink.scope(
		"plugin",
		`${id}:`,
		isToken(version, 64) ? version : undefined,
	);
	await collectPluginSkills(s, root, manifest);
	const hooksFile = declaredPath(root, manifest, "hooks", "hooks/hooks.json");
	if (hooksFile)
		collectHookEvents(
			s,
			"",
			(await readJsonObjectFile(hooksFile, guard))?.hooks,
		);
	const mcpFile = declaredPath(root, manifest, "mcpServers", ".mcp.json");
	if (mcpFile)
		collectMcpServers(
			s,
			withoutCodexSecrets(
				(await readJsonObjectFile(mcpFile, guard))?.mcpServers,
			),
		);
}

// 有効なpluginのid。Codexの層の優先の順（低い順）に重ね、idごとに最後の値を採る。
function enabledPlugins(tables: readonly (Table | undefined)[]): string[] {
	const merged = new Map<string, unknown>();
	for (const table of tables)
		for (const [id, value] of Object.entries(tableAt(table, "plugins") ?? {}))
			merged.set(id, value);
	return [...merged]
		.filter(([, value]) => isObject(value) && value.enabled !== false)
		.map(([id]) => id);
}

function userDirOf(options: CodexCollectOptions): string | undefined {
	const value = options.env.CODEX_HOME;
	if (!value) return join(options.homeDir, ".codex");
	return isAbsolute(value) ? value : undefined;
}

async function collectAll(
	options: CodexCollectOptions,
	sink: Sink,
	guard: Guard,
): Promise<void> {
	const { projectRoot, homeDir, managedDir } = options;
	const userDir = userDirOf(options);
	const user = sink.scope("user");
	const repository = sink.scope("repository");
	const managed = sink.scope("managed");

	const userToml = userDir
		? await readToml(join(userDir, "config.toml"), guard)
		: undefined;
	const level = trustLevel(userToml, projectRoot);
	const trusted = level === "trusted";

	const systemToml = managedDir
		? await readToml(join(managedDir, "config.toml"), guard)
		: undefined;
	const managedConfigToml = managedDir
		? await readToml(join(managedDir, "managed_config.toml"), guard)
		: undefined;
	if (managedDir) {
		// hashのためだけの併合（correlation.md「Codexの構成の収集」のmanagedの併合）。
		collectToml(
			managed,
			systemToml || managedConfigToml
				? { ...systemToml, ...managedConfigToml }
				: undefined,
		);
		collectHookEvents(
			managed,
			"requirements.toml:",
			(await readToml(join(managedDir, "requirements.toml"), guard))?.hooks,
		);
		await collectHooksJson(managed, join(managedDir, "hooks.json"));
		await collectSkills(managed, [join(managedDir, "skills")]);
	}

	if (userDir) {
		await collectAgentsFile(user, userDir, true);
		collectToml(user, userToml);
		await collectHooksJson(user, join(userDir, "hooks.json"));
		await collectSkills(user, [
			join(homeDir, ".agents", "skills"),
			join(userDir, "skills"),
		]);
	}

	if (level !== "untrusted")
		await collectAgentsFile(repository, projectRoot, false);
	await collectSkills(repository, [
		join(projectRoot, ".agents", "skills"),
		join(projectRoot, ".codex", "skills"),
	]);
	const repositoryToml = trusted
		? await readToml(join(projectRoot, ".codex", "config.toml"), guard)
		: undefined;
	if (trusted) {
		collectToml(repository, repositoryToml);
		await collectHooksJson(
			repository,
			join(projectRoot, ".codex", "hooks.json"),
		);
	}

	if (userDir)
		// Codexの層の優先の順: systemのconfig.toml、user、project、legacyのmanaged_config.toml。
		for (const id of enabledPlugins([
			systemToml,
			userToml,
			repositoryToml,
			managedConfigToml,
		]))
			await collectPlugin(sink, join(userDir, "plugins"), id, guard);
}

// correlation.md「Codexの構成の収集」。上限時間、件数、重複の扱いは「構成の収集」と同じ。
export async function collectCodexConfig(
	options: CodexCollectOptions,
): Promise<CollectResult> {
	const guard: Guard = () => {
		if (options.isExpired()) throw new CollectionExpired();
	};
	const sink = new Sink(guard);
	try {
		await collectAll(options, sink, guard);
		guard();
	} catch (error) {
		if (error instanceof CollectionExpired)
			return { kind: "skipped", reason: "timeout" };
		if (error instanceof TooManyComponents)
			return { kind: "skipped", reason: "too many components" };
		throw error;
	}
	if (sink.hasDuplicates())
		return { kind: "skipped", reason: "duplicate identifier" };
	return { kind: "collected", components: sortComponents(sink.components) };
}
