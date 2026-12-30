import { isRepositoryRulesOn } from "@harnessforce/agent-core/repository-rules/switch";
import type { SessionContextLevel } from "@harnessforce/agent-core/session-context";
import type { Env } from "@harnessforce/agent-core/types";
import {
	AGENTS,
	type Agent,
	LEGACY_DEFAULTS_KEY,
	parseDeviceChoices,
	RESTRICTION_KEYS,
	type RestrictionName,
	repositoryNameOf,
} from "../allow/choices.js";
import { type AllowState, readAllowState } from "../allow/state.js";
import { withAdditions } from "../login/choices.js";
import type { AgentRun } from "../shared/agent-plugins.js";
import {
	DEVICE_SETTINGS_BUSY,
	LOGIN_MESSAGES,
	SESSION_CONTEXT_NONE_LINE,
} from "../shared/messages.js";
import { printable } from "../shared/terminal.js";
import {
	type DeviceSettingsWrite,
	readDeviceSettings,
	updateDeviceSettings,
} from "./device-settings.js";
import { managedLines, readManagedFile } from "./managed-file.js";
import { setMcp } from "./mcp.js";
import {
	isPresetName,
	PRESETS,
	type PresetName,
	type PresetStatus,
	presetAdditions,
	presetStatus,
} from "./presets.js";
import { hasWorkspaceKey } from "./send-content.js";

// client-collection-control.md「許可の正本と同意」「構成によらない選択」: 端末の同意と、構成によらない選択を変えるcommand。
// `mcp`だけはagentの設定にもその場で当てる（`mcp.ts`）。他は端末の`config.json`だけを書き、通信しない。

export type CollectionConfigArgs =
	| { kind: "get"; name: RestrictionName }
	| { kind: "get-context" }
	| { kind: "get-repository-rules" }
	| { kind: "set-repository-rules"; isOn: boolean }
	| { kind: "get-preset" }
	| { kind: "preset"; name: PresetName }
	| { kind: "get-agents" }
	| { kind: "set-agents"; agents: Agent[] }
	| { kind: "get-mcp" }
	| { kind: "set-mcp"; isOn: boolean }
	| { kind: "set-context"; level: SessionContextLevel }
	| { kind: "set"; name: RestrictionName; isOn: boolean }
	| {
			kind: "add" | "remove";
			list: "include-project";
			projectKey: string;
			workspaceId: string | undefined;
	  }
	| { kind: "add" | "remove"; list: "exclude-repository"; repository: string };

