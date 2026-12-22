import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";

// catch-layers.md「Weekly limit」: Claude CodeのstatusLineを包むときと戻すときの形。端末の設定に残るため、commandの形は変えない。
// 名前は退役した`harnessforce usage-limits`で始めない（loginがそれを古いものとして戻すため）。
const ARGUMENT = " status-line";

type Settings = Record<string, unknown>;

// 包む前のstatusLine。`original`が無ければ、利用者はstatusLineを持っていなかった。
// `inner`は、他の道具が置き換えたstatusLineを包み直す前の`original`。その道具が`status-line`を呼び直したときに実行する。
type Wrapped = { original?: Settings; inner?: Settings };

// config directoryごとに`settings.json`が違うため、記録は`settings.json`のpathで分ける。
export type StatusLineRecord = Record<string, Wrapped>;

export const statusLineRecordPath = (homeDir: string) =>
	join(homeDir, ".harnessforce", "status-line.json");

export function parseStatusLineRecord(
	text: string | undefined,
): StatusLineRecord {
	try {
		const value: unknown = JSON.parse(text ?? "{}");
		// このfileは`harnessforce login`と`harnessforce logout`だけが書く。
		return isObject(value) ? (value as StatusLineRecord) : {};
	} catch {
		return {};
	}
}

export const readStatusLineRecord = async (
	homeDir: string,
): Promise<StatusLineRecord> =>
	parseStatusLineRecord(
		await readFile(statusLineRecordPath(homeDir), "utf8").catch(
			() => undefined,
		),
	);

export const commandOf = (statusLine: unknown): string | undefined =>
	isObject(statusLine) && typeof statusLine.command === "string"
		? statusLine.command
		: undefined;

export const isOurStatusLine = (
	statusLine: unknown,
	isOurHead: (head: string) => boolean,
): boolean => {
	const command = commandOf(statusLine);
	return (
		command !== undefined &&
		command.endsWith(ARGUMENT) &&
		isOurHead(command.slice(0, -ARGUMENT.length))
	);
};

export type WrapInput = {
	settings: Settings;
	settingsPath: string;
	record: StatusLineRecord;
	// 固定の場所のcommand。無ければ名前で書く。
	fixedCommand: string | undefined;
	isOurHead: (head: string) => boolean;
	// `--usage-limits on`を渡したlogin。他の道具が置き換えたstatusLineも包み直す。
	isRequested: boolean;
};

export type WrapResult = {
	settings: Settings;
	record: StatusLineRecord;
	// 他の道具が置き換えたstatusLineを、そのまま残した。
	isReplaced: boolean;
};

/**
 * user settingsのstatusLineを`harnessforce status-line`で包む。`command`以外の鍵は残す。一度包んだ後に他の道具が書き換えた
 * statusLineは、利用者の選択として残す（`isRequested`を除く）。commandの形でないstatusLineには触れない。
 */
export function wrapStatusLine(input: WrapInput): WrapResult {
	const { settings, settingsPath, record } = input;
	const current = settings.statusLine;
	const command = `${input.fixedCommand ?? "harnessforce"}${ARGUMENT}`;
	const wrapped = (next: StatusLineRecord): WrapResult => ({
		settings: {
			...settings,
			statusLine: {
				...(isObject(current) ? current : { type: "command" }),
				command,
			},
		},
		record: next,
		isReplaced: false,
	});
	if (isOurStatusLine(current, input.isOurHead)) return wrapped(record);
	const previous = record[settingsPath];
	if (previous !== undefined && !input.isRequested)
		return { settings, record, isReplaced: true };
	if (current !== undefined && commandOf(current) === undefined)
		return { settings, record, isReplaced: false };
	return wrapped({
		...record,
		[settingsPath]: {
			...(isObject(current) ? { original: current } : {}),
			...(previous?.original ? { inner: previous.original } : {}),
		},
	});
}

/** 包んだstatusLineを元へ戻す。自身のcommandでなければ、記録も含めて変えない（置き換えた道具が呼び直すことがある）。 */
export function unwrapStatusLine({
	settings,
	settingsPath,
	record,
	isOurHead,
}: Pick<WrapInput, "settings" | "settingsPath" | "record" | "isOurHead">): {
	settings: Settings;
	record: StatusLineRecord;
} {
	if (!isOurStatusLine(settings.statusLine, isOurHead))
		return { settings, record };
	const { statusLine: _ours, ...rest } = settings;
	const { [settingsPath]: wrapped, ...others } = record;
	return {
		settings: wrapped?.original
			? { ...rest, statusLine: wrapped.original }
			: rest,
		record: others,
	};
}
