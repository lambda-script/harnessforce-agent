import { readFile } from "node:fs/promises";
import { isObject } from "@harnessforce/agent-core/object";
import { printable } from "../shared/terminal.js";
import { isPresetName, type PresetName } from "./presets.js";

// client-collection-control.md「非対話の導入と、組織が配る構成」: 利用者用のIngestKeyの端末へ組織が配る構成。
// `preset`は構成の画面の選択肢を1つに絞り、`workspaces`はGitHubのownerごとに送るWorkspaceを1つに決める。
// どちらも利用者の回答の代わりにはならない（配られた構成だけでは送らない）。
// agentの設定の口（managed settingsの`env`）は端末から直接打つ`harnessforce login`に届かないため、CLIが自分で読む。

export type ManagedFile =
	| { kind: "absent" }
	| {
			kind: "ok";
			preset: PresetName | undefined;
			// 小文字のGitHubのownerから、送るWorkspaceのid。
			workspaces: ReadonlyMap<string, string>;
	  }
	// 読めない、形が違う。判定はfileが無い端末と同じに読み、構成を選ぶ操作（login、`config preset`）は止め、
	// `harnessforce status`が読めないことを示す。
	| { kind: "invalid" };

const MANAGED_FILE_ABSENT: ManagedFile = { kind: "absent" };

// macOSとLinuxだけ。Windowsでは読まない（同節）。
export const managedFileFor = (
	platform: NodeJS.Platform,
): string | undefined =>
	platform === "win32" ? undefined : "/etc/harnessforce/managed.json";

// GitHubのownerの名前（英数字とhyphen）。空白や`/`を含む誤記を、どのrepositoryにも当たらない値として通さない。
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

function parseWorkspaces(value: unknown): Map<string, string> | undefined {
	if (value === undefined) return new Map();
	if (!isObject(value)) return undefined;
	const workspaces = new Map<string, string>();
	for (const [owner, workspaceId] of Object.entries(value)) {
		if (!OWNER.test(owner)) return undefined;
		if (typeof workspaceId !== "string" || workspaceId === "") return undefined;
		// 大文字と小文字だけが違うownerは、どちらの値を使うかを決められない。
		if (workspaces.has(owner.toLowerCase())) return undefined;
		workspaces.set(owner.toLowerCase(), workspaceId);
	}
	return workspaces;
}

export function parseManagedFile(text: string): ManagedFile {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { kind: "invalid" };
	}
	if (!isObject(value)) return { kind: "invalid" };
	const { preset } = value;
	if (preset !== undefined && !isPresetName(preset)) return { kind: "invalid" };
	const workspaces = parseWorkspaces(value.workspaces);
	if (workspaces === undefined) return { kind: "invalid" };
	return { kind: "ok", preset, workspaces };
}

export async function readManagedFile(
	path: string | undefined,
): Promise<ManagedFile> {
	if (path === undefined) return MANAGED_FILE_ABSENT;
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT"
			? MANAGED_FILE_ABSENT
			: { kind: "invalid" };
	}
	return parseManagedFile(text);
}

// `github.com/<owner>/<name>`のownerに配られたWorkspace。配られていない、またはfileが無いか読めなければundefined。
export function pinnedWorkspaceOf(
	managed: ManagedFile,
	repository: string,
): string | undefined {
	if (managed.kind !== "ok") return undefined;
	const owner = repository.split("/")[1];
	return owner === undefined ? undefined : managed.workspaces.get(owner);
}

/** `harnessforce status`と`harnessforce config preset`が示す、配られた値の行。fileが無ければ空。 */
export function managedLines(managed: ManagedFile): string[] {
	if (managed.kind === "absent") return [];
	if (managed.kind === "invalid")
		return [
			"/etc/harnessforce/managed.json cannot be read, so its preset and Workspaces are not applied, and no preset can be chosen until it is fixed",
		];
	return [
		...(managed.preset === undefined
			? []
			: [
					`preset is limited to ${managed.preset} (/etc/harnessforce/managed.json)`,
				]),
		...[...managed.workspaces].map(
			([owner, workspaceId]) =>
				`repositories of ${printable(owner)} send to Workspace ${printable(workspaceId)} only (/etc/harnessforce/managed.json)`,
		),
	];
}