export type CollectionConfigDeps = {
	// 組織が配る`/etc/harnessforce/managed.json`の場所（`managedFileFor`）。読まない端末（Windows）とtestでは無い。
	managedFile: string | undefined;
	// Claude Codeのmanaged settingsのfileのdirectory。組織が配るWorkspace用のkeyの有無を読む。
	managedDir: string;
	env: Env;
	homeDir: string;
	// `mcp`を`on`にしたとき、Claude Codeのpluginを入れる。
	agentRun: AgentRun;
	// buildの既定の接続先。Claude CodeのpluginのMCP serverは、これをそのまま書いたURLを指す。
	defaultUrl: string;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

const isContextLevel = (
	value: string | undefined,
): value is SessionContextLevel =>
	value === "none" || value === "minimal" || value === "full";

// `claude_code,codex`のような、重ならない1つ以上のagentの一覧。
function agentsOf(value: string | undefined): Agent[] | undefined {
	const names = value?.split(",");
	if (!names || new Set(names).size !== names.length) return undefined;
	return names.every((name) => (AGENTS as readonly string[]).includes(name))
		? (names as Agent[])
		: undefined;
}

const isRestriction = (name: string | undefined): name is RestrictionName =>
	name !== undefined && Object.hasOwn(RESTRICTION_KEYS, name);

// 違う引数はundefined。呼び出し側は、何も変えずに使い方の1行で答える。
export function parseCollectionConfigArgs(
	args: readonly string[],
): CollectionConfigArgs | undefined {
	const [action, name, value, ...rest] = args;
	if (action === "preset") {
		if (name === undefined) return { kind: "get-preset" };
		return isPresetName(name) && value === undefined
			? { kind: "preset", name }
			: undefined;
	}
	if (name === "agents") {
		if (action === "get" && value === undefined) return { kind: "get-agents" };
		const agents = agentsOf(value);
		return action === "set" && agents && rest.length === 0
			? { kind: "set-agents", agents }
			: undefined;
	}
	if (name === "mcp") {
		if (action === "get" && value === undefined) return { kind: "get-mcp" };
		return action === "set" &&
			(value === "on" || value === "off") &&
			rest.length === 0
			? { kind: "set-mcp", isOn: value === "on" }
			: undefined;
	}
	if (name === "repository-rules") {
		if (action === "get" && value === undefined)
			return { kind: "get-repository-rules" };
		return action === "set" &&
			(value === "on" || value === "off") &&
			rest.length === 0
			? { kind: "set-repository-rules", isOn: value === "on" }
			: undefined;
	}
	if (name === "session-context") {
		if (action === "get" && value === undefined) return { kind: "get-context" };
		return action === "set" && isContextLevel(value) && rest.length === 0
			? { kind: "set-context", level: value }
			: undefined;
	}
	if (action === "get")
		return isRestriction(name) && value === undefined
			? { kind: "get", name }
			: undefined;
	if (action === "set")
		return isRestriction(name) &&
			(value === "on" || value === "off") &&
			rest.length === 0
			? { kind: "set", name, isOn: value === "on" }
			: undefined;
	if ((action !== "add" && action !== "remove") || !value) return undefined;
	if (name === "exclude-repository") {
		const repository = repositoryNameOf(value);
		return repository && rest.length === 0
			? { kind: action, list: name, repository }
			: undefined;
	}
	if (name !== "include-project") return undefined;
	const [flag, workspaceId, ...extra] = rest;
	if (flag === undefined)
		return {
			kind: action,
			list: name,
			projectKey: value,
			workspaceId: undefined,
		};
	return flag === "--workspace" && workspaceId && extra.length === 0
		? { kind: action, list: name, projectKey: value, workspaceId }
		: undefined;
}

const COLLECTION_MESSAGES = {
	unreadable:
		"Cannot read the device settings (`~/.harnessforce/config.json`), so the setting was not changed",
	saveFailed: "Could not save the device settings",
	applyWithLogin: "Run `harnessforce login` to apply it to the agent settings",
	noPreset:
		"No preset is chosen on this machine, so it sends nothing. Choose one with `harnessforce config preset metadata|team`",
	// Workspace用のkeyの端末は、構成の有無によらず送る（同「組織が配った端末」）。
	workspaceKeyPreset:
		"No preset is chosen on this machine, but managed settings ship a Workspace key and agents send with it. Run `harnessforce status` to see what is sent",
	// この仕様より前の端末は、構成の名前を持たないまま従来どおり送る（client-collection-control.md「既存の端末の更新」）。
	legacyPreset:
		"No preset is chosen on this machine, so it sends as it did before presets. Choose one with `harnessforce config preset metadata|team`",
	notLoggedIn:
		"You are not logged in to Harnessforce. Run `harnessforce login`",
	// 2つの鍵を知らない版のCLIへ戻すと、選択は効かない。
	keepVersion:
		"Older versions of the Harnessforce CLI ignore require-link and omit-config-and-usage. Do not downgrade the CLI, and keep the plugin version pinned",
} as const;

type Current = Readonly<Record<string, unknown>>;

// 利用者が選んだ鍵は「この仕様より前の既定」ではなくなる。
function chosen(current: Current, key: string): Record<string, unknown> {
	const legacy = current[LEGACY_DEFAULTS_KEY];
	if (!Array.isArray(legacy)) return { ...current };
	return {
		...current,
		[LEGACY_DEFAULTS_KEY]: legacy.filter((name) => name !== key),
	};
}

const asRecord = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

function report(
	saved: DeviceSettingsWrite,
	line: string,
	deps: CollectionConfigDeps,
): number {
	if (saved === "unreadable") {
		deps.stderr(`${COLLECTION_MESSAGES.unreadable}\n`);
		return 1;
	}
	if (saved === "writeFailed") {
		deps.stderr(`${COLLECTION_MESSAGES.saveFailed}\n`);
		return 1;
	}
	if (saved === "busy") {
		deps.stderr(`${DEVICE_SETTINGS_BUSY}\n`);
		return 1;
	}
	deps.stdout(`${line}\n`);
	return 0;
}

// どちらかを`on`にした端末で、CLIを古い版へ戻さないことを1行で示す。
export async function keepVersionLine(
	homeDir: string,
): Promise<string | undefined> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable") return undefined;
	const { require_link: requireLink, omit_config_and_usage: omit } =
		settings.value;
	return requireLink === true || omit === true
		? COLLECTION_MESSAGES.keepVersion
		: undefined;
}

async function withKeepVersion(
	code: number,
	deps: CollectionConfigDeps,
): Promise<number> {
	const line = code === 0 ? await keepVersionLine(deps.homeDir) : undefined;
	if (line) deps.stdout(`${line}\n`);
	return code;
}

