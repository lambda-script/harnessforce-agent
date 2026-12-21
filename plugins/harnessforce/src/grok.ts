import { isAbsolute, join, resolve } from "node:path";
import { readJsonObjectFile } from "@harnessforce/agent-core/config/files";
import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";

// agent-coverage.md「Grok Build」: Terminal UIはClaude Codeのpluginのhookを動かす。入力はcamelCaseで、tool名はGrok Buildの
// ものである。ここでClaude Codeの入力の形に写し、以後の処理を共通にする。

/**
 * Grok BuildのTerminal UIのhookか。`GROK_SESSION_ID`はGrok Buildのshellの中で起動したClaude Codeにも引き継がれうるため、
 * 入力がGrok Buildの形（`hookEventName`）であることも確かめる。
 */
export const isGrokHook = (fields: Record<string, unknown>, env: Env) =>
	Boolean(env.GROK_SESSION_ID) && typeof fields.hookEventName === "string";

/**
 * Claude Codeは`settings.json`の`env`をhookへ渡すが、Grok Buildはtoolのshellにだけ渡す。`harnessforce login`が書く送信先を
 * ここで読み、hookとCLIの両方の環境にする。CLIは、環境の送信先がkeyを発行した送信先と同じことを確かめてkeyを返すためである。
 * repositoryの`.claude/settings.json`は読まない。repositoryが送信先を変えられないようにする。
 */
export async function grokHookEnv(
	env: Env,
	{
		userSettingsPath,
		managedDir,
	}: { userSettingsPath: string; managedDir: string },
): Promise<Env> {
	const name = "HARNESSFORCE_ENDPOINT";
	const managed = await readManagedEnv(managedDir, [name]);
	const settings = await readJsonObjectFile(userSettingsPath, () => {}).catch(
		() => undefined,
	);
	const user = isObject(settings?.env) ? settings.env[name] : undefined;
	const endpoint =
		managed[name] ?? (typeof user === "string" ? user : undefined);
	return endpoint ? { ...env, [name]: endpoint } : env;
}

// Grok Buildのhookが作るfile（登録の控え、印、作業位置）の置き場所。入力は`scratchpad_dir`を持たない。
export const grokScratchDir = (env: Env) =>
	env.CLAUDE_PLUGIN_DATA && isAbsolute(env.CLAUDE_PLUGIN_DATA)
		? join(env.CLAUDE_PLUGIN_DATA, "grok")
		: undefined;

const TOOL_NAMES: Record<string, string> = {
	run_terminal_command: "Bash",
	search_replace: "Edit",
	hashline_edit: "Edit",
	write: "Write",
	spawn_subagent: "Agent",
};

function toolNameOf(name: unknown): string | undefined {
	if (typeof name !== "string") return undefined;
	const known = Object.hasOwn(TOOL_NAMES, name) ? TOOL_NAMES[name] : undefined;
	// Grok BuildのMCPのtool名は`<server>__<tool>`である。
	return known ?? (name.includes("__") ? `mcp__${name}` : name);
}

// `load`は保存したsessionの読み込みで、Claude Codeの`resume`に当たる。
const sourceOf = (source: unknown) =>
	source === "load" ? "resume" : source === "new" ? "startup" : source;

/**
 * Claude Codeの形の入力。作業位置と数えるhookが読む項目だけを写し、`user_email`、prompt、toolの引数と結果の本文は
 * 持ち込まない。fileの相対pathは`cwd`を基点にする（Grok Buildの`file_path`は相対でもよい）。
 */
export function claudeFieldsOfGrok(
	fields: Record<string, unknown>,
): Record<string, unknown> {
	const input = isObject(fields.toolInput) ? fields.toolInput : {};
	const { cwd } = fields;
	const filePath =
		typeof input.file_path === "string" && typeof cwd === "string"
			? resolve(cwd, input.file_path)
			: undefined;
	return {
		session_id: fields.sessionId,
		cwd,
		prompt_id: fields.promptId,
		source: sourceOf(fields.source),
		trigger: fields.trigger,
		tool_name: toolNameOf(fields.toolName),
		tool_input: {
			command: input.command,
			file_path: filePath,
			subagent_type: input.subagent_type,
		},
	};
}
