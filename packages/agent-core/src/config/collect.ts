import { join } from "node:path";
import { isClaudeCodeCloud } from "../cloud.js";
import { isObject } from "../object.js";
import type { Env } from "../types.js";
import { byCodeUnit, sortComponents } from "./canonical.js";
import type { ConfigComponent } from "./component.js";
import {
	CollectionExpired,
	type Guard,
	listFiles,
	readJsonObjectFile,
} from "./files.js";
import { collectPlugins, collectSyncedPlugins } from "./plugins.js";
import {
	absoluteEnv,
	collectHooks,
	collectLayout,
	collectMcpServers,
	collectRules,
	type Scope,
	type ScopeFactory,
	type Settings,
	Sink,
	TooManyComponents,
} from "./scope.js";

export type CollectOptions = {
	projectRoot: string;
	homeDir: string;
	managedDir: string;
	env: Env;
	// 上限時間（COLLECT_BUDGET_MS）を過ぎたらtrue。
	isExpired: () => boolean;
};
// correlation.md「構成の収集」: 収集の開始からの上限時間。hookとharnessforce runで同じ値を使う。
export const COLLECT_BUDGET_MS = 1000;

export type CollectResult =
	| { kind: "collected"; components: ConfigComponent[] }
	| {
			kind: "skipped";
			reason: "timeout" | "too many components" | "duplicate identifier";
	  };

// hashを決めるためだけの併合。Claude Codeが値を併合する規則は再現しない（correlation.md「構成の収集」）。
async function readManagedSettings(
	managedDir: string,
	guard: Guard,
): Promise<Settings> {
	let merged = await readJsonObjectFile(
		join(managedDir, "managed-settings.json"),
		guard,
	);
	const dropInDir = join(managedDir, "managed-settings.d");
	const dropIns = (await listFiles(dropInDir, ".json", false, guard)).sort(
		byCodeUnit,
	);
	for (const name of dropIns) {
		const dropIn = await readJsonObjectFile(join(dropInDir, name), guard);
		if (dropIn) merged = { ...merged, ...dropIn };
	}
	return merged;
}

function collectSettings(s: Scope, settings: Settings): void {
	if (!settings) return;
	const { hooks, permissions, model } = settings;
	collectHooks(s, hooks);
	if (isObject(permissions))
		s.addValue("permissions", "permissions", permissions);
	if (typeof model === "string") s.addValue("model", model, model);
}

const objectAt = (value: Settings, key: string) => {
	const found = value?.[key];
	return isObject(found) ? found : {};
};

// 収集元のdirectory。CLAUDE_CONFIG_DIRがあればuserのsettings、plugin、workflowの基点になる。
type Locations = {
	projectRoot: string;
	managedDir: string;
	homeDir: string;
	user: string;
	configDir: string | undefined;
	config: string;
	project: string;
};

type Scopes = Record<"managed" | "user" | "repository" | "local", Scope>;

type AllSettings = Record<keyof Scopes, Settings>;

function locationsOf(options: CollectOptions): Locations {
	const { projectRoot, managedDir, homeDir } = options;
	const user = join(homeDir, ".claude");
	const configDir = absoluteEnv(options.env.CLAUDE_CONFIG_DIR);
	return {
		projectRoot,
		managedDir,
		homeDir,
		user,
		configDir,
		config: configDir ?? user,
		project: join(projectRoot, ".claude"),
	};
}