async function getRestriction(
	name: RestrictionName,
	deps: CollectionConfigDeps,
): Promise<number> {
	const settings = await readDeviceSettings(deps.homeDir);
	if (settings.kind === "unreadable") {
		deps.stderr(`${COLLECTION_MESSAGES.unreadable}\n`);
		return 1;
	}
	const choices = parseDeviceChoices(settings);
	const isOn =
		name === "require-link" ? choices.requireLink : choices.omitConfigAndUsage;
	deps.stdout(`${isOn ? "on" : "off"}\n`);
	return 0;
}

async function setRestriction(
	name: RestrictionName,
	isOn: boolean,
	deps: CollectionConfigDeps,
): Promise<number> {
	const key = RESTRICTION_KEYS[name];
	const saved = await updateDeviceSettings(deps.homeDir, (current) => ({
		...chosen(current, key),
		[key]: isOn,
	}));
	return report(saved, `${name} is ${isOn ? "on" : "off"}`, deps);
}

// 同意したProjectの中のrepositoryを外す。端末は許可を狭められるだけなので、login済みのすべてのWorkspaceに同じく記録する。
async function changeExcluded(
	kind: "add" | "remove",
	repository: string,
	state: AllowState,
	deps: CollectionConfigDeps,
): Promise<number> {
	const workspaceIds = state.workspaces.map((w) => w.workspaceId);
	if (kind === "add" && workspaceIds.length === 0) {
		deps.stderr(`${COLLECTION_MESSAGES.notLoggedIn}\n`);
		return 1;
	}
	const saved = await updateDeviceSettings(deps.homeDir, (current) => {
		const excluded = asRecord(current.exclude_repositories);
		const ids = kind === "add" ? workspaceIds : Object.keys(excluded);
		const next = { ...excluded };
		for (const id of ids) {
			const list = Array.isArray(next[id])
				? (next[id] as unknown[]).filter((item) => item !== repository)
				: [];
			next[id] = kind === "add" ? [...list, repository] : list;
		}
		return { ...current, exclude_repositories: next };
	});
	const name = printable(repository);
	return report(
		saved,
		kind === "add"
			? `${name} is excluded: nothing is sent from it on this machine`
			: `${name} is no longer excluded`,
		deps,
	);
}

type ProjectMatch = { workspaceId: string; projectId: string };

// Projectのkeyを、login済みのWorkspaceの許可の写しからidへ引く。同意はProjectのidで保存する。
function findProject(
	state: AllowState,
	projectKey: string,
	workspaceId: string | undefined,
): ProjectMatch[] {
	const matches = new Map<string, ProjectMatch>();
	for (const { workspaceId: id, copy } of state.workspaces) {
		if (workspaceId !== undefined && id !== workspaceId) continue;
		for (const entry of copy?.repositories.values() ?? [])
			if (entry.projectKey === projectKey && entry.projectId !== undefined)
				matches.set(`${id}\n${entry.projectId}`, {
					workspaceId: id,
					projectId: entry.projectId,
				});
	}
	return [...matches.values()];
}

function projectIdsOf(state: AllowState, workspaceId: string): string[] {
	const copy = state.workspaces.find(
		(w) => w.workspaceId === workspaceId,
	)?.copy;
	const ids = [...(copy?.repositories.values() ?? [])]
		.map((entry) => entry.projectId)
		.filter((id): id is string => id !== undefined);
	return [...new Set(ids)];
}

async function changeIncluded(
	args: Extract<CollectionConfigArgs, { list: "include-project" }>,
	state: AllowState,
	deps: CollectionConfigDeps,
): Promise<number> {
	const key = printable(args.projectKey);
	const matches = findProject(state, args.projectKey, args.workspaceId);
	const [match] = matches;
	if (match === undefined) {
		deps.stderr(
			`Project ${key} has no repository assigned in a Workspace this machine is logged in to. Run \`harnessforce login\` to refresh the list, or check the Project key\n`,
		);
		return 1;
	}
	if (matches.length > 1) {
		deps.stderr(
			`More than one Workspace has a Project ${key}. Add \`--workspace <workspace id>\`: ${matches.map((m) => printable(m.workspaceId)).join(", ")}\n`,
		);
		return 1;
	}
	const { workspaceId, projectId } = match;
	const saved = await updateDeviceSettings(deps.homeDir, (current) => {
		const included = asRecord(current.include_projects);
		const entry = included[workspaceId];
		// すべてのProjectに同意した端末から1つを外すと、今あるほかのProjectへの同意だけが残る。
		const before =
			entry === "all"
				? projectIdsOf(state, workspaceId)
				: Array.isArray(entry)
					? entry.filter((id): id is string => typeof id === "string")
					: [];
		if (args.kind === "add" && entry === "all") return undefined;
		const without = before.filter((id) => id !== projectId);
		return {
			...chosen(current, "include_projects"),
			include_projects: {
				...included,
				[workspaceId]: args.kind === "add" ? [...without, projectId] : without,
			},
		};
	});
	return report(
		saved,
		args.kind === "add"
			? `This machine now sends the repositories of Project ${key}`
			: `This machine no longer sends the repositories of Project ${key}`,
		deps,
	);
}

