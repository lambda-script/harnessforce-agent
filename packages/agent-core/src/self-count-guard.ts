import type { Env } from "./types.js";

// 過去の仕事（session、費用、失敗、mergeの数や時間）はHarnessforceが持つ。agentがそれを`gh`やsessionの記録の一括読みで
// 自前に数えるcommandを、PreToolUseのhookが止める。Claude Codeのpluginのhookと、Codexのhook（`harnessforce hook pre-tool-use`）が
// 同じ判定と文言を使う。

export type GuardAgent = "claude_code" | "codex";

/** `off`にすると、この守りだけを止める。他の値と未設定は、守る。 */
export const SELF_COUNT_GUARD_ENV = "HARNESSFORCE_SELF_COUNT_GUARD";

export const isSelfCountGuardOff = (env: Env): boolean =>
	env[SELF_COUNT_GUARD_ENV]?.trim().toLowerCase() === "off";

const CONNECT: Record<GuardAgent, string> = {
	claude_code: "run /mcp and choose harnessforce",
	codex: "run `codex mcp login harnessforce` in a terminal",
};

/** Harnessforceの道具を示す。接続の操作は、接続の状態を読めないagentのために、拒む文言と開始の1行の両方に載せる。 */
const TOOLS =
	"aggregate_sessions (cost and token totals), list_sessions (sessions), search_logs (failures and stops), list_evaluations (quality), search_artifacts (merged pull requests, how long they take, and their cost), get_metric_catalog and get_metric_series (trends; take metric names from the catalog)";

export function selfCountDenial(agent: GuardAgent, reason: string): string {
	return [
		`Do not count past work yourself (${reason}).`,
		"Harnessforce holds the same values (sessions, cost, tokens, failures, merges and how long they take).",
		`Use its MCP tools: ${TOOLS}. If they are not in the tool list, search for harnessforce with ToolSearch.`,
		`If the MCP server is not connected, ask the user to connect it: ${CONNECT[agent]}.`,
		"When a value you need is not in Harnessforce, do not count it yourself: report that the value is not there, and treat it as something to add to Harnessforce.",
		"If you are not counting, narrow the command: a --limit under 100, no date fields, open pull requests only, or the one record file.",
	].join(" ");
}

/** PreToolUseのhookがstdoutへ書く、toolの実行を拒む出力。Claude CodeとCodexで同じ形である。 */
export const preToolUseDeny = (reason: string): string =>
	`${JSON.stringify({
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason: reason,
		},
	})}\n`;

// ---- commandの読み方 ----------------------------------------------------------------------------------------

