import { PLUGIN_ID } from "@harnessforce/agent-core/mcp-plugin";
import { isObject } from "@harnessforce/agent-core/object";
import type { Fetch } from "@harnessforce/agent-core/types";
import {
	type AgentVersionReader,
	isOlder,
	parseVersion,
} from "../status/agent-versions.js";
import { type AgentRun, claudePluginVersion } from "./agent-plugins.js";

// client-collection-control.md「版の固定」: pluginをreleaseのtagへ固定する値を決め、Codexのmarketplaceを付け直す。

const PLUGIN_PACKAGE = "@harnessforce/claude-code-plugin";
const REPOSITORY = "lambda-script/harnessforce-agent";
// SHAの`source.ref`を読む最初のClaude Code（agent-collection-control.md「plugin marketplaceのsourceと版の固定」）。
const SHA_REF_MINIMUM = "2.1.324";
// 問い合わせはlogin、`config set plugin-auto-update`、更新の操作のときだけ行う。端末の操作を待たせすぎない上限。
const LOOKUP_TIMEOUT_MS = 10_000;
const CODEX_TIMEOUT_MS = 120_000;

// tagの`marketplace.json`がnpmのsourceに`version`を持つ最初のpluginの版。これより前のtagへ固定しても、Claude Codeと
// Codexは入れ直しのたびにnpmの`latest`を入れるため、固定にならない（client-collection-control.md「版の固定」）。
const FIRST_PINNABLE_VERSION = "0.10.0";

// releaseが版ごとに作るtag。Claude CodeとCodexで共通である。
const pluginTag = (version: string) => `${PLUGIN_PACKAGE}@${version}`;

export type PinDeps = {
	agentRun: AgentRun;
	agentVersion: AgentVersionReader;
	// GitHubとnpmのregistryへの問い合わせ。Harnessforceへは送らない。
	lookupFetch: Fetch;
};

// 固定できない理由。どれも何も書かずに0以外で終える。
export class PinFailed extends Error {
	constructor(readonly line: string) {
		super(line);
	}
}

export type ClaudeRef = {
	ref: string;
	version: string;
	// 2.1.324より前のClaude Codeは、動かせるtagの名前で固定する。
	isTagName: boolean;
	claudeVersion: string | undefined;
};

/** npmの`latest`の版。読めなければundefined。 */
export async function latestPluginVersion(
	fetch: Fetch,
): Promise<string | undefined> {
	try {
		const response = await fetch(
			new URL(
				`https://registry.npmjs.org/${PLUGIN_PACKAGE.replace("/", "%2F")}/latest`,
			),
			{ redirect: "error", signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) },
		);
		if (!response.ok) return undefined;
		const body: unknown = await response.json();
		return isObject(body) && typeof body.version === "string"
			? body.version
			: undefined;
	} catch {
		return undefined;
	}
}

// tagが指すcommitのSHA。annotated tagも、GitHubがcommitへ解決する。
async function tagSha(fetch: Fetch, tag: string): Promise<string | undefined> {
	try {
		const response = await fetch(
			new URL(
				`https://api.github.com/repos/${REPOSITORY}/commits/${encodeURIComponent(tag)}`,
			),
			{
				headers: { accept: "application/vnd.github.sha" },
				redirect: "error",
				signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
			},
		);
		if (!response.ok) return undefined;
		const sha = (await response.text()).trim();
		return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
	} catch {
		return undefined;
	}
}

const LINES = {
	notPinnable: (version: string) =>
		`Harnessforce plugin ${version} cannot be pinned, because its release does not name the version to install. Pin ${FIRST_PINNABLE_VERSION} or later, so nothing was changed`,
	unreadable:
		"Could not read the Harnessforce plugin version from `claude plugin list`, so nothing was changed. Try again",
	noVersion:
		"Could not find the Harnessforce plugin version to pin to, so nothing was changed. Check the network and try again",
	noSha: (tag: string) =>
		`Could not look up the commit of ${tag} on GitHub, so nothing was changed. Check the network and try again`,
} as const;

/**
 * Claude Codeの`source.ref`に書く値。版を与えなければ、`claude plugin list`が示す導入済みの版、Claude Codeにpluginが入っていなければ
 * npmの最新版とする。`claude`があって一覧を読めない場合は、利用者がreviewしていない版へ固定しないよう、失敗にする。
 */
export async function claudeRef(
	deps: PinDeps,
	version?: string,
): Promise<ClaudeRef> {
	const claudeVersion = parseVersion(
		await deps.agentVersion("claude").catch(() => undefined),
	);
	const installed =
		version === undefined
			? await claudePluginVersion(deps.agentRun, PLUGIN_ID)
			: version;
	if (installed === undefined && claudeVersion !== undefined)
		throw new PinFailed(LINES.unreadable);
	const pinned = installed ?? (await latestPluginVersion(deps.lookupFetch));
	if (pinned === undefined) throw new PinFailed(LINES.noVersion);
	assertPinnable(pinned);
	const tag = pluginTag(pinned);
	// 版を読めないClaude Codeは、動かせないSHAで固定する。
	if (claudeVersion !== undefined && isOlder(claudeVersion, SHA_REF_MINIMUM))
		return { ref: tag, version: pinned, isTagName: true, claudeVersion };
	const sha = await tagSha(deps.lookupFetch, tag);
	if (sha === undefined) throw new PinFailed(LINES.noSha(tag));
	return { ref: sha, version: pinned, isTagName: false, claudeVersion };
}

