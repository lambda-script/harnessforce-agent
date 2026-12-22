import { join, resolve } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";

// agent-coverage.md「Grok Build」: Agents Windowは、Grok Buildのplugin（.cursor-plugin/plugin.json）のhookが動かす。入力は
// Terminal UIともClaude Codeとも形が違う。ここでClaude Codeの入力の形に写し、以後の処理を共通にする。

// pluginのdata directoryを渡さないため、更新をまたいで残る場所をhomeの下に持つ。
export const agentsWindowDataDir = (homeDir: string) =>
	join(homeDir, ".harnessforce", "agents-window");

// Claude Codeの設定とpluginのhookも、Agents Windowが動かしうる。`cursor_version`はAgents Windowの入力だけが持つ。
export const isAgentsWindowInput = (fields: Record<string, unknown>) =>
	typeof fields.cursor_version === "string";

const TOOL_NAMES: Record<string, string> = {
	Shell: "Bash",
	StrReplace: "Edit",
};

function toolNameOf(name: unknown): string | undefined {
	// subagentは`subagentStop`で数える。`Task`も数えると二重になる。
	if (typeof name !== "string" || name === "Task") return undefined;
	if (name.startsWith("MCP:")) return `mcp__${name.slice("MCP:".length)}`;
	return Object.hasOwn(TOOL_NAMES, name) ? TOOL_NAMES[name] : name;
}

const stringOf = (value: unknown) =>
	typeof value === "string" ? value : undefined;

/**
 * Claude Codeの形の入力。登録、作業位置、数えるhookが読む項目だけを写し、`user_email`、prompt、toolの引数と結果の本文、
 * `transcript_path`は持ち込まない。subagentのhookは`parent_conversation_id`で親と同じSessionにする。
 * fileの相対pathは、eventの`cwd`、無ければ最初のworkspaceを基点にする。
 */
export function claudeFieldsOfAgentsWindow(
	fields: Record<string, unknown>,
): Record<string, unknown> {
	const input = isObject(fields.tool_input) ? fields.tool_input : {};
	const root = Array.isArray(fields.workspace_roots)
		? stringOf(fields.workspace_roots[0])
		: undefined;
	const path = stringOf(input.file_path) ?? stringOf(input.path);
	const base = stringOf(fields.cwd) || root;
	return {
		session_id: fields.parent_conversation_id ?? fields.conversation_id,
		cwd: root,
		prompt_id: fields.generation_id,
		status: fields.status,
		tool_name: toolNameOf(fields.tool_name),
		tool_input: {
			command: input.command,
			file_path: path && base ? resolve(base, path) : undefined,
			subagent_type: fields.subagent_type,
		},
	};
}
