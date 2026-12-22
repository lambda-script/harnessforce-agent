import { join, resolve } from "node:path";
import { readJsonObjectFile } from "@harnessforce/agent-core/config/files";
import { isObject } from "@harnessforce/agent-core/object";
import { isToken } from "@harnessforce/semconv";
import { toToolName } from "./usage/names.js";
import type { Identifiers } from "./usage/store.js";

// agent-coverage.md「Antigravity」: pluginの根の`hooks.json`のhookが受ける入力を、Claude Codeの入力の形に写し、以後の処理を
// 共通にする。入力の形はhttps://antigravity.google/docs/hooks.md（2026-12-22取得）。

// pluginのdata directoryをhookへ渡さないため、更新をまたいで残る場所をhomeの下に持つ。
export const antigravityDataDir = (homeDir: string) =>
	join(homeDir, ".harnessforce", "antigravity");

const stringOf = (value: unknown) =>
	typeof value === "string" && value !== "" ? value : undefined;
const objectOf = (value: unknown) => (isObject(value) ? value : {});

function toolOf(toolCall: unknown, base: string | undefined) {
	const { name, args } = objectOf(toolCall);
	const tool = stringOf(name);
	const input = objectOf(args);
	if (tool === "run_command")
		return { tool_name: "Bash", tool_input: { command: input.CommandLine } };
	if (tool === "write_file" || tool === "edit_file") {
		const path = stringOf(input.Path);
		return {
			tool_name: tool === "write_file" ? "Write" : "Edit",
			tool_input: {
				file_path: path && base ? resolve(base, path) : undefined,
			},
		};
	}
	if (tool === "call_mcp_tool") {
		const server = stringOf(input.ServerName);
		const called = stringOf(input.ToolName);
		return server && called
			? { tool_name: `mcp__${toToolName(server)}__${toToolName(called)}` }
			: {};
	}
	return { tool_name: tool };
}

// `invoke_subagent`は1回の呼び出しで複数のsubagentを起動する。subagent1つを1回と数える。
function subagentTypesOf(
	toolCall: unknown,
): (string | undefined)[] | undefined {
	const { name, args } = objectOf(toolCall);
	if (name !== "invoke_subagent") return undefined;
	const { Subagents: subagents } = objectOf(args);
	return Array.isArray(subagents)
		? subagents.map((subagent) => stringOf(objectOf(subagent).TypeName))
		: [];
}

/**
 * Claude Codeの形の入力。登録、作業位置、数えるhookが読む項目だけを写し、`lastUserInput`、toolの本文と結果、
 * `transcriptPath`は持ち込まない。session IDは`rootConversationId`で、これを送らない版では何もしない。
 * subagentを別のSessionにしないためである。
 */
export function claudeFieldsOfAntigravity(
	fields: Record<string, unknown>,
): Record<string, unknown> {
	// `cwd`は、workspaceの無い会話では空である。
	const workspace = Array.isArray(fields.workspacePaths)
		? stringOf(fields.workspacePaths[0])
		: undefined;
	const cwd = stringOf(fields.cwd) ?? workspace;
	return {
		session_id: fields.rootConversationId,
		cwd,
		is_subagent: fields.conversationId !== fields.rootConversationId,
		is_failed: stringOf(fields.error) !== undefined,
		subagent_types: subagentTypesOf(fields.toolCall),
		...toolOf(fields.toolCall, cwd),
	};
}

/**
 * config snapshotは送らないため、MCP serverの名前だけを`mcp_config.json`から読み、利用の要約の名前にする。
 * 値（URL、header）は読み捨てる。
 */
export async function antigravityIdentifiers(
	homeDir: string,
	workspace: string,
): Promise<Identifiers> {
	const files = [
		join(homeDir, ".gemini", "config", "mcp_config.json"),
		join(workspace, ".agents", "mcp_config.json"),
	];
	const names = new Set<string>();
	for (const file of files) {
		const config = await readJsonObjectFile(file, () => {}).catch(
			() => undefined,
		);
		for (const name of Object.keys(objectOf(config?.mcpServers)))
			if (isToken(name)) names.add(name);
	}
	return {
		skill: [],
		command: [],
		agent: [],
		mcp_server: [...names].map((id) => ({ id, plugin: false })),
	};
}

// 「設定でeagerにしたMCPのtoolは`mcp_<server>_<tool>`」。区切りが`_`1つで名前にも現れるため、設定のserver名で分ける。
export function eagerMcpToolName(
	tool: unknown,
	identifiers: Identifiers,
): unknown {
	if (typeof tool !== "string" || tool.startsWith("mcp__")) return tool;
	const server = identifiers.mcp_server
		.map(({ id }) => toToolName(id))
		.filter((name) => tool.startsWith(`mcp_${name}_`))
		.sort((a, b) => b.length - a.length)[0];
	if (server) return `mcp__${server}__${tool.slice(`mcp_${server}_`.length)}`;
	return tool.startsWith("mcp_") ? `mcp__${tool.slice("mcp_".length)}` : tool;
}

// Antigravityは、どのeventのhookにもJSONのobjectを求める。`Stop`の`decision`は必須で、`continue`以外は停止を許す。
export const antigravityReply = (event: string): object =>
	event === "stop" ? { decision: "stop" } : {};

// session contextは`injectSteps`の`systemMessage`で注入する。
export const injectedContext = (context: string): object => ({
	injectSteps: [{ systemMessage: { systemMessage: context } }],
});
