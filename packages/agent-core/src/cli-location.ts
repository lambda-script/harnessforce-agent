import { randomUUID } from "node:crypto";
import {
	chmod,
	mkdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { posix, win32 } from "node:path";
import { isObject } from "./object.js";
import {
	findCommand,
	isInExcludedDirectory,
	type LookupContext,
	nodeScriptFor,
} from "./process/lookup.js";
import type { Env } from "./types.js";

// correlation.md「CLIの固定の場所」: Node.jsの版に依らない、CLIを起動するfileの置き場所。
// nvmとmiseはglobalのnpm packageを版ごとに分けるため、版を切り替えると`harnessforce`がPATHから消える。

export type FixedCliContext = {
	platform: NodeJS.Platform;
	env: Env;
	homeDir: string;
};

export const CLI_JSON = "cli.json";
const NAME_HELPER = "harnessforce otel-headers";
const OTEL_HEADERS = "otel-headers";
// 引用符とbackslashの扱いはshellごとに異なるため、どちらも要しない文字だけのpathを書く。
const SAFE_COMMAND = /^[A-Za-z0-9._/:-]+$/;
// .cmdの中で展開される文字。entryがこれを含むとscriptが別のfileを起動しうる。
const CMD_UNSAFE = /["%!\r\n]/;
// `npm exec`と`npx`の一時の導入先。消されうるため、端末のすべてのsessionが起動するCLIにしない。
const NPX_DIR = /(^|[\\/])_npx([\\/]|$)/;
const SCRIPT_MODE = 0o755;

const pathFor = (platform: NodeJS.Platform) =>
	platform === "win32" ? win32 : posix;

// Windowsの環境変数の名前は大文字と小文字を区別しない。
function envValue(env: Env, name: string, platform: NodeJS.Platform) {
	if (platform !== "win32") return env[name];
	const key = Object.keys(env).find((k) => k.toUpperCase() === name);
	return key === undefined ? undefined : env[key];
}

const absoluteFor = (value: string | undefined, platform: NodeJS.Platform) =>
	value && pathFor(platform).isAbsolute(value) ? value : undefined;

export function fixedCliDir({
	platform,
	env,
	homeDir,
}: FixedCliContext): string {
	if (platform === "win32") {
		const base =
			absoluteFor(envValue(env, "LOCALAPPDATA", platform), platform) ??
			win32.join(homeDir, "AppData", "Local");
		return win32.join(base, "harnessforce", "bin");
	}
	const base =
		absoluteFor(env.XDG_DATA_HOME, platform) ??
		posix.join(homeDir, ".local", "share");
	return posix.join(base, "harnessforce", "bin");
}

export function launcherPath(context: FixedCliContext): string {
	const name =
		context.platform === "win32" ? "harnessforce.cmd" : "harnessforce";
	return pathFor(context.platform).join(fixedCliDir(context), name);
}

const cliJsonPath = (context: FixedCliContext) =>
	pathFor(context.platform).join(fixedCliDir(context), CLI_JSON);

// 起動用のscriptの絶対pathを、端末の設定に書く形にしたもの。引用符を要する文字を含めばundefined。
function launcherCommand(context: FixedCliContext): string | undefined {
	const path = launcherPath(context);
	const command =
		context.platform === "win32" ? path.replaceAll("\\", "/") : path;
	return SAFE_COMMAND.test(command) ? command : undefined;
}

// 起動用のscriptの内容。PATHの`node`で起動するのは、Claude CodeとCodexがこのscriptを起動するためである。
// Windowsでは、cmd.exeが現在のdirectory（sessionのrepository）から`node`を探さないようにする。
export function launcherScript(
	entry: string,
	platform: NodeJS.Platform,
): string | undefined {
	if (platform === "win32")
		return CMD_UNSAFE.test(entry)
			? undefined
			: `@setlocal\r\n@set NoDefaultCurrentDirectoryInExePath=1\r\n@node "${entry}" %*\r\n`;
	return `#!/bin/sh\nexec node '${entry.replaceAll("'", "'\\''")}' "$@"\n`;
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return undefined;
	}
}

async function readCliJsonEntry(
	context: FixedCliContext,
): Promise<string | undefined> {
	try {
		const text = await readText(cliJsonPath(context));
		if (text === undefined) return undefined;
		const value: unknown = JSON.parse(text);
		// 知らない鍵は無視する。自動で更新されるpluginと利用者が更新するCLIの間の契約である。
		if (!isObject(value) || typeof value.entry !== "string") return undefined;
		return pathFor(context.platform).isAbsolute(value.entry)
			? value.entry
			: undefined;
	} catch {
		return undefined;
	}
}

// hookが起動するCLIのentry。`cli.json`が無い、形が違う、entryが通常のfileでなければundefined。
export async function readFixedEntry(
	context: FixedCliContext,
): Promise<string | undefined> {
	const entry = await readCliJsonEntry(context);
	return entry !== undefined && (await isFile(entry)) ? entry : undefined;
}

async function writeAtomic(path: string, text: string, mode?: number) {
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, text, { flag: "wx" });
		if (mode !== undefined) await chmod(temporary, mode);
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}