// `none`はIssueへの自動の紐付けを止めるため、選んだ値と一緒にそのことを1行で示す。
function contextLines(level: SessionContextLevel): string {
	return level === "none"
		? `session-context is none\n${SESSION_CONTEXT_NONE_LINE}`
		: `session-context is ${level}`;
}

async function getContext(deps: CollectionConfigDeps): Promise<number> {
	const settings = await readDeviceSettings(deps.homeDir);
	if (settings.kind === "unreadable") {
		deps.stderr(`${COLLECTION_MESSAGES.unreadable}\n`);
		return 1;
	}
	const { sessionContext } = parseDeviceChoices(settings);
	deps.stdout(
		`${sessionContext}${sessionContext === "none" ? `\n${SESSION_CONTEXT_NONE_LINE}` : ""}\n`,
	);
	return 0;
}

async function setContext(
	level: SessionContextLevel,
	deps: CollectionConfigDeps,
): Promise<number> {
	const saved = await updateDeviceSettings(deps.homeDir, (current) => ({
		...chosen(current, "session_context"),
		session_context: level,
	}));
	return report(saved, contextLines(level), deps);
}

const onOff = (value: boolean) => (value ? "on" : "off");

// 構成の中身の1行。例: `send-content off, mcp off, session-context minimal`。
const presetValuesLine = (name: PresetName) => {
	const { values } = PRESETS[name];
	return `send-content ${onOff(values.send_content)}, send-recordings ${onOff(values.send_recordings)}, mcp ${onOff(values.mcp)}, session-context ${values.session_context}`;
};

const shown = (value: unknown) =>
	typeof value === "boolean"
		? onOff(value)
		: typeof value === "string"
			? printable(value)
			: "not set";

/**
 * 選んだ構成と、今の版の構成との差の行。`harnessforce status`も同じ行を示す。
 * hasPresetは判定と同じ値（`parseDeviceChoices`）を渡し、送るかの判定と食い違う行を示さない。
 */
export function presetLines(
	status: PresetStatus | null,
	hasPreset: boolean,
	hasManagedKey: boolean,
): string[] {
	if (status === null)
		return [
			hasPreset
				? COLLECTION_MESSAGES.legacyPreset
				: hasManagedKey
					? COLLECTION_MESSAGES.workspaceKeyPreset
					: COLLECTION_MESSAGES.noPreset,
		];
	const { name, version, latest_version: latest } = status;
	return [
		`preset: ${name} (version ${version ?? "unknown"})`,
		...(version === null || version < latest
			? [
					`Preset ${name} is now version ${latest} (${presetValuesLine(name)}). Run \`harnessforce config preset ${name}\` to choose it again`,
				]
			: []),
		...status.differences.map(
			(difference) =>
				`${difference.option} is ${shown(difference.value)} on this machine (preset ${name}: ${shown(difference.preset)})`,
		),
		`Preset ${name} sets these when first chosen: ${Object.entries(
			status.first_choice,
		)
			.map(([option, value]) => `${option} ${onOff(value)}`)
			.join(", ")}`,
		// 選び直しても揃わない値。揃えるcommandを示す。
		...status.first_choice_differences.map(
			(difference) =>
				`${difference.option} is ${shown(difference.value)} on this machine (preset ${name} sets ${shown(difference.preset)} when first chosen). Run \`harnessforce config set ${difference.option} ${shown(difference.preset)}\` to match it`,
		),
	];
}

async function getPreset(deps: CollectionConfigDeps): Promise<number> {
	const settings = await readDeviceSettings(deps.homeDir);
	if (settings.kind === "unreadable") {
		deps.stderr(`${COLLECTION_MESSAGES.unreadable}\n`);
		return 1;
	}
	const managed = await readManagedFile(deps.managedFile);
	deps.stdout(
		`${[
			...presetLines(
				presetStatus(settings.value),
				parseDeviceChoices(settings).hasPreset,
				await hasWorkspaceKey(deps.managedDir),
			),
			...managedLines(managed),
		].join("\n")}\n`,
	);
	return 0;
}