/** 版が固定に使えるか。通信しないため`--dry-run`でも確かめる。使えなければPinFailedを投げる。 */
export function assertPinnable(version: string): void {
	const parsed = parseVersion(version);
	if (parsed === undefined || isOlder(parsed, FIRST_PINNABLE_VERSION))
		throw new PinFailed(LINES.notPinnable(version));
}

/**
 * Codexを固定する版のtagが固定に使えて、GitHubにあることを、marketplaceを外す前に確かめる。使えなければPinFailedを投げる。
 */
export async function checkCodexPin(
	fetch: Fetch,
	version: string,
): Promise<void> {
	assertPinnable(version);
	const tag = pluginTag(version);
	if ((await tagSha(fetch, tag)) === undefined)
		throw new PinFailed(LINES.noSha(tag));
}

export const movableTagLine = (ref: ClaudeRef) =>
	`Claude Code ${ref.claudeVersion} pins the Harnessforce plugin by the tag ${ref.ref}, which can be moved to another commit. Update Claude Code to ${SHA_REF_MINIMUM} or later to pin it to a commit`;

export type CodexPlugin =
	| { kind: "installed"; version: string }
	| { kind: "absent" }
	// `codex`のcommandが無い。
	| { kind: "no-agent" }
	// commandが失敗した、または出力を読めない。
	| { kind: "unreadable" };

/** `codex plugin list --json`が示す`harnessforce`の版。 */
export async function codexPlugin(run: AgentRun): Promise<CodexPlugin> {
	const listed = await run(
		"codex",
		["plugin", "list", "--json"],
		LOOKUP_TIMEOUT_MS,
	).catch(() => undefined);
	if (listed === undefined) return { kind: "no-agent" };
	if (!listed.ok) return { kind: "unreadable" };
	let body: unknown;
	try {
		body = JSON.parse(listed.stdout);
	} catch {
		return { kind: "unreadable" };
	}
	if (!isObject(body) || !Array.isArray(body.installed))
		return { kind: "unreadable" };
	const plugin = body.installed.find(
		(item: unknown) => isObject(item) && item.pluginId === PLUGIN_ID,
	) as Record<string, unknown> | undefined;
	if (plugin === undefined) return { kind: "absent" };
	return typeof plugin.version === "string"
		? { kind: "installed", version: plugin.version }
		: { kind: "unreadable" };
}

const codexAddCommand = (version: string | undefined) =>
	`codex plugin marketplace add ${REPOSITORY}${version === undefined ? "" : ` --ref ${pluginTag(version)}`}`;

export type CodexPin =
	| { kind: "ok" }
	| { kind: "remove-failed" }
	| { kind: "add-failed"; retry: string };

/**
 * Codexのmarketplaceを付け直す。`--ref`なしで足したmarketplaceへは`--ref`を足せないため、先に外す。
 * 外しても導入済みのpluginは消えない（client-updates.md「Codexのplugin」）。versionがundefinedなら固定を外す。
 */
export async function pinCodex(
	run: AgentRun,
	version: string | undefined,
): Promise<CodexPin> {
	const removed = await run(
		"codex",
		["plugin", "marketplace", "remove", "harnessforce-agent"],
		CODEX_TIMEOUT_MS,
	).catch(() => undefined);
	if (!removed?.ok) return { kind: "remove-failed" };
	const added = await run(
		"codex",
		[
			"plugin",
			"marketplace",
			"add",
			REPOSITORY,
			...(version === undefined ? [] : ["--ref", pluginTag(version)]),
		],
		CODEX_TIMEOUT_MS,
	).catch(() => undefined);
	return added?.ok
		? { kind: "ok" }
		: { kind: "add-failed", retry: codexAddCommand(version) };
}

export type ClaudeSync = "synced" | "skipped" | "no-agent" | "failed";

/**
 * Claude Codeが取得済みのmarketplaceの写しを、settingsの`source`（`ref`）に合わせて付け直す。Claude Code 2.1.340は、取得済みの写しの
 * `ref`をsettingsで変えても、`claude plugin marketplace update`と起動で写しを変えなかったためである。`add`はsettingsのentryから
 * `autoUpdate`を消すため、呼び出し側が書き戻す。refがtagの名前（`@`を含む）の場合は`owner/repo@ref`の形で渡せないため、付け直さない。
 */
export async function syncClaudeMarketplace(
	run: AgentRun,
	ref: string | undefined,
): Promise<ClaudeSync> {
	if (ref?.includes("@")) return "skipped";
	const added = await run(
		"claude",
		[
			"plugin",
			"marketplace",
			"add",
			ref === undefined ? REPOSITORY : `${REPOSITORY}@${ref}`,
		],
		CODEX_TIMEOUT_MS,
	).catch(() => undefined);
	if (added === undefined) return "no-agent";
	return added.ok ? "synced" : "failed";
}