export type PointOutcome = "unchanged" | "written" | "unwritable";

// 固定の場所のfileがentryを指すようにする。内容が同じなら書かず、書けなければunwritableを返して失敗にしない。
// Windowsで.cmdに書けないentryは、hookが読む`cli.json`だけを書く。
export async function pointFixedCliAt(
	entry: string,
	context: FixedCliContext,
): Promise<PointOutcome> {
	const script = launcherScript(entry, context.platform);
	const json = `${JSON.stringify({ entry })}\n`;
	const scriptPath = launcherPath(context);
	const jsonPath = cliJsonPath(context);
	const [currentJson, currentScript] = await Promise.all([
		readText(jsonPath),
		readText(scriptPath),
	]);
	const writesScript = script !== undefined && currentScript !== script;
	// .cmdに書けないentryに替わったら、前のentryを指す起動用のscriptを残さない。
	const removesScript = script === undefined && currentScript !== undefined;
	if (currentJson === json && !writesScript && !removesScript)
		return "unchanged";
	try {
		await mkdir(fixedCliDir(context), { recursive: true });
		if (removesScript) await rm(scriptPath, { force: true });
		if (writesScript)
			await writeAtomic(
				scriptPath,
				script,
				context.platform === "win32" ? undefined : SCRIPT_MODE,
			);
		if (currentJson !== json) await writeAtomic(jsonPath, json);
		return "written";
	} catch {
		return "unwritable";
	}
}

type SyncOptions = {
	context: FixedCliContext;
	// 自身のentry。symbolic linkを解決した絶対path。
	selfEntry: string;
	// commandの解決の除外の基点（processの現在のdirectory）。
	processCwd: string;
	lookup?: Pick<LookupContext, "fs">;
};

async function realEntry(path: string): Promise<string | undefined> {
	try {
		return await realpath(path);
	} catch {
		return undefined;
	}
}

// correlation.md「CLIの固定の場所」の向ける先。PATHのCLI、残っている固定の場所のCLI、自身のうち、向けない条件に当たらない最初のもの。
export async function fixedEntryTarget({
	context,
	selfEntry,
	processCwd,
	lookup,
}: SyncOptions): Promise<string | undefined> {
	const lookupContext: LookupContext = {
		platform: context.platform,
		env: context.env,
		bases: [processCwd],
		...lookup,
	};
	const file = await findCommand("harnessforce", lookupContext);
	const script =
		file === undefined ? undefined : await nodeScriptFor(file, lookupContext);
	const candidates = [
		script && (await realEntry(script)),
		await readFixedEntry(context),
		selfEntry,
	];
	for (const candidate of candidates) {
		if (candidate === undefined) continue;
		const isEligible =
			!NPX_DIR.test(candidate) &&
			!(await isInExcludedDirectory(candidate, lookupContext)) &&
			(await isHarnessforceCli(candidate, context.platform));
		if (isEligible) return candidate;
	}
	return undefined;
}

