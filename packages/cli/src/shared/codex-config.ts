import { randomUUID } from "node:crypto";
import {
	chmod,
	mkdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, patch } from "@decimalturn/toml-patch";
import {
	CODEX_HOOKS,
	type CodexHookSpec,
} from "@harnessforce/agent-core/codex-hooks";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";

type Table = Record<string, unknown>;

export type CodexConfigInput = {
	// `<接続先>/mcp`の基になる接続先。
	connection: string;
	ingestEndpoint: string;
	// `[otel].headers_helper`のcommand。keyは`config.toml`へ書かず、helperがkeychainから読む（correlation.md「Codex」）。
	headersHelper: string;
	// 転送口の受け口の番号と、CAの証明書のfile（client-collection-control.md「転送口へ向ける設定」）。
	forward: { port: number; caCertPath: string };
	// 前のloginが記録した受け口の番号。番号を変えても、前の番号を指す自分の送信先を置き換える。
	previousForwardPort?: number;
	// 前のloginが書いたingestの送信先。この仕様より前のloginは、exporterをingestへ直接向けた。
	previousIngestEndpoints?: readonly unknown[];
	// 端末の本文の送信の設定が`on`で、かつ応答の`content`でその区分が`true`のときだけ`true`。送らないときも`false`で書く。
	logUserPrompt: boolean;
	logAgentResponses: boolean;
	// hookのcommandの先頭（correlation.md「Codex」）。CLIの固定の場所のcommandがあればそれ、無ければ名前。
	heads: CommandHeads;
	// 前に書いたhandlerを見分ける。名前の形と、CLIの固定の場所の起動用のscriptの絶対pathの形。
	isOurHead: (head: string) => boolean;
	// MCP serverを有効にした端末だけ`[mcp_servers.harnessforce]`を書く。無効なら、前に書いたものを消す。
	mcp: boolean;
};

// loginが書かなかった、利用者の値。送信に要る値なら、何を書けば送れるかを示す。
export type CodexUserValue = { key: string; expected: string };

export type CommandHeads = { command: string; commandWindows: string };

const HOOK_TIMEOUT_SECONDS = 10;

const hookCommand = (head: string, spec: CodexHookSpec) =>
	`${head} hook ${spec.subcommand}`;

// `<先頭> hook <subcommand>`の形で、先頭が`harnessforce login`の書いたものか。
const isOurCommand = (
	value: unknown,
	spec: CodexHookSpec,
	isOurHead: (head: string) => boolean,
) => {
	const suffix = ` hook ${spec.subcommand}`;
	return (
		typeof value === "string" &&
		value.endsWith(suffix) &&
		isOurHead(value.slice(0, -suffix.length))
	);
};
// `headers_helper`のcommandの、先頭に続く部分（correlation.md「Codex」）。
export const CODEX_HELPER_ARGS = "otel-headers --local";
// 前の版のCLI（0.9.0から）が書いた、keyを直接Codexへ渡すcommand。置き換えと、logoutでの除去の対象にする。
const EARLIER_HELPER_ARGS = "otel-headers --agent codex";
const HELPER_SUFFIXES = [CODEX_HELPER_ARGS, EARLIER_HELPER_ARGS].map(
	(args) => ` ${args}`,
);
const isOurHelper = (value: unknown, isOurHead: (head: string) => boolean) =>
	typeof value === "string" &&
	HELPER_SUFFIXES.some(
		(suffix) =>
			value.endsWith(suffix) && isOurHead(value.slice(0, -suffix.length)),
	);
// correlation.md「Codex」: `harnessforce login`が書く間隔。helperが1分ごとに転送口を確かめる。
export const HELPER_REFRESH_INTERVAL_MS = 60_000;
const FORWARD_HOST = "127.0.0.1";
// 前の版のloginがkeyを平文で書いたfileを置き換え、hookとMCPの設定を他の利用者に読ませないため、利用者のumaskに任せない（correlation.md「Codex」）。
const FILE_MODE = 0o600;

// correlation.md「Codex」: CODEX_HOMEが絶対pathならそこ、無ければhome directoryの.codex。
export const codexHomeOf = (env: Env, homeDir: string): string =>
	absoluteEnv(env.CODEX_HOME) ?? join(homeDir, ".codex");