// 引用の外の`;` `&` `|` `(` `)` `` ` ``と改行でcommandを区切り、引用を外した語の列にする。展開は評価しない。
function segmentsOf(command: string): string[][] {
	const segments: string[][] = [];
	let words: string[] = [];
	let word = "";
	let hasWord = false;
	let quote: "'" | '"' | undefined;
	const endWord = () => {
		if (hasWord) words.push(word);
		word = "";
		hasWord = false;
	};
	const endSegment = () => {
		endWord();
		if (words.length > 0) segments.push(words);
		words = [];
	};
	for (let i = 0; i < command.length; i++) {
		const char = command.charAt(i);
		if (quote === "'") {
			if (char === "'") quote = undefined;
			else word += char;
		} else if (quote === '"') {
			if (char === '"') quote = undefined;
			else if (char === "\\" && i + 1 < command.length)
				word += command.charAt(++i);
			else word += char;
		} else if (char === "'" || char === '"') {
			quote = char;
			hasWord = true;
		} else if (char === "\\" && i + 1 < command.length) {
			word += command.charAt(++i);
			hasWord = true;
		} else if (/[;&|()`\n]/.test(char)) endSegment();
		else if (/\s/.test(char)) endWord();
		else {
			word += char;
			hasWord = true;
		}
	}
	endSegment();
	return segments;
}

type GhKind = "pr-list" | "search-prs";

const GH_VALUE_FLAGS = new Set(["-R", "--repo", "--hostname"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

// `gh`の位置と、`pr list`か`search prs`か。`-R <repo>`のような前置きのflagと、`VAR=value`の前置きを読み飛ばす。
function ghKindOf(words: readonly string[]): GhKind | undefined {
	const start = words.findIndex((word) => !ENV_ASSIGNMENT.test(word));
	const first = words[start];
	if (first === undefined || first.split("/").pop() !== "gh") return undefined;
	const positionals: string[] = [];
	for (let i = start + 1; i < words.length && positionals.length < 2; i++) {
		const word = words[i] as string;
		if (GH_VALUE_FLAGS.has(word)) i++;
		else if (!word.startsWith("-")) positionals.push(word);
	}
	const [group, action] = positionals;
	if (group === "pr" && (action === "list" || action === "ls"))
		return "pr-list";
	if (group === "search" && action === "prs") return "search-prs";
	return undefined;
}

// `--name value`、`--name=value`、`-n value`、`-nvalue`の最後の値。
function optionOf(
	words: readonly string[],
	long: string,
	short: string | undefined,
): string | undefined {
	let found: string | undefined;
	for (let i = 0; i < words.length; i++) {
		const word = words[i] as string;
		if (word === long || (short !== undefined && word === short))
			found = words[i + 1] ?? found;
		else if (word.startsWith(`${long}=`)) found = word.slice(long.length + 1);
		else if (
			short !== undefined &&
			word.startsWith(short) &&
			!word.startsWith("--") &&
			word.length > short.length
		)
			found = word.slice(short.length);
	}
	return found;
}

// 件数の既定は30。数に読めない値も、止めない側（既定）で読む。
const DEFAULT_LIMIT = 30;
const BULK_LIMIT = 100;
const DATE_FIELDS = new Set(["mergedat", "createdat", "closedat"]);

// merge済みのPRを100件以上、日時のfieldつきで取る区間か。`gh pr list`の既定のstateはopen。
// `gh search prs`はstateを絞らなければmerge済みも返す。
function isBulkMergedListing(kind: GhKind, words: readonly string[]): boolean {
	const state = (optionOf(words, "--state", "-s") ?? "").toLowerCase();
	const search = optionOf(words, "--search", "-S") ?? "";
	const isMerged =
		words.includes("--merged") ||
		/is:merged|merged:/.test(search) ||
		(kind === "search-prs" &&
			words.some((word) => /is:merged|merged:/.test(word))) ||
		state === "merged" ||
		state === "all" ||
		(kind === "search-prs" && state !== "open");
	const parsed = Number(optionOf(words, "--limit", "-L"));
	const limit = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_LIMIT;
	const fields = (optionOf(words, "--json", undefined) ?? "")
		.toLowerCase()
		.split(",");
	return (
		isMerged &&
		limit >= BULK_LIMIT &&
		fields.some((field) => DATE_FIELDS.has(field))
	);
}

const SESSION_RECORDS =
	/\.claude\/projects|\.codex\/sessions|CLAUDE_CONFIG_DIR[^\s]*\/projects|CODEX_HOME[^\s]*\/sessions/;
// 複数の記録を読む形。1つのfileを読む（`jq . <file>`、`tail`）形は含まない。
const READS_MANY =
	/(projects|sessions)\/(\*|\.\*|[^\s]*\/\*)|\*\.jsonl|rglob|glob\(|os\.walk|listdir|scandir|iterdir|(^|[^\w-])(find|rg|xargs)\s|grep\s+(-[A-Za-z]*[rR]|--recursive)/;
// 数える、畳む道具。
const COUNTS =
	/(^|[^\w-])(wc|uniq|sort|awk|jq|perl|ruby|node)(\s|$)|python[\d.]*|grep\s+(-[A-Za-z]*c|--count)|Counter|sum\(|len\(/;

/**
 * 過去の仕事を一括で数えるcommandなら、その理由。scriptの内側、`bash -c`の内側、`gh api`、100件ずつの複数回の取得は読まない。
 * 確実な歯止めではなく、2026-12-18に実際に打たれた形を止める。
 */
export function selfCountReason(command: string): string | undefined {
	for (const words of segmentsOf(command)) {
		const kind = ghKindOf(words);
		if (kind !== undefined && isBulkMergedListing(kind, words))
			return kind === "pr-list"
				? "gh pr list takes 100 or more pull requests that include merged ones, with dates"
				: "gh search prs takes 100 or more pull requests that include merged ones, with dates";
	}
	if (
		SESSION_RECORDS.test(command) &&
		READS_MANY.test(command) &&
		COUNTS.test(command)
	)
		return "it reads the session records of Claude Code or Codex in bulk and counts them";
	return undefined;
}

// ---- MCP serverの状態 -----------------------------------------------------------------------------------------

/** Claude Codeがpluginのserverに付ける名前。 */
export const CLAUDE_MCP_SERVER = "plugin:harnessforce-mcp:harnessforce";

/** `claude mcp get <name>`の出力の`Status:`の行。接続できないか、認証が要るならtrue。読めない出力はfalse。 */
export const isClaudeMcpNotReady = (output: string): boolean =>
	/^\s*Status:.*(Needs authentication|Failed to connect)/m.test(output);

/** `codex mcp list --json`の出力。harnessforceのserverがあり、`auth_status`が`not_logged_in`ならtrue。読めない出力はfalse。 */
export function isCodexMcpNotReady(output: string): boolean {
	try {
		const servers: unknown = JSON.parse(output);
		return (
			Array.isArray(servers) &&
			servers.some(
				(server) =>
					typeof server === "object" &&
					server !== null &&
					(server as { name?: unknown }).name === "harnessforce" &&
					(server as { auth_status?: unknown }).auth_status === "not_logged_in",
			)
		);
	} catch {
		return false;
	}
}

/** SessionStartのcontextへ足す1行。MCP serverが設定されているのに、使えない状態のときだけ示す。 */
export const mcpNotReadyLine = (agent: GuardAgent): string =>
	`The Harnessforce MCP server is configured but not connected, so its tools (${TOOLS}) are not available yet. In your first reply, ask the user to connect it (${CONNECT[agent]}). Do not count past work yourself with gh or session files until it is connected.`;
