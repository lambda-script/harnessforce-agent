import { isObject } from "@harnessforce/agent-core/object";
import {
	type SessionContextLevel,
	sessionContextLevelOf,
} from "@harnessforce/agent-core/session-context";
import { normalizeRepository } from "@harnessforce/semconv";
import type { DeviceSettings } from "../config/device-settings.js";
import { isPresetName } from "../config/presets.js";

// client-collection-control.md「端末の選択」「設定のfileの形」: `config.json`のうち、送るかを決める鍵の読み方。
// 鍵が無い、型が合わない、読めない値は、送らない側の値として読む。

export type Agent = "claude_code" | "codex";
export const AGENTS: readonly Agent[] = ["claude_code", "codex"];

// agent-coverage.md「Grok Build」「Antigravity」: 端末の選択（`agents`）はClaude CodeとCodexだけを持つ。この2つのsessionは、
// 端末の選択とconfig directoryのscopeにClaude Codeのものを使い、記録と送る値だけをそのagentの名前にする。
export type SessionAgent = Agent | "grok_build" | "antigravity";
export const SESSION_AGENTS: readonly SessionAgent[] = [
	...AGENTS,
	"grok_build",
	"antigravity",
];
export const selectionAgentOf = (agent: SessionAgent): Agent =>
	agent === "codex" ? "codex" : "claude_code";

// `links`の1件。依頼のidは、割り当ての依頼の対応を待つ間だけ持つ。
export type Link = {
	workspaceId: string;
	projectId: string | undefined;
	assignmentRequestId: string | undefined;
};

// Workspaceごとの同意。`all`は、この仕様より前の端末の既定（後から作るProjectも含む）。
type IncludedProjects = "all" | ReadonlySet<string>;

export type DeviceChoices = {
	// 構成を選んだか。この仕様より前の端末は、従来の送信を構成として扱う。
	hasPreset: boolean;
	// 「この仕様より前の既定」として記録した鍵の名前。
	legacyDefaults: ReadonlySet<string>;
	agents: ReadonlySet<Agent>;
	requireLink: boolean;
	omitConfigAndUsage: boolean;
	includedProjects(workspaceId: string): IncludedProjects;
	// 型が合わない場合は、そのWorkspaceのすべてのrepositoryを外したものとして読む。
	isExcluded(workspaceId: string, repository: string): boolean;
	excludedRepositories(workspaceId: string): readonly string[];
	// 型が合わない場合は`invalid`。紐付けたのと別のWorkspaceへ送りうるため、無いものとして読まない。
	links: ReadonlyMap<string, Link> | "invalid";
	// SessionStartが注入するcontextの量。
	sessionContext: SessionContextLevel;
};

// 送るかを決める鍵のうち、端末の選択として真偽値で保存するもの。送らない側の値は`true`（`on`）である。
export const RESTRICTION_KEYS = {
	"require-link": "require_link",
	"omit-config-and-usage": "omit_config_and_usage",
} as const;
export type RestrictionName = keyof typeof RESTRICTION_KEYS;

// この仕様より前の端末の更新で、値を「この仕様より前の既定」として記録した鍵の一覧を持つ鍵。
export const LEGACY_DEFAULTS_KEY = "legacy_defaults";

const stringsOf = (value: unknown): string[] | undefined =>
	Array.isArray(value) && value.every((item) => typeof item === "string")
		? (value as string[])
		: undefined;

const isAgent = (value: string): value is Agent =>
	(AGENTS as readonly string[]).includes(value);

function parseAgents(value: unknown): ReadonlySet<Agent> {
	const names = stringsOf(value);
	return new Set(names?.every(isAgent) ? names : []);
}

// 鍵が無い、または真偽値でない値は、送らない側（`on`）として読む。
const restriction = (value: unknown): boolean => value !== false;

function parseLink(value: unknown): Link | undefined {
	if (!isObject(value)) return undefined;
	const {
		workspace_id: workspaceId,
		project_id: projectId,
		assignment_request_id: requestId,
	} = value;
	if (typeof workspaceId !== "string" || workspaceId === "") return undefined;
	if (projectId !== undefined && typeof projectId !== "string")
		return undefined;
	if (requestId !== undefined && typeof requestId !== "string")
		return undefined;
	return { workspaceId, projectId, assignmentRequestId: requestId };
}

function parseLinks(value: unknown): DeviceChoices["links"] {
	if (value === undefined) return new Map();
	if (!isObject(value)) return "invalid";
	const links = new Map<string, Link>();
	for (const [repository, entry] of Object.entries(value)) {
		const link = parseLink(entry);
		if (!link) return "invalid";
		links.set(repository, link);
	}
	return links;
}

const NOTHING_INCLUDED: IncludedProjects = new Set();

function includedOf(value: unknown, workspaceId: string): IncludedProjects {
	if (!isObject(value) || !Object.hasOwn(value, workspaceId))
		return NOTHING_INCLUDED;
	const entry = value[workspaceId];
	if (entry === "all") return "all";
	return new Set(stringsOf(entry) ?? []);
}

// 読めない`config.json`は、どの鍵も無い端末と同じく何も送らない。
const NOTHING_CHOSEN: DeviceChoices = {
	hasPreset: false,
	legacyDefaults: new Set(),
	agents: new Set(),
	requireLink: true,
	omitConfigAndUsage: true,
	includedProjects: () => NOTHING_INCLUDED,
	isExcluded: () => true,
	excludedRepositories: () => [],
	links: "invalid",
	sessionContext: sessionContextLevelOf(undefined),
};

export function parseDeviceChoices(settings: DeviceSettings): DeviceChoices {
	if (settings.kind === "unreadable") return NOTHING_CHOSEN;
	const { value } = settings;
	const legacyDefaults = new Set(stringsOf(value[LEGACY_DEFAULTS_KEY]) ?? []);
	const excluded = value.exclude_repositories;
	const excludedOf = (workspaceId: string): string[] | undefined => {
		if (excluded === undefined) return [];
		if (!isObject(excluded)) return undefined;
		if (!Object.hasOwn(excluded, workspaceId)) return [];
		return stringsOf(excluded[workspaceId]);
	};
	return {
		// loginと同じ判定: 知っている構成の名前か、移行が付けた「この仕様より前の既定」の鍵（空になっても）。
		hasPreset:
			isPresetName(value.preset) || Array.isArray(value[LEGACY_DEFAULTS_KEY]),
		legacyDefaults,
		agents: parseAgents(value.agents),
		requireLink: restriction(value.require_link),
		omitConfigAndUsage: restriction(value.omit_config_and_usage),
		includedProjects: (workspaceId) =>
			includedOf(value.include_projects, workspaceId),
		isExcluded: (workspaceId, repository) =>
			excludedOf(workspaceId)?.includes(repository) ?? true,
		excludedRepositories: (workspaceId) => excludedOf(workspaceId) ?? [],
		links: parseLinks(value.links),
		sessionContext: sessionContextLevelOf(value.session_context),
	};
}

// `<owner/name>`と`<host>/<owner>/<name>`のどちらも、判定が使う正規化した名前にする。GitHub以外の形はundefined。
export function repositoryNameOf(input: string): string | undefined {
	const segments = input.split("/");
	if (segments.some((segment) => segment === "")) return undefined;
	if (segments.length === 2)
		return normalizeRepository(`https://github.com/${input}`);
	if (segments.length === 3) return normalizeRepository(`https://${input}`);
	return undefined;
}