export function codexConfigPath(env: Env, homeDir: string): string {
	return join(codexHomeOf(env, homeDir), "config.toml");
}

export async function readCodexConfig(path: string): Promise<string> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}

// fileが無ければundefined。harnessforce logoutとharnessforce configは、無いfileを作らない。
export async function readExistingCodexConfig(
	path: string,
): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

// 他のkeyと値、commentを残し、`[otel].exporter`、`trace_exporter`、`headers_helper`、harnessforceのSessionStart、PostToolUse、
// Stopのhandler、`[mcp_servers].harnessforce`の7つだけを置き換える。書き込む内容は、読み直して期待どおりか確かめる。
// parserのerrorはfileの内容（以前のkeyなど）を含みうるため、内容を持たないerrorに置き換える。
export function mergeCodexConfig(
	text: string,
	input: CodexConfigInput,
): { text: string; userValues: CodexUserValue[] } {
	const userValues: CodexUserValue[] = [];
	const merged = editCodexConfig(text, (config) =>
		withHarnessforce(config, input, userValues),
	);
	return { text: merged, userValues };
}

export function parseCodexConfig(text: string): Table {
	try {
		return parse(text) as Table;
	} catch {
		throw new Error("config.toml cannot be read");
	}
}

/**
 * loginが書き換えてよい項目を除いた残り（client-collection-control.md「loginが聞くこと、書くもの」）。
 * 書く前と書いた後でこれが変われば、Harnessforceの値以外（他のhook、他のMCP server、`[otel]`の他の鍵）を変える差分である。
 */
export function withoutHarnessforceCodex(
	config: Table,
	input: Pick<
		CodexConfigInput,
		"ingestEndpoint" | "forward" | "previousForwardPort" | "isOurHead"
	>,
): Table {
	const kept = structuredClone(plain(config) as Table);
	if (isObject(kept.otel)) {
		const otel = kept.otel;
		for (const key of ["exporter", "trace_exporter", "metrics_exporter"])
			if (otel[key] !== undefined && isOurExporter(otel[key], input, false))
				delete otel[key];
		if (isOurHelper(otel.headers_helper, input.isOurHead)) {
			delete otel.headers_helper;
			delete otel.headers_helper_refresh_interval_ms;
		}
		// 本文の区分はlogsのexporterの設定である。利用者のcollectorへ向けたlogsでは、利用者の値として残す。
		if (
			otel.exporter === undefined ||
			isOurExporter(otel.exporter, input, false)
		) {
			delete otel.log_user_prompt;
			delete otel.log_agent_responses;
		}
		if (Object.keys(otel).length === 0) delete kept.otel;
	}
	if (isObject(kept.hooks)) {
		const hooks = kept.hooks;
		for (const spec of CODEX_HOOKS) {
			const groups = hooks[spec.event];
			if (!Array.isArray(groups)) continue;
			// loginは、前の版が書いたmatcherを今の値へ置き換える。どちらも同じmatcherとして比べる。
			const others = withoutHandler(groups, spec, input.isOurHead).map(
				(group) =>
					isObject(group) &&
					spec.matcher !== undefined &&
					group.matcher === EARLIER_MATCHERS[spec.event]
						? { ...group, matcher: spec.matcher }
						: group,
			);
			if (others.length > 0) hooks[spec.event] = others;
			else delete hooks[spec.event];
		}
		if (Object.keys(hooks).length === 0) delete kept.hooks;
	}
	if (isObject(kept.mcp_servers)) {
		delete kept.mcp_servers.harnessforce;
		if (Object.keys(kept.mcp_servers).length === 0) delete kept.mcp_servers;
	}
	return kept;
}

// commentと他のkeyを残して書き換え、読み直して期待どおりか確かめる。
function editCodexConfig(text: string, edit: (config: Table) => Table): string {
	try {
		const current = parse(text) as Table;
		const desired = edit(structuredClone(current));
		const result = patch(text, desired);
		if (!isDeepStrictEqual(plain(parse(result)), plain(desired)))
			throw new Error("mismatch");
		return result;
	} catch {
		throw new Error("config.toml cannot be updated");
	}
}

