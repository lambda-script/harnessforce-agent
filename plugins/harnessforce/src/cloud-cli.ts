import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import {
	commandLineFor,
	findCommand,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";
import type { Scratchpad } from "./scratchpad.js";

// agent-coverage.md「Claude Codeのcloud」のCLIの導入。cloudのsessionの始めに背後で起動し、hookは終わりを待たない。
// 送信はhook自身が行うため、導入の前と失敗した環境でも、sessionの記録は欠けない。

export const CLI_PACKAGE = "@harnessforce/cli";
// repositoryの設定の環境変数が取得元を差し替えないよう、公開のregistryを引数で固定する。
const REGISTRY = "https://registry.npmjs.org/";
// repositoryの設定の環境変数は、`npm_config_@<scope>:registry`や`npm_config_userconfig`でも
// 依存の取得元を差し替えられ、取得したpackageのinstall scriptが動く。npmの設定は引数の分だけにする。
const withoutNpmSettings = (env: Env): Env =>
	Object.fromEntries(
		Object.entries(env).filter(([name]) => !/^npm_config_/i.test(name)),
	);

// 終了を記録できないまま止まった導入を、失敗とみなすまでの時間。
const INSTALL_DEADLINE_MS = 5 * 60 * 1000;

// 導入の終了コードをfileに残すための、hookから切り離して動くprocessの本体。
const RECORD_EXIT = `const { spawnSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const [result, verbatim, file, ...args] = process.argv.slice(1);
const run = spawnSync(file, args, { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: verbatim === "true" });
writeFileSync(result, String(run.status ?? 1));`;

export type InstallRequest = {
	// hookの入力のcwd。repositoryの中のnpmは起動しない。
	cwd: string;
	version: string;
	resultFile: string;
};

type InstallerOptions = {
	platform: NodeJS.Platform;
	env: Env;
	processCwd: string;
	homeDir: string;
	execPath: string;
};

// npmが見つからなければ、失敗の結果を書く。
export function createCliInstaller({
	platform,
	env,
	processCwd,
	homeDir,
	execPath,
}: InstallerOptions): (request: InstallRequest) => Promise<void> {
	return async ({ cwd, version, resultFile }) => {
		const context = { platform, env, bases: [processCwd, cwd] };
		const npm = await findCommand("npm", context);
		const command =
			npm === undefined
				? undefined
				: await commandLineFor(
						npm,
						[
							"install",
							"--global",
							`--registry=${REGISTRY}`,
							`--@harnessforce:registry=${REGISTRY}`,
							// HOMEを差し替えた先のnpmrcも読ませないため、存在しないfileを指す。npmは同じfileの2回読みを拒む。
							`--userconfig=${join(dirname(resultFile), "no-user-npmrc")}`,
							`--globalconfig=${join(dirname(resultFile), "no-global-npmrc")}`,
							`${CLI_PACKAGE}@>=${version}`,
						],
						context,
						{ quoteArgs: true },
					);
		if (!command) {
			await writeFile(resultFile, "1");
			return;
		}
		spawn(
			execPath,
			[
				"-e",
				RECORD_EXIT,
				resultFile,
				String(command.verbatim),
				command.file,
				...command.args,
			],
			// repositoryの.npmrcを読ませないため、home directoryで起動する。
			{
				cwd: homeDir,
				env: withoutNpmSettings(env),
				detached: true,
				stdio: "ignore",
				windowsHide: true,
			},
		)
			.on("error", () => {})
			.unref();
	};
}

const startedFile = (pad: Scratchpad) =>
	join(pad.dir, `cli-install-${pad.sessionId}.json`);
export const installResultFile = (pad: Scratchpad) =>
	join(pad.dir, `cli-install-${pad.sessionId}.exit`);
const toldMark = (pad: Scratchpad) =>
	join(pad.dir, `cli-install-told-${pad.sessionId}`);

const readText = (path: string) =>
	readFile(path, "utf8").catch(() => undefined);

// 開始時刻を控える。このsessionで既に起動していればfalse。
export const claimInstall = (pad: Scratchpad, now: Date) =>
	writeFile(
		startedFile(pad),
		JSON.stringify({ startedAt: now.toISOString() }),
		{ flag: "wx" },
	).then(
		() => true,
		() => false,
	);

// 導入が終わって失敗したか、期限を過ぎても終わらないか。起動していないsessionと、導入の途中はfalse。
export async function isInstallFailed(
	pad: Scratchpad,
	now: Date,
): Promise<boolean> {
	const started = await readText(startedFile(pad));
	if (started === undefined) return false;
	if ((await readText(installResultFile(pad))) !== undefined) return true;
	let value: unknown;
	try {
		value = JSON.parse(started);
	} catch {
		return false;
	}
	const startedAt =
		isObject(value) && typeof value.startedAt === "string"
			? Date.parse(value.startedAt)
			: Number.NaN;
	return now.getTime() - startedAt > INSTALL_DEADLINE_MS;
}

// 1行を示すのはsessionで1回だけ。
export const claimInstallNotice = (pad: Scratchpad) =>
	writeFile(toldMark(pad), "", { flag: "wx" }).then(
		() => true,
		() => false,
	);
