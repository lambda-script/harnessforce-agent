import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Agent } from "../allow/choices.js";
import { ANSWER_SCHEMA, strictSchema } from "./answer.js";

export type AgentRequest = {
	agent: "claude" | "codex";
	args: readonly string[];
	input: string;
	cwd: string;
	env: Readonly<Record<string, string>>;
};

// 起動できないagentはundefined。
export type RunRulesAgent = (
	request: AgentRequest,
) => Promise<{ ok: boolean; stdout: string; timedOut: boolean } | undefined>;

export type Reply = {
	// agentのprocessが応答を終えたか、上限時間で止めた。利用枠を使ったものとして数える。
	isSpent: boolean;
	sessionId?: string;
	text?: string;
};

// catch-layers.md「自身のtelemetryを数えない」: Harnessforceのhookはこの値があれば何も送らない。
export const RULES_BUILD_ENV = "HARNESSFORCE_RULES_BUILD";

async function askClaude(
	prompt: string,
	cwd: string,
	run: RunRulesAgent,
): Promise<Reply> {
	const sessionId = randomUUID();
	const result = await run({
		agent: "claude",
		cwd,
		input: prompt,
		env: { [RULES_BUILD_ENV]: "1", CLAUDE_CODE_ENABLE_TELEMETRY: "0" },
		args: [
			"-p",
			"--session-id",
			sessionId,
			// toolを使わせない。
			"--tools",
			"",
			"--strict-mcp-config",
			"--disable-slash-commands",
			// 端末の記録を残さず、`harnessforce import`と`harnessforce insights`にこのsessionを数えさせない。
			"--no-session-persistence",
			"--setting-sources",
			"user",
			"--settings",
			JSON.stringify({
				env: { CLAUDE_CODE_ENABLE_TELEMETRY: "0" },
				disableAllHooks: true,
			}),
		],
	});
	if (!result) return { isSpent: false };
	return {
		isSpent: result.ok || result.timedOut,
		sessionId,
		...(result.ok ? { text: result.stdout } : {}),
	};
}

// `-c`のkeyにそのまま書けるMCP serverの名前。
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

const CODEX_OVERRIDES = [
	'otel.exporter="none"',
	'otel.trace_exporter="none"',
	'otel.metrics_exporter="none"',
	"features.shell_tool=false",
	// repositoryの本文に誘導されても、repositoryの外の画像をmodelの提供者へ送らせない。
	"features.view_image=false",
	"features.apps=false",
	"features.plugins=false",
	"features.hooks=false",
	"features.multi_agent=false",
	"features.image_generation=false",
	'web_search="disabled"',
].flatMap((override) => ["-c", override]);

// `-c mcp_servers={}`は設定のserverを消さないため、serverごとに無効にする。一覧を読めない、または無効にできない
// 名前があれば、toolを持つagentを起動しない。
async function disableMcpArgs(
	cwd: string,
	run: RunRulesAgent,
): Promise<string[] | undefined> {
	const result = await run({
		agent: "codex",
		cwd,
		input: "",
		env: { [RULES_BUILD_ENV]: "1" },
		// 一覧は`exec`と同じ設定で読む。pluginを切らない一覧にはpluginのserverが載り、それを`-c`で無効にすると
		// transportの無い設定になって`exec`が起動しない。
		args: ["mcp", "list", "--json", ...CODEX_OVERRIDES],
	});
	if (!result?.ok) return undefined;
	try {
		const servers: unknown = JSON.parse(result.stdout);
		if (!Array.isArray(servers)) return undefined;
		const names = servers.map((server) => (server as { name?: unknown }).name);
		if (!names.every((n) => typeof n === "string" && BARE_KEY.test(n)))
			return undefined;
		return names.flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]);
	} catch {
		return undefined;
	}
}

function eventsOf(stdout: string): Record<string, unknown>[] {
	return stdout.split("\n").flatMap((line) => {
		try {
			const value: unknown = JSON.parse(line);
			return typeof value === "object" && value !== null
				? [value as Record<string, unknown>]
				: [];
		} catch {
			return [];
		}
	});
}

async function askCodex(
	prompt: string,
	cwd: string,
	run: RunRulesAgent,
): Promise<Reply> {
	const disabled = await disableMcpArgs(cwd, run);
	if (!disabled) return { isSpent: false };
	// promptに書くだけでは、応答がschemaから外れる。
	const schemaFile = join(cwd, "answer-schema.json");
	await writeFile(schemaFile, JSON.stringify(strictSchema(ANSWER_SCHEMA)));
	const result = await run({
		agent: "codex",
		cwd,
		input: prompt,
		env: { [RULES_BUILD_ENV]: "1" },
		args: [
			"exec",
			"--json",
			"--ephemeral",
			"--output-schema",
			schemaFile,
			"--skip-git-repo-check",
			"--sandbox",
			"read-only",
			...CODEX_OVERRIDES,
			...disabled,
			"-",
		],
	});
	if (!result) return { isSpent: false };
	const events = eventsOf(result.stdout);
	const thread = events.find((event) => event.type === "thread.started");
	const messages = events.flatMap((event) => {
		const item = event.item as { type?: unknown; text?: unknown } | undefined;
		return event.type === "item.completed" &&
			item?.type === "agent_message" &&
			typeof item.text === "string"
			? [item.text]
			: [];
	});
	const text = messages.at(-1);
	return {
		isSpent: result.ok || result.timedOut,
		...(typeof thread?.thread_id === "string"
			? { sessionId: thread.thread_id }
			: {}),
		...(result.ok && text !== undefined ? { text } : {}),
	};
}

export const askAgent = (
	agent: Agent,
	prompt: string,
	cwd: string,
	run: RunRulesAgent,
): Promise<Reply> =>
	agent === "codex" ? askCodex(prompt, cwd, run) : askClaude(prompt, cwd, run);