// correlation.md「harnessforce logout」の手順1: 失効させた後に書けず、keyの無い設定が残ることを避けるため先に確かめる。
export function isCodexConfigReadable(text: string): boolean {
	try {
		parse(text);
		return true;
	} catch {
		return false;
	}
}

export type ContentLogging = {
	logUserPrompt: boolean;
	logAgentResponses: boolean;
};

// correlation.md「端末の本文の送信の設定」: `[otel]`の`log_user_prompt`と`log_agent_responses`だけを書き換える。
// onlyPresentのときは、あるものだけを書き換え、無いものを加えない。
export function withContentLogging(
	text: string,
	logging: ContentLogging,
	onlyPresent: boolean,
): string {
	return editCodexConfig(text, (config) => {
		const isPresent = isObject(config.otel);
		if (onlyPresent && !isPresent) return config;
		const otel = tableAt(config, "otel");
		const values = {
			log_user_prompt: logging.logUserPrompt,
			log_agent_responses: logging.logAgentResponses,
		};
		for (const [key, value] of Object.entries(values))
			if (!onlyPresent || key in otel) otel[key] = value;
		return config;
	});
}

/** `harnessforce config set mcp`が書く`[mcp_servers.harnessforce]`だけを書き換える。connectionがundefinedなら消す。 */
export const withCodexMcpServer = (
	text: string,
	connection: string | undefined,
): string =>
	editCodexConfig(text, (config) => withMcpServer(config, connection));

/** `config.toml`の`[mcp_servers.harnessforce]`の`url`。無ければnull、fileを読めなければundefined。 */
export function codexMcpUrl(text: string): string | null | undefined {
	let config: Table;
	try {
		config = parse(text) as Table;
	} catch {
		return undefined;
	}
	const server = isObject(config.mcp_servers)
		? config.mcp_servers.harnessforce
		: undefined;
	return isObject(server) && typeof server.url === "string" ? server.url : null;
}

// correlation.md「harnessforce logout」の手順5: `harnessforce login`が書いた項目だけを消す。
// 前の版のloginが書いた`[otel].exporter`と`trace_exporter`は利用者用のIngestKeyを平文で持つため、失効できなかった場合も消す。
export function withoutHarnessforce(
	text: string,
	isOurHead: (head: string) => boolean,
): string {
	return editCodexConfig(text, (config) => {
		if (isObject(config.otel)) {
			delete config.otel.exporter;
			delete config.otel.trace_exporter;
			// 転送口を指すmetrics_exporterはloginが書いた値である。利用者が別のcollectorへ向けた値は残す。
			if (isForwarderExporter(config.otel.metrics_exporter))
				delete config.otel.metrics_exporter;
			if (isOurHelper(config.otel.headers_helper, isOurHead)) {
				delete config.otel.headers_helper;
				if (
					config.otel.headers_helper_refresh_interval_ms ===
					HELPER_REFRESH_INTERVAL_MS
				)
					delete config.otel.headers_helper_refresh_interval_ms;
			}
			delete config.otel.log_user_prompt;
			delete config.otel.log_agent_responses;
		}
		if (isObject(config.hooks)) {
			const hooks = config.hooks;
			for (const spec of CODEX_HOOKS) {
				const groups = hooks[spec.event];
				if (!Array.isArray(groups)) continue;
				const kept = withoutHandler(groups, spec, isOurHead);
				if (kept.length > 0) hooks[spec.event] = kept;
				else delete hooks[spec.event];
			}
		}
		if (isObject(config.mcp_servers)) delete config.mcp_servers.harnessforce;
		return config;
	});
}

// harnessforceのhandlerを除き、他のhandlerが残らないgroupは消す。groupのmatcherと他のhandlerは残す。
// parserが入れ子のtableを落とした場合は、editCodexConfigの読み直しの照合で書き換えの失敗になる。
function withoutHandler(
	groups: unknown[],
	spec: CodexHookSpec,
	isOurHead: (head: string) => boolean,
): unknown[] {
	return groups.flatMap((group) => {
		if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
		const hooks = group.hooks.filter(
			(entry) =>
				!(isObject(entry) && isOurCommand(entry.command, spec, isOurHead)),
		);
		if (hooks.length === group.hooks.length) return [group];
		return hooks.length > 0 ? [{ ...group, hooks }] : [];
	});
}