async function choosePreset(
	name: PresetName,
	deps: CollectionConfigDeps,
): Promise<number> {
	const managed = await readManagedFile(deps.managedFile);
	const refusal =
		managed.kind === "invalid"
			? LOGIN_MESSAGES.managedFileInvalid
			: managed.kind === "ok" &&
					managed.preset !== undefined &&
					managed.preset !== name
				? LOGIN_MESSAGES.presetNotManaged
				: undefined;
	if (refusal !== undefined) {
		deps.stderr(`${refusal}\n`);
		return 1;
	}
	const saved = await updateDeviceSettings(deps.homeDir, (current) =>
		withAdditions(current, presetAdditions(current, name), LEGACY_DEFAULTS_KEY),
	);
	const lines = [
		`Preset ${name} is chosen: ${presetValuesLine(name)}`,
		...(PRESETS[name].values.session_context === "none"
			? [SESSION_CONTEXT_NONE_LINE]
			: []),
		COLLECTION_MESSAGES.applyWithLogin,
	];
	return report(saved, lines.join("\n"), deps);
}

async function getAgents(deps: CollectionConfigDeps): Promise<number> {
	const settings = await readDeviceSettings(deps.homeDir);
	if (settings.kind === "unreadable") {
		deps.stderr(`${COLLECTION_MESSAGES.unreadable}\n`);
		return 1;
	}
	const value = settings.value.agents;
	// 鍵が無い端末は、loginが端末で見つかったagentをすべて対象にする。
	if (value === undefined) {
		deps.stdout("all agents found on this machine\n");
		return 0;
	}
	const agents = [...parseDeviceChoices(settings).agents];
	deps.stdout(`${agents.length > 0 ? agents.join(",") : "none"}\n`);
	return 0;
}

async function setAgents(
	agents: Agent[],
	deps: CollectionConfigDeps,
): Promise<number> {
	const saved = await updateDeviceSettings(deps.homeDir, (current) => ({
		...chosen(current, "agents"),
		agents,
	}));
	return report(
		saved,
		`agents is ${agents.join(",")}\n${COLLECTION_MESSAGES.applyWithLogin}`,
		deps,
	);
}

async function getMcp(deps: CollectionConfigDeps): Promise<number> {
	const settings = await readDeviceSettings(deps.homeDir);
	if (settings.kind === "unreadable") {
		deps.stderr(`${COLLECTION_MESSAGES.unreadable}\n`);
		return 1;
	}
	deps.stdout(`${settings.value.mcp === true ? "on" : "off"}\n`);
	return 0;
}

// 組織の値がある端末では、保存した値と効く値が違いうる。効く値を示す。
async function getRepositoryRules(deps: CollectionConfigDeps): Promise<number> {
	const isOn = await isRepositoryRulesOn({
		homeDir: deps.homeDir,
		organizationFile: deps.managedFile,
	});
	deps.stdout(`${onOff(isOn)}\n`);
	return 0;
}

async function setRepositoryRules(
	isOn: boolean,
	deps: CollectionConfigDeps,
): Promise<number> {
	const saved = await updateDeviceSettings(deps.homeDir, (current) => ({
		...current,
		repository_rules: isOn,
	}));
	return report(saved, `repository-rules is ${onOff(isOn)}`, deps);
}

export async function collectionConfig(
	args: CollectionConfigArgs,
	deps: CollectionConfigDeps,
): Promise<number> {
	if (args.kind === "get-preset") return getPreset(deps);
	if (args.kind === "preset") return choosePreset(args.name, deps);
	if (args.kind === "get-agents") return getAgents(deps);
	if (args.kind === "set-agents") return setAgents(args.agents, deps);
	if (args.kind === "get-mcp") return getMcp(deps);
	if (args.kind === "set-mcp") return setMcp(args.isOn, deps);
	if (args.kind === "get-context") return getContext(deps);
	if (args.kind === "get-repository-rules") return getRepositoryRules(deps);
	if (args.kind === "set-repository-rules")
		return setRepositoryRules(args.isOn, deps);
	if (args.kind === "set-context") return setContext(args.level, deps);
	if (args.kind === "get")
		return withKeepVersion(await getRestriction(args.name, deps), deps);
	if (args.kind === "set")
		return withKeepVersion(
			await setRestriction(args.name, args.isOn, deps),
			deps,
		);
	const state = await readAllowState(deps.env, deps.homeDir, deps.managedFile);
	const code =
		args.list === "exclude-repository"
			? await changeExcluded(args.kind, args.repository, state, deps)
			: await changeIncluded(args, state, deps);
	return withKeepVersion(code, deps);
}
