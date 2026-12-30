import { saveClaudeRateLimits } from "@harnessforce/agent-core/claude-rate-limits";
import type { Env } from "@harnessforce/agent-core/types";
import { fixedCliContext, recognizers } from "../shared/fixed-cli.js";
import { userSettingsPath } from "../shared/settings.js";
import { commandOf, isOurStatusLine, readStatusLineRecord } from "./wrap.js";

// catch-layers.md「Weekly limit」: Claude CodeのstatusLineを包むcommand。端末の設定に残るため、消さない。

// statusLineの入力はsessionの状態のJSONで、これより大きいものは読まない。
const MAX_INPUT_BYTES = 1024 * 1024;

// 元のstatusLineが`status-line`を呼び直すときの深さ。同じcommandを繰り返し起動し続けないために渡す。
const DEPTH_ENV = "HARNESSFORCE_STATUS_LINE_DEPTH";

export type StatusLineDeps = {
	env: Env;
	platform: NodeJS.Platform;
	homeDir: string;
	now: () => Date;
	readStdin: (maxBytes: number) => Promise<Buffer>;
	// 利用者のcommandをshellで実行する。出力は利用者の端末へそのまま渡り、終了コードを返す。
	runStatusLine: (
		command: string,
		input: Buffer,
		addedEnv: Env,
	) => Promise<number>;
};

// 包む前のstatusLineのcommand。記録が無い、読めない場合と、自身を指す場合はundefined。
async function originalCommand(
	deps: StatusLineDeps,
	depth: number,
): Promise<string | undefined> {
	const record = await readStatusLineRecord(deps.homeDir);
	const wrapped = record[userSettingsPath(deps.env, deps.homeDir)];
	const statusLine = [wrapped?.original, wrapped?.inner][depth];
	return isOurStatusLine(
		statusLine,
		recognizers(fixedCliContext(deps)).isOurHead,
	)
		? undefined
		: commandOf(statusLine);
}

/**
 * 利用枠の窓を残し、利用者の元のstatusLineを同じ入力で呼ぶ。通信しない。Harnessforceの失敗は表示に出さない。
 */
export async function statusLineCommand(deps: StatusLineDeps): Promise<number> {
	const input = await deps.readStdin(MAX_INPUT_BYTES);
	await saveClaudeRateLimits(
		deps.homeDir,
		input.toString("utf8"),
		deps.now(),
	).catch(() => undefined);
	const depth = Number(deps.env[DEPTH_ENV] ?? 0);
	const command = await originalCommand(deps, depth);
	return command === undefined
		? 0
		: deps.runStatusLine(command, input, { [DEPTH_ENV]: String(depth + 1) });
}