// parserが返すtableはprototypeを持たない。形だけを比べるため、通常のobjectに揃える。
function plain(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(plain);
	if (isObject(value) && !(value instanceof Date))
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [key, plain(entry)]),
		);
	return value;
}

// `127.0.0.1`のOTLP/HTTPのexporterか。logoutが、loginの書いた転送口向きの値だけを消すために使う。
function isForwarderExporter(value: unknown): boolean {
	const otlp = isObject(value) ? value["otlp-http"] : undefined;
	const endpoint = isObject(otlp) ? otlp.endpoint : undefined;
	const ca =
		isObject(otlp) && isObject(otlp.tls)
			? otlp.tls["ca-certificate"]
			: undefined;
	try {
		// 利用者自身の`127.0.0.1`のcollectorは、転送口のCAを信頼させる`tls`を持たない。
		return (
			typeof endpoint === "string" &&
			new URL(endpoint).hostname === FORWARD_HOST &&
			typeof ca === "string" &&
			/[\\/]forward[\\/]ca\.pem$/.test(ca)
		);
	} catch {
		return false;
	}
}

// Harnessforceの送信先（ingestのorigin、または転送口の番号を指す`127.0.0.1`）か。利用者が別のcollectorへ向けた値は変えない。
function isOurExporter(
	value: unknown,
	input: Pick<
		CodexConfigInput,
		| "ingestEndpoint"
		| "forward"
		| "previousForwardPort"
		| "previousIngestEndpoints"
	>,
	isRequired: boolean,
): boolean {
	if (value === undefined) return isRequired;
	const otlp = isObject(value) ? value["otlp-http"] : undefined;
	const endpoint = isObject(otlp) ? otlp.endpoint : undefined;
	if (typeof endpoint !== "string") return false;
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	const ports = [input.forward.port, input.previousForwardPort];
	const ingestOrigins = [
		input.ingestEndpoint,
		...(input.previousIngestEndpoints ?? []),
	].flatMap((endpoint) => {
		if (typeof endpoint !== "string") return [];
		try {
			return [new URL(endpoint).origin];
		} catch {
			return [];
		}
	});
	return (
		ingestOrigins.includes(url.origin) ||
		(url.hostname === FORWARD_HOST && ports.includes(Number(url.port)))
	);
}

function withHarnessforce(
	config: Table,
	input: CodexConfigInput,
	userValues: CodexUserValue[],
): Table {
	const otel = tableAt(config, "otel");
	const isLogsOurs = isOurExporter(otel.exporter, input, true);
	const forwarder = `https://${FORWARD_HOST}:${input.forward.port}`;
	const otlpHttp = (path: string) => ({
		"otlp-http": {
			endpoint: `${forwarder}/${path}`,
			protocol: "binary",
			// Codexは指定したCAだけを信頼し、組み込みのroot証明書を使わない。他のprocessが先に番号を取っても、そこへは送らない。
			tls: { "ca-certificate": input.forward.caCertPath },
		},
	});
	// logsとtracesは、Claude Codeと同じくTracingに示すためtracesも送らせる。metricsは、転送口がsessionへ振り分けて送る。
	// 利用者が別のcollectorへ向けたexporterは変えない。
	for (const [key, path, isRequired] of [
		["exporter", "v1/logs", true],
		["trace_exporter", "v1/traces", true],
		["metrics_exporter", "v1/metrics", true],
	] as const)
		if (isOurExporter(otel[key], input, isRequired)) otel[key] = otlpHttp(path);
		else
			userValues.push({
				key: `otel.${key}`,
				expected: `${forwarder}/${path}`,
			});
	// 利用者が別のhelperにした値は変えない。
	if (
		otel.headers_helper === undefined ||
		isOurHelper(otel.headers_helper, input.isOurHead)
	) {
		otel.headers_helper = input.headersHelper;
		otel.headers_helper_refresh_interval_ms = HELPER_REFRESH_INTERVAL_MS;
	} else
		userValues.push({
			key: "otel.headers_helper",
			expected: input.headersHelper,
		});
	// 未設定のときのCodexの既定に結果を依存させないため、送らない区分も明示に`false`で書く。
	// 利用者のcollectorへ向けたlogsでは、本文の区分も利用者の値として変えない。
	if (isLogsOurs) {
		otel.log_user_prompt = input.logUserPrompt;
		otel.log_agent_responses = input.logAgentResponses;
	}
	const hooks = tableAt(config, "hooks");
	for (const spec of CODEX_HOOKS) {
		const groups = hooks[spec.event] ?? [];
		if (!Array.isArray(groups)) throw new Error(spec.event);
		hooks[spec.event] = withHandler(groups, spec, input);
	}

	return withMcpServer(config, input.mcp ? input.connection : undefined);
}

