import { isAbsolute, join } from "node:path";
import type { Env } from "@harnessforce/agent-core/types";
import type { NamedAgent } from "./input.js";

// Claude Code以外のagentのhookが作るfile（登録の控え、印、作業位置）の置き場所。入力は`scratchpad_dir`を持たない。
export const scratchDirOf = (agent: NamedAgent, env: Env) =>
	env.CLAUDE_PLUGIN_DATA && isAbsolute(env.CLAUDE_PLUGIN_DATA)
		? join(
				env.CLAUDE_PLUGIN_DATA,
				agent === "grok_build" ? "grok" : "antigravity",
			)
		: undefined;
