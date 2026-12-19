import { execFile, spawn } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { syncFixedCli } from "@harnessforce/agent-core/cli-location";
import { managedDirFor } from "@harnessforce/agent-core/managed";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import {
	spawnSelf,
	takeStashedRuntimeEnv,
} from "@harnessforce/agent-core/process/runtime-env";
import { isCodexMcpNotReady } from "@harnessforce/agent-core/self-count-guard";
import {
	createProcessReader,
	findAgentProcess,
} from "./allow/agent-process.js";
import { hasMarker } from "./collect/marker.js";
import { managedFileFor } from "./config/managed-file.js";
import type { Keychain } from "./credentials/keychain.js";
import { createOsKeychain } from "./credentials/os-keychain.js";
import {
	createSecretServiceLock,
	sessionBusAddress,
} from "./credentials/secret-service-lock.js";
import { createSecretServiceProcess } from "./credentials/secret-service-process.js";
import { createPeerLookup } from "./forward/peer.js";
import { isPortFree } from "./forward/port.js";
import { codexManagedDirFor } from "./hook/codex-config.js";
import { createImportGit } from "./import/repository.js";
import { openBrowser } from "./login/browser.js";
import { startLoopback } from "./login/loopback.js";
import { run } from "./main.js";
import { relaunchHf } from "./relaunch.js";
import { launchAgent } from "./run/process.js";
import { createAgentRun } from "./shared/agent-plugins.js";
import { createAgentVersionReader } from "./status/agent-versions.js";
import { createHookCliReader } from "./status/hook-cli.js";
import { createProcessIo } from "./top/process-io.js";

// buildが書く既定の接続先（scripts/build-config.mjs）。distのbin.jsと同じdirectoryにある。
const require = createRequire(import.meta.url);
const { url: defaultUrl, isDefault } = require("./build-config.json") as {
	url: string;
	isDefault: boolean;
};
// correlation.md「CLI」: 待ち受けを始めてから5分以内にcallbackが来なければ終える。
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;

// `harnessforce collect setup codex`の`git config --global`の上限。
const GIT_CONFIG_TIMEOUT_MS = 5000;

// `codex mcp list --json`は設定済みのserverの認証の状態を、通信せずに返す。SessionStartのhookを待たせない上限で打ち切る。
const MCP_STATUS_TIMEOUT_MS = 4000;
const readCodexMcpNotReady = (env: NodeJS.ProcessEnv): Promise<boolean> =>
	new Promise((resolve) => {
		execFile(
			"codex",
			["mcp", "list", "--json"],
			{
				encoding: "utf8",
				env,
				timeout: MCP_STATUS_TIMEOUT_MS,
				killSignal: "SIGKILL",
				windowsHide: true,
			},
			(_error, stdout) => resolve(isCodexMcpNotReady(stdout)),
		);
	});

/**
 * `harnessforce`のprocessの入口。keychainだけは差し替えられる: 送信の実物の回帰test（scripts/egress）が、利用者のOSのkeychainに
 * 触れずに実物のagentでCLIを動かすためである。公開する`bin`は差し替えない。
 */