// client-collection-control.md「MCP serverの切り替え」: MCP serverを有効にした場合だけ書く。connectionがundefinedなら消す。
function withMcpServer(config: Table, connection: string | undefined): Table {
	if (connection === undefined) {
		if (isObject(config.mcp_servers)) {
			delete config.mcp_servers.harnessforce;
			if (Object.keys(config.mcp_servers).length === 0)
				delete config.mcp_servers;
		}
		return config;
	}
	const servers = tableAt(config, "mcp_servers");
	const existing = servers.harnessforce;
	if (existing !== undefined && !isObject(existing)) throw new Error("server");
	servers.harnessforce = { ...existing, url: `${connection}/mcp` };
	return config;
}

function tableAt(parent: Table, key: string): Table {
	const value = parent[key] ?? {};
	if (!isObject(value)) throw new Error(key);
	parent[key] = value;
	return value;
}

// 前に書いたhandlerを新しい値で置き換える。他のhandlerは残す。groupのmatcherは、前の版のloginが書いた値
// （PostToolUseの`^apply_patch$`）だけを新しい値に置き換え、利用者が書いた値は残す。無ければ新しいgroupを加える。
// 要素を取り除く編集は、parserが入れ子のtableを落とすことがあるため行わない。
// correlation.md「Codexのhook」: Bashの観測を加える前のloginが書いたmatcher。
const EARLIER_MATCHERS: Partial<Record<CodexHookSpec["event"], string>> = {
	PostToolUse: "^apply_patch$",
};

function withHandler(
	groups: unknown[],
	spec: CodexHookSpec,
	{ heads, isOurHead }: Pick<CodexConfigInput, "heads" | "isOurHead">,
): unknown[] {
	const isOurs = (entry: unknown) =>
		isObject(entry) && isOurCommand(entry.command, spec, isOurHead);
	const hasOurs = (group: unknown) =>
		isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs);
	const handler = {
		type: "command",
		command: hookCommand(heads.command, spec),
		commandWindows: hookCommand(heads.commandWindows, spec),
		timeout: spec.timeoutSeconds ?? HOOK_TIMEOUT_SECONDS,
		...(spec.isAsync ? { async: true } : {}),
	};
	const matcher = spec.matcher === undefined ? {} : { matcher: spec.matcher };
	if (!groups.some(hasOurs))
		return [...groups, { ...matcher, hooks: [handler] }];
	const isEarlierMatcher = (group: Table) =>
		spec.matcher !== undefined &&
		group.matcher === EARLIER_MATCHERS[spec.event];
	return groups.map((group) =>
		hasOurs(group)
			? {
					...(group as Table),
					...(isEarlierMatcher(group as Table) ? matcher : {}),
					hooks: (group as { hooks: unknown[] }).hooks.map((entry) =>
						isOurs(entry) ? handler : entry,
					),
				}
			: group,
	);
}

// Codexも同じfileを読むため、途中まで書かれたfileを読ませないよう同じdirectoryの一時fileからrenameで置き換える。
// 一時fileの時点でmodeを絞り、hookとMCPの設定を他のユーザーが読める窓を作らない。
export async function writeCodexConfig(
	path: string,
	text: string,
): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, text, { mode: FILE_MODE, flag: "wx" });
		await chmod(temporary, FILE_MODE);
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}
