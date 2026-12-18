import { isObject } from "@harnessforce/agent-core/object";
import {
	isSelfCountGuardOff,
	preToolUseDeny,
	selfCountDenial,
	selfCountReason,
} from "@harnessforce/agent-core/self-count-guard";
import type { SessionStartDeps } from "./session-start.js";

// Codexの入力は上限を決めて読む。commandはこの大きさに収まる。
const MAX_INPUT_BYTES = 1_000_000;

/**
 * Codexの`PreToolUse`のhook。過去の仕事を自前で数えるBashのcommandを、Harnessforceの道具を示して拒む。
 * どの失敗でもsessionを止めず、常にexit 0で終える。読めない入力は通す。
 */
export async function preToolUseHook(
	deps: Pick<SessionStartDeps, "env" | "readStdin" | "stdout">,
): Promise<number> {
	if (isSelfCountGuardOff(deps.env)) return 0;
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	let command: unknown;
	try {
		const input: unknown = JSON.parse(raw);
		const toolInput = isObject(input) ? input.tool_input : undefined;
		command = isObject(toolInput) ? toolInput.command : undefined;
	} catch {
		return 0;
	}
	if (typeof command !== "string") return 0;
	const reason = selfCountReason(command);
	if (reason !== undefined)
		deps.stdout(preToolUseDeny(selfCountDenial("codex", reason)));
	return 0;
}
