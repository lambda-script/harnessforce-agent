import { readFileSync } from "node:fs";

// correlation.md「端末に残るcommand」の台帳。行は消さず、鍵はcommandと置き場所の組。
// 置き場所は、利用者の設定なら`<file>:<鍵のpath>`（配列の位置を除き、`commandWindows`は`command`と同じ行）、
// pluginなら`plugin:<hooks|commands|skills>`。
export type Location = string;

type Versions = {
	package: "@harnessforce/cli" | "@harnessforce/claude-code-plugin";
	first: string;
	// 書いた、または起動した最後の版。今も書く、または今のpluginが起動するなら無い。
	// CLIが受け付け続けるcommandでも、今のpluginが起動をやめた行は現役のまま範囲を閉じる。
	last?: string;
};

// CLIから消した行は未知のcommandとして0以外で終わる。CLIに残した行は、定めた終了コードと出力で終わる。
type AfterRetirement =
	| { cli: "removed"; behavior: string }
	| { cli: "kept"; exitCode: number; stdout: string; behavior: string };

type ActiveRow = {
	command: string;
	location: Location;
	versions: Versions;
	status: "active";
};

type RetiredRow = {
	command: string;
	location: Location;
	versions: Versions;
	status: "retired";
	retiredIn: string;
	afterRetirement: AfterRetirement;
	// `harnessforce login`の移行。pluginの資産は端末の設定に残らないためnull。
	migration: string | null;
};

export type LedgerRow = ActiveRow | RetiredRow;

const LEDGER_PATH = new URL("../../command-ledger.json", import.meta.url);

export const readLedger = (): LedgerRow[] =>
	(JSON.parse(readFileSync(LEDGER_PATH, "utf8")) as { rows: LedgerRow[] }).rows;

export const rowKey = (row: { command: string; location: Location }) =>
	`${row.command} @ ${row.location}`;

export const isSettingsLocation = (location: Location) =>
	!location.startsWith("plugin:");

export type WrittenCommand = { command: string; location: Location };

// 設定のfileの中で、先頭が`harnessforce login`の書くcommandの先頭である文字列を、台帳の書き方で返す。
export function writtenCommands(
	file: string,
	value: unknown,
	isOurHead: (head: string) => boolean,
	path: readonly string[] = [],
): WrittenCommand[] {
	if (typeof value === "string") {
		const [head = "", ...rest] = value.split(" ");
		if (!isOurHead(head)) return [];
		const keys = path.map((key) =>
			key === "commandWindows" ? "command" : key,
		);
		return [
			{
				command: ["harnessforce", ...rest].join(" "),
				location: `${file}:${keys.join(".")}`,
			},
		];
	}
	if (Array.isArray(value))
		return value.flatMap((entry) =>
			writtenCommands(file, entry, isOurHead, path),
		);
	if (typeof value === "object" && value !== null)
		return Object.entries(value).flatMap(([key, entry]) =>
			writtenCommands(file, entry, isOurHead, [...path, key]),
		);
	return [];
}
