import type { SessionContextLevel } from "@harnessforce/agent-core/session-context";
import type { Env } from "@harnessforce/agent-core/types";
import {
	LEGACY_DEFAULTS_KEY,
	parseDeviceChoices,
	RESTRICTION_KEYS,
	type RestrictionName,
	repositoryNameOf,
} from "../allow/choices.js";
import { type AllowState, readAllowState } from "../allow/state.js";
import {
	DEVICE_SETTINGS_BUSY,
	SESSION_CONTEXT_NONE_LINE,
} from "../shared/messages.js";
import { printable } from "../shared/terminal.js";
import {
	type DeviceSettingsWrite,
	readDeviceSettings,
	updateDeviceSettings,
} from "./device-settings.js";

// client-collection-control.md「許可の正本と同意」「構成によらない選択」: 端末の同意と、構成によらない選択を変えるcommand。
// どれも端末の`config.json`だけを書き、通信しない。

export type CollectionConfigArgs =
	| { kind: "get"; name: RestrictionName }
	| { kind: "get-context" }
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
	env: Env;
	homeDir: string;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

const isContextLevel = (
	value: string | undefined,
): value is SessionContextLevel =>
	value === "none" || value === "minimal" || value === "full";

const isRestriction = (name: string | undefined): name is RestrictionName =>
	name !== undefined && Object.hasOwn(RESTRICTION_KEYS, name);

// 違う引数はundefined。呼び出し側は、何も変えずに使い方の1行で答える。
export function parseCollectionConfigArgs(
	args: readonly string[],
): CollectionConfigArgs | undefined {
	const [action, name, value, ...rest] = args;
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

export async function collectionConfig(
	args: CollectionConfigArgs,
	deps: CollectionConfigDeps,
): Promise<number> {
	if (args.kind === "get-context") return getContext(deps);
	if (args.kind === "set-context") return setContext(args.level, deps);
	if (args.kind === "get")
		return withKeepVersion(await getRestriction(args.name, deps), deps);
	if (args.kind === "set")
		return withKeepVersion(
			await setRestriction(args.name, args.isOn, deps),
			deps,
		);
	const state = await readAllowState(deps.env, deps.homeDir);
	const code =
		args.list === "exclude-repository"
			? await changeExcluded(args.kind, args.repository, state, deps)
			: await changeIncluded(args, state, deps);
	return withKeepVersion(code, deps);
}