// CLAUDE.md、rule、skill、agent、command、workflowのfile。
async function collectFiles(at: Locations, s: Scopes): Promise<void> {
	const { projectRoot, managedDir, user, project } = at;
	await collectRules(s.managed, managedDir, ["CLAUDE.md"]);
	await collectLayout(s.managed, {
		skills: join(managedDir, ".claude/skills"),
	});
	// CLAUDE_CONFIG_DIRが移すと文書化されているのはsettings、plugin、workflowだけ。それ以外のuserのfileは場所が分からないため集めない。
	if (!at.configDir) {
		await collectRules(s.user, user, ["CLAUDE.md"], join(user, "rules"));
		await collectLayout(s.user, {
			skills: join(user, "skills"),
			agents: join(user, "agents"),
			commands: join(user, "commands"),
		});
	}
	await collectLayout(s.user, { workflows: join(at.config, "workflows") });
	await collectRules(
		s.repository,
		projectRoot,
		["CLAUDE.md", ".claude/CLAUDE.md"],
		join(project, "rules"),
	);
	await collectLayout(s.repository, {
		skills: join(project, "skills"),
		agents: join(project, "agents"),
		commands: join(project, "commands"),
		workflows: join(project, "workflows"),
	});
	await collectRules(s.local, projectRoot, ["CLAUDE.local.md"]);
}

async function readAllSettings(
	at: Locations,
	guard: Guard,
): Promise<AllSettings> {
	return {
		managed: await readManagedSettings(at.managedDir, guard),
		user: await readJsonObjectFile(join(at.config, "settings.json"), guard),
		repository: await readJsonObjectFile(
			join(at.project, "settings.json"),
			guard,
		),
		local: await readJsonObjectFile(
			join(at.project, "settings.local.json"),
			guard,
		),
	};
}

async function collectAllMcpServers(
	at: Locations,
	s: Scopes,
	settings: AllSettings,
	guard: Guard,
): Promise<void> {
	const managedMcp = await readJsonObjectFile(
		join(at.managedDir, "managed-mcp.json"),
		guard,
	);
	// 同じ名前はmanaged-mcp.jsonの値を採る。
	collectMcpServers(s.managed, {
		...objectAt(settings.managed, "managedMcpServers"),
		...objectAt(managedMcp, "mcpServers"),
	});
	const projectMcp = await readJsonObjectFile(
		join(at.projectRoot, ".mcp.json"),
		guard,
	);
	collectMcpServers(s.repository, projectMcp?.mcpServers);
	// CLAUDE_CONFIG_DIRがある場合の.claude.jsonの場所は文書化されていないため読まない。
	if (!at.configDir) {
		const global = await readJsonObjectFile(
			join(at.homeDir, ".claude.json"),
			guard,
		);
		collectMcpServers(s.user, global?.mcpServers);
		collectMcpServers(
			s.local,
			objectAt(objectAt(global, "projects"), at.projectRoot).mcpServers,
		);
	}
}

async function collectAll(
	options: CollectOptions,
	scope: ScopeFactory,
	guard: Guard,
): Promise<void> {
	const at = locationsOf(options);
	const scopes: Scopes = {
		managed: scope("managed"),
		user: scope("user"),
		repository: scope("repository"),
		local: scope("local"),
	};
	await collectFiles(at, scopes);
	const settings = await readAllSettings(at, guard);
	collectSettings(scopes.managed, settings.managed);
	collectSettings(scopes.user, settings.user);
	collectSettings(scopes.repository, settings.repository);
	collectSettings(scopes.local, settings.local);
	await collectAllMcpServers(at, scopes, settings, guard);
	const pluginsRoot =
		absoluteEnv(options.env.CLAUDE_CODE_PLUGIN_CACHE_DIR) ??
		join(at.config, "plugins");
	// enabledPluginsを重ねる順（後ほど優先度が高い）。
	const byPrecedence = [
		settings.user,
		settings.repository,
		settings.local,
		settings.managed,
	];
	const installed = await collectPlugins(
		pluginsRoot,
		byPrecedence,
		scope,
		guard,
	);
	if (isClaudeCodeCloud(options.env))
		await collectSyncedPlugins(
			pluginsRoot,
			byPrecedence,
			scope,
			guard,
			installed,
		);
}

export async function collectConfig(
	options: CollectOptions,
): Promise<CollectResult> {
	const guard: Guard = () => {
		if (options.isExpired()) throw new CollectionExpired();
	};
	const sink = new Sink(guard);
	try {
		await collectAll(options, sink.scope, guard);
		// 最後の読み込みの途中で上限を超えた場合も送らない。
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
