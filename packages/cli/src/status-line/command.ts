import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { saveClaudeRateLimits } from "@harnessforce/agent-core/claude-rate-limits";
import { isObject } from "@harnessforce/agent-core/object";

// catch-layers.md「Weekly limit」: Claude CodeのstatusLineを包むcommand。端末の設定に残るため、消さない。
// 名前は退役した`harnessforce usage-limits`で始めない（loginがそれを古いものとして戻すため）。
const STATUS_LINE_COMMAND = "harnessforce status-line";

// statusLineの入力はsessionの状態のJSONで、これより大きいものは読まない。
const MAX_INPUT_BYTES = 1024 * 1024;

export type StatusLineDeps = {
	homeDir: string;
	now: () => Date;
	readStdin: (maxBytes: number) => Promise<Buffer>;
	// 利用者のcommandをshellで実行する。出力は利用者の端末へそのまま渡り、終了コードを返す。
	runStatusLine: (command: string, input: Buffer) => Promise<number>;
};

// 包む前のstatusLineのcommand。記録が無い、読めない場合と、自身を指す場合はundefined。
async function originalCommand(homeDir: string): Promise<string | undefined> {
	try {
		const record: unknown = JSON.parse(
			await readFile(
				join(homeDir, ".harnessforce", "status-line.json"),
				"utf8",
			),
		);
		if (!isObject(record) || !isObject(record.original)) return undefined;
		const { command } = record.original;
		return typeof command === "string" &&
			!command.startsWith(STATUS_LINE_COMMAND)
			? command
			: undefined;
	} catch {
		return undefined;
	}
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
	const command = await originalCommand(deps.homeDir);
	return command === undefined ? 0 : deps.runStatusLine(command, input);
}