const CLI_PACKAGE = "@harnessforce/cli";
// entryからpackage.jsonを探す深さ。`dist/bin.js`の2つ上で足りる。
const PACKAGE_SEARCH_DEPTH = 3;

// 同じbin名`harnessforce`を持つ別のpackage（correlation.md「コマンド名」）を、固定の場所に向けない。
async function isHarnessforceCli(
	entry: string,
	platform: NodeJS.Platform,
): Promise<boolean> {
	const path = pathFor(platform);
	let dir = path.dirname(entry);
	for (let depth = 0; depth < PACKAGE_SEARCH_DEPTH; depth++) {
		const text = await readText(path.join(dir, "package.json"));
		if (text !== undefined) {
			try {
				const manifest: unknown = JSON.parse(text);
				return isObject(manifest) && manifest.name === CLI_PACKAGE;
			} catch {
				return false;
			}
		}
		dir = path.dirname(dir);
	}
	return false;
}

// CLIの起動のたびに固定の場所を向け直す。失敗にしない。
export async function syncFixedCli(
	options: SyncOptions,
): Promise<PointOutcome> {
	const target = await fixedEntryTarget(options).catch(() => undefined);
	return target === undefined
		? "unchanged"
		: pointFixedCliAt(target, options.context);
}

// `harnessforce login`が書く`otelHeadersHelper`。固定の場所のcommandが無ければ名前の形とする。
export const otelHeadersHelperFor = (command: string | undefined): string =>
	command === undefined ? NAME_HELPER : `${command} ${OTEL_HEADERS}`;

export type HelperForm = "fixed" | "name";

// `harnessforce login`の書く2つの形のどちらか。どちらでもなければundefined（correlation.md「送信の健全性」）。
export function helperFormOf(
	value: unknown,
	context: FixedCliContext,
): HelperForm | undefined {
	if (value === NAME_HELPER) return "name";
	const command = launcherCommand(context);
	return command !== undefined && value === otelHeadersHelperFor(command)
		? "fixed"
		: undefined;
}

// 端末の設定に書く固定の場所のcommand。起動用のscriptが`cli.json`のentryを指していない、または
// 引用符を要するpathならundefinedとし、名前の形で書かせる（correlation.md「CLIの固定の場所」）。
export async function fixedCommand(
	context: FixedCliContext,
): Promise<string | undefined> {
	const command = launcherCommand(context);
	return command !== undefined && (await isFixedLauncherRunnable(context))
		? command
		: undefined;
}

// 固定の場所の形の設定を、Claude CodeとCodexが起動できるか。entryが通常のfileで、起動用のscriptがそれを指すこと。
export async function isFixedLauncherRunnable(
	context: FixedCliContext,
): Promise<boolean> {
	const entry = await readFixedEntry(context);
	if (entry === undefined) return false;
	const script = launcherScript(entry, context.platform);
	return (
		script !== undefined &&
		(await isFile(launcherPath(context))) &&
		(await readText(launcherPath(context))) === script
	);
}

// Codexのhookのcommandの先頭が、`harnessforce login`の書いたものか（correlation.md「harnessforce logout」）。
export function isLoginCommandHead(
	head: string,
	context: FixedCliContext,
): boolean {
	return (
		head === "harnessforce" ||
		head === "harnessforce.cmd" ||
		head === launcherCommand(context)
	);
}

// Codexのhookのcommandの先頭。Windowsでは`commandWindows`が使われる（correlation.md「Codex」）。
export function codexCommandHeads(
	command: string | undefined,
	platform: NodeJS.Platform,
): { command: string; commandWindows: string } {
	return platform === "win32"
		? { command: "harnessforce", commandWindows: command ?? "harnessforce.cmd" }
		: {
				command: command ?? "harnessforce",
				commandWindows: "harnessforce.cmd",
			};
}