export async function main(
	overrides: { keychain?: Keychain } = {},
): Promise<void> {
	const argv = process.argv.slice(2);
	// 起動し直す前のprocessが取り除いた実行時の変数。agentとブラウザを開くcommandの環境へだけ戻す。
	const restoredEnv = takeStashedRuntimeEnv(process.env, process.platform);
	const relaunched = await relaunchHf(argv, {
		platform: process.platform,
		env: process.env,
		spawnSelf,
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
		isCodexCloud: () => hasMarker(homedir()),
	});

	const fixedCli = {
		platform: process.platform,
		env: process.env,
		homeDir: homedir(),
	};
	// correlation.md「CLIの固定の場所」: どのcommandでも起動の直後に、固定の場所を、PATHのCLI、残っている固定の場所のCLI、
	// 自身のうち向けない条件に当たらない最初のものへ向ける。失敗にせず、終了コードと出力を変えない。
	// 起動し直す場合は、起動し直したprocessが行う。
	if (relaunched === undefined)
		await (async () =>
			syncFixedCli({
				context: fixedCli,
				selfEntry: await realpath(fileURLToPath(import.meta.url)),
				processCwd: process.cwd(),
			}))().catch(() => undefined);

	process.exitCode =
		relaunched ??
		(await run(argv, {
			env: process.env,
			keychain:
				overrides.keychain ??
				createOsKeychain({
					platform: process.platform,
					// native moduleは使う時だけ読み込み、読めない端末ではkeychainが使えないものとして扱う。
					load: () => import("@napi-rs/keyring"),
					secretService: createSecretServiceProcess({
						execPath: process.execPath,
						resolveKeyring: () => require.resolve("@napi-rs/keyring"),
						lock: createSecretServiceLock({
							address: sessionBusAddress(process.env),
							uid: process.getuid?.() ?? 0,
							readComm: (pid) => readFile(`/proc/${pid}/comm`, "utf8"),
						}),
					}),
				}),
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
			endStdout: () =>
				new Promise<void>((resolve) => process.stdout.end(() => resolve())),
			fetch: (url, init) => fetch(url, init),
			lookupFetch: (url, init) => fetch(url, init),
			openBrowser: (url) =>
				openBrowser(url, {
					platform: process.platform,
					env: process.env,
					cwd: process.cwd(),
					restoredEnv,
				}),
			startLoopback,
			homeDir: homedir(),
			managedDir: managedDirFor(process.platform),
			managedFile: managedFileFor(process.platform),
			defaultUrl,
			devBuild: !isDefault,
			callbackTimeoutMs: CALLBACK_TIMEOUT_MS,
			cwd: process.cwd(),
			// shebangで起動されたとき、nodeへ渡るのはPATHから解決した`harnessforce`の絶対path。
			selfPath: process.argv[1] as string,
			git: createGitRunner({
				platform: process.platform,
				env: process.env,
				processCwd: process.cwd(),
				excludeTarget: false,
			}),
			now: () => new Date(),
			platform: process.platform,
			restoredEnv,
			launch: (launch) =>
				launchAgent(launch, {
					platform: process.platform,
					env: process.env,
					cwd: process.cwd(),
					tmpDir: tmpdir(),
				}),
			importGit: createImportGit(process.platform, process.env, process.cwd()),
			hookGit: createGitRunner({
				platform: process.platform,
				env: process.env,
				processCwd: process.cwd(),
				excludeTarget: true,
			}),
			hookTmpDir: tmpdir(),
			nodeVersion: process.versions.node,
			isPortFree,
			// 対話できる端末（stdinとstdoutがTTY）でだけ、選ばれていない項目を聞く。
			ask:
				process.stdin.isTTY && process.stdout.isTTY
					? async (question) => {
							const lines = createInterface({
								input: process.stdin,
								output: process.stdout,
							});
							// stdinが閉じられる（Ctrl-D）と`question`は決着しない。答えの無いものとして終え、止める理由を示す。
							const closed = new Promise<undefined>((resolve) =>
								lines.once("close", () => resolve(undefined)),
							);
							try {
								return await Promise.race([lines.question(question), closed]);
							} catch {
								return undefined;
							} finally {
								lines.close();
							}
						}
					: undefined,
			forwardSelf: {
				execPath: process.execPath,
				args: [...process.execArgv, process.argv[1] as string],
			},
			readProcess: createProcessReader(process.platform, process.env),
			peerLookup: createPeerLookup(process.platform, process.env),
			spawnBackground: (args) => {
				try {
					// 親のprocess（hookやhelper）の終了を待たせないよう、端末と入出力から切り離す。
					spawn(
						process.execPath,
						[...process.execArgv, process.argv[1] as string, ...args],
						{ detached: true, stdio: "ignore", windowsHide: true },
					).unref();
				} catch {
					// 起動できなくても、次の実行がもう一度試みる。
				}
			},
			agentProcess: () =>
				findAgentProcess(
					process.ppid,
					createProcessReader(process.platform, process.env),
					process.argv[1] ?? "",
				),
			isMcpNotReady: () => readCodexMcpNotReady(process.env),
			pid: process.pid,
			isAlive: (pid) => {
				try {
					process.kill(pid, 0);
					return true;
				} catch (error) {
					return (error as NodeJS.ErrnoException).code === "EPERM";
				}
			},
			execGit: (args) =>
				new Promise((resolve) => {
					execFile(
						"git",
						[...args],
						{
							env: process.env,
							timeout: GIT_CONFIG_TIMEOUT_MS,
							windowsHide: true,
						},
						(error, stdout) => resolve({ ok: !error, stdout: String(stdout) }),
					);
				}),
			spawnWatcher: () => {
				try {
					// agent-coverage.md「cloudの動作」: 常駐は環境のproxyを通して送る。起動し直さずに済むよう、最初から付ける。
					spawn(
						process.execPath,
						[
							...process.execArgv,
							process.argv[1] as string,
							"collect",
							"--watch",
						],
						{
							detached: true,
							stdio: "ignore",
							env: { ...process.env, NODE_USE_ENV_PROXY: "1" },
						},
					).unref();
				} catch {
					// 起動できなくても、BASH_ENVのscriptが起動し直す。
				}
			},
			codexManagedDir: codexManagedDirFor(process.platform, process.env),
			sleep: (ms) => delay(ms),
			top: createProcessIo(),
			// 版を読むだけなので、agentを動かすためのrestoredEnv（NODE_OPTIONSなど）は戻さない。
			hookCli: createHookCliReader({
				context: fixedCli,
				cwd: process.cwd(),
				execPath: process.execPath,
			}),
			agentVersion: createAgentVersionReader({
				platform: process.platform,
				env: process.env,
				cwd: process.cwd(),
			}),
			agentRun: createAgentRun({
				platform: process.platform,
				env: process.env,
				cwd: process.cwd(),
			}),
			readStdin: async (maxBytes) => {
				const chunks: Buffer[] = [];
				let size = 0;
				for await (const chunk of process.stdin) {
					chunks.push(chunk as Buffer);
					size += (chunk as Buffer).length;
					// 上限を超えたと分かれば、残りは読まない。
					if (size > maxBytes) break;
				}
				return Buffer.concat(chunks);
			},
		}));
}
