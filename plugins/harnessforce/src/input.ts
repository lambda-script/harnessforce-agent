import { isAbsolute } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import { isToken } from "@harnessforce/semconv";
import {
	claudeFieldsOfAgentsWindow,
	isAgentsWindowInput,
} from "./agents-window.js";
import { claudeFieldsOfAntigravity } from "./antigravity.js";
import { claudeFieldsOfGrok, isGrokHook } from "./grok.js";
import { scratchDirOf } from "./scratch-dir.js";
import type { Scratchpad } from "./scratchpad.js";

// pluginのhookが引数で名乗るagent。Grok BuildのAgents WindowとAntigravityである。
export const NAMED_AGENTS = ["grok_build", "antigravity"] as const;
export type NamedAgent = (typeof NAMED_AGENTS)[number];
type HookAgent = "claude_code" | NamedAgent;

export type HookInput = {
	agent: HookAgent;
	sessionId: string;
	cwd: string;
	promptId: string | undefined;
	scratchpad: Scratchpad | undefined;
	source: string | undefined;
	// eventごとの項目。数えるhookは名前を決めるのに要る項目だけを読む。
	fields: Record<string, unknown>;
};

// fileの名前をscratchpad_dirとCLAUDE_PLUGIN_DATAの外へ向けないため、これ以外のsession_idではfileを作らない。
const FILE_SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;
export const isFileSafeSessionId = (sessionId: string) =>
	FILE_SAFE_SESSION_ID.test(sessionId);

const token = (value: unknown) =>
	typeof value === "string" && isToken(value) ? value : undefined;
// 空のcwdで`git -C ""`を呼ぶと現在のdirectoryが対象になるため、絶対pathだけを受け付ける。
const absolutePath = (value: unknown) =>
	typeof value === "string" && isAbsolute(value) ? value : undefined;

function parseJsonObject(raw: string): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(raw);
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

export function parseHookInput(
	raw: string,
	env: Env = {},
	namedAgent?: NamedAgent,
): HookInput | undefined {
	const received = parseJsonObject(raw);
	if (!received) return undefined;
	// Agents Windowが動かしたClaude Codeのhookは、1つのsessionを二重に数えないため何もしない。
	if (!namedAgent && isAgentsWindowInput(received)) return undefined;
	const isGrok = !namedAgent && isGrokHook(received, env);
	const agent = namedAgent ?? (isGrok ? "grok_build" : "claude_code");
	const fields =
		namedAgent === "antigravity"
			? claudeFieldsOfAntigravity(received)
			: namedAgent === "grok_build"
				? claudeFieldsOfAgentsWindow(received)
				: isGrok
					? claudeFieldsOfGrok(received)
					: received;
	const sessionId = token(fields?.session_id);
	const cwd = absolutePath(fields?.cwd);
	if (!sessionId || !cwd) return undefined;
	const scratchpadDir =
		agent === "claude_code"
			? absolutePath(fields.scratchpad_dir)
			: scratchDirOf(agent, env);
	return {
		agent,
		sessionId,
		cwd,
		promptId: token(fields.prompt_id),
		scratchpad:
			scratchpadDir && isFileSafeSessionId(sessionId)
				? { dir: scratchpadDir, sessionId }
				: undefined,
		source: typeof fields.source === "string" ? fields.source : undefined,
		fields,
	};
}
