import { execFile } from "node:child_process";
import {
	type FixedCliContext,
	fixedCommand,
	helperFormOf,
	otelHeadersHelperFor,
	readFixedEntry,
} from "@harnessforce/agent-core/cli-location";
import {
	commandLineFor,
	findCommand,
} from "@harnessforce/agent-core/process/lookup";
import {
	type HelperState,
	otelHeadersHelperState,
} from "@harnessforce/agent-core/telemetry-settings";
import {
	readUserSettings,
	userSettingsPath,
	writeUserSettings,
} from "../shared/settings.js";
import { printable } from "../shared/terminal.js";

// onboarding.md「harnessforce status」の「hookが使うCLI」。Node.jsの版を切り替えてCLIがPATHから消えると、
// hookと`otelHeadersHelper`が気付かれずに止まるため、利用者とsetupが確かめられるようにする。

type HookCli = { path: string; version: string | null };

// pluginのhookと同じ規則で見つけたCLIと、`--version`の出力。見つからなければundefined。
export type HookCliReader = () => Promise<HookCli | undefined>;

export type HookCliReport = {
	hookCli: HookCli | null;
	otelHeadersHelper: HelperState | null;
	// 文字の出力で、古いagentの行の後に置く行。
	lines: string[];
	// `otelHeadersHelper`を書き換えたときの行。`--json`ではstderrへ書く。
	rewritten?: string;
};

type Deps = {
	context: FixedCliContext;
	cwd: string;
	readHookCli: HookCliReader;
};

const VERSION_TIMEOUT_MS = 1000;
const VERSION = /\d+\.\d+\.\d+/;

// 名前の形の`otelHeadersHelper`を、起動用のscriptが今のCLIを指していれば固定の場所の形へ書き換える。
async function rewriteNameHelper(
	context: FixedCliContext,
	path: string,
): Promise<string | undefined> {
	const current = await readUserSettings(path);
	if (current.kind !== "ok") return undefined;
	if (helperFormOf(current.settings.otelHeadersHelper, context) !== "name")
		return undefined;
	const command = await fixedCommand(context);
	if (command === undefined) return undefined;
	try {
		await writeUserSettings(path, {
			...current.settings,
			otelHeadersHelper: otelHeadersHelperFor(command),
		});
	} catch {
		return undefined;
	}
	return `Claude Code now runs Harnessforce from ${printable(command)}, so it keeps working when you change your Node.js version. Restart Claude Code to apply`;
}

export async function checkHookCli(deps: Deps): Promise<HookCliReport> {
	const settingsPath = userSettingsPath(deps.context.env, deps.context.homeDir);
	const rewritten = await rewriteNameHelper(deps.context, settingsPath);
	const hookCli = (await deps.readHookCli()) ?? null;
	const helper =
		(await otelHeadersHelperState({
			userSettingsPath: settingsPath,
			context: deps.context,
			lookup: {
				platform: deps.context.platform,
				env: deps.context.env,
				bases: [deps.cwd],
			},
		})) ?? null;
	const lines = [
		hookCli
			? `Harnessforce hooks use CLI ${hookCli.version ?? "unknown"} at ${printable(hookCli.path)}`
			: "Harnessforce hooks cannot find the CLI",
	];
	if (helper === "unresolved") {
		// unresolvedはsettingsを読めて`harnessforce login`の書く形の文字列を持つ場合だけ返る。
		const current = await readUserSettings(settingsPath);
		const value =
			current.kind === "ok" ? String(current.settings.otelHeadersHelper) : "";
		lines.push(
			`Claude Code cannot run the otelHeadersHelper \`${printable(value)}\` (command not found). Run \`harnessforce login\` again`,
		);
	}
	return {
		hookCli,
		otelHeadersHelper: helper,
		lines,
		...(rewritten ? { rewritten } : {}),
	};
}

type RunVersion = (file: string, args: readonly string[]) => Promise<string>;

const runVersion: RunVersion = (file, args) =>
	new Promise((resolve) => {
		execFile(
			file,
			args,
			{
				encoding: "utf8",
				timeout: VERSION_TIMEOUT_MS,
				killSignal: "SIGKILL",
				windowsHide: true,
			},
			(error, stdout) => resolve(error ? "" : stdout),
		);
	});

async function fixedCli(options: {
	context: FixedCliContext;
	execPath: string;
}) {
	const entry = await readFixedEntry(options.context);
	return entry === undefined
		? undefined
		: {
				path: entry,
				command: { file: options.execPath, args: [entry, "--version"] },
			};
}

// correlation.md「実行環境」: PATHで見つけたCLI、無ければCLIの固定の場所の`cli.json`のCLIを、自身のNode.jsで起動する。
export function createHookCliReader(options: {
	context: FixedCliContext;
	cwd: string;
	execPath: string;
	run?: RunVersion;
}): HookCliReader {
	const run = options.run ?? runVersion;
	return async () => {
		const lookup = {
			platform: options.context.platform,
			env: options.context.env,
			bases: [options.cwd],
			execPath: options.execPath,
		};
		const file = await findCommand("harnessforce", lookup);
		const fromPath =
			file === undefined
				? undefined
				: await commandLineFor(file, ["--version"], lookup);
		// 起動したCLIのpathを示す。PATHのfileを起動できない（Windowsの`%`や`!`を含む.cmd）ときは`cli.json`へ落ちる。
		const found =
			file !== undefined && fromPath
				? { path: file, command: fromPath }
				: await fixedCli(options);
		if (!found) return undefined;
		const stdout = await run(found.command.file, found.command.args);
		return {
			path: found.path,
			version: stdout.match(VERSION)?.[0] ?? null,
		};
	};
}
