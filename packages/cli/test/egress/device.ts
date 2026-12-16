import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	createGitRunner,
	type RunGit,
} from "@harnessforce/agent-core/process/git";
import type { CapturedRequest } from "@harnessforce/test-support/egress/receiver";
import type { EgressScenario } from "@harnessforce/test-support/egress/scenarios";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import type { PresetName } from "../../src/config/presets.js";
import { startLoopback } from "../../src/login/loopback.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import {
	CONTEXT,
	dropPresetAfterLogin,
	type EgressFixture,
	egressFixture,
} from "./fixture.js";

export { CONTEXT };

// client-collection-control.md「送信の実物の回帰test」: 組み合わせ1つ分の端末。一時のhomeで`harnessforce login`を
// 手元の受け口へ行い、本物のgitのrepositoryでCLIを動かす。HTTPは差し替えず、受け口が受けた要求で判定する。

export type EgressDevice = EgressFixture & {
	run(
		argv: string[],
		options?: { stdin?: unknown; cwd?: string; env?: Record<string, string> },
	): ReturnType<typeof runCli>;
	// 手元の受け口のWorkspaceへloginする。
	login(workspaceId: string): Promise<void>;
	// 最初のloginの後に受け口へ届いた要求。
	sessionRequests(): CapturedRequest[];
	readHome(...segments: string[]): string;
};

// 同じ読み取りは、本物のgitを1回だけ起動して答える。CLIを動かし始めた後に、repositoryを変えないtestで使う。
// 1つのtestがCLIを7回ほど動かし、そのたびに同じrepositoryを読む。Windowsではgitの1回の起動に50〜80msかかる。
function readingOnce(git: RunGit): RunGit {
	const results = new Map<string, ReturnType<RunGit>>();
	return (cwd, args) => {
		const key = JSON.stringify([cwd, args]);
		const result = results.get(key) ?? git(cwd, args);
		results.set(key, result);
		return result;
	};
}

export async function egressDevice(
	scenario: EgressScenario,
	// 既定のWorkspaceに足すものと、loginするWorkspaceの順。既定は、既定のWorkspaceへの1回だけ。
	options: Parameters<typeof egressFixture>[1] & {
		logins?: readonly string[];
		// loginの前に`harnessforce config preset <name>`で選ぶ構成。新しい端末の選び方を再現する。
		presetBeforeLogin?: PresetName;
		// `harnessforce login`に足す引数（setupが渡す`--preset`など）。
		loginArgs?: readonly string[];
	} = {},
): Promise<EgressDevice> {
	const {
		logins = [CONTEXT.workspaceId],
		presetBeforeLogin,
		loginArgs = [],
		...extra
	} = options;
	const fixture = await egressFixture(scenario, extra);
	const { hf, home, sessionCwd } = fixture;
	let loginWorkspaceId = CONTEXT.workspaceId;

	const { keychain } = fakeKeychain();
	const hookTmpDir = tempDir("hf-egress-tmp-");
	const gitRunner = (excludeTarget: boolean) =>
		readingOnce(
			createGitRunner({
				platform: process.platform,
				env: process.env,
				processCwd: process.cwd(),
				excludeTarget,
			}),
		);
	const git = gitRunner(false);
	const hookGit = gitRunner(true);
	const run: EgressDevice["run"] = (argv, options = {}) =>
		runCli(argv, {
			homeDir: home,
			defaultUrl: hf.url,
			keychain,
			cwd: options.cwd ?? sessionCwd,
			env: options.env ?? {},
			git,
			hookGit,
			hookTmpDir,
			platform: process.platform,
			readStdin: async () =>
				Buffer.from(
					options.stdin === undefined ? "" : JSON.stringify(options.stdin),
				),
			// 既定のport（8080）は、並行して動くほかのtestのloginとぶつかる。空いたportで待ち受ける。
			startLoopback: (options) => startLoopback({ ...options, port: 0 }),
			openBrowser: async (url) => {
				const authorization = new URL(url);
				const callback = new URL(
					authorization.searchParams.get("redirect_uri") ?? "",
				);
				callback.searchParams.set("code", hf.loginCode(loginWorkspaceId));
				callback.searchParams.set(
					"state",
					authorization.searchParams.get("state") ?? "",
				);
				void fetch(callback, { redirect: "manual" }).catch(() => {});
				return true;
			},
		});

	const login: EgressDevice["login"] = async (workspaceId) => {
		loginWorkspaceId = workspaceId;
		const result = await run(["login", ...loginArgs]);
		if (result.code !== 0)
			throw new Error(`login to the fake Harnessforce failed: ${result.err}`);
	};
	if (presetBeforeLogin !== undefined) {
		const chosen = await run(["config", "preset", presetBeforeLogin]);
		if (chosen.code !== 0)
			throw new Error(`choosing the preset failed: ${chosen.err}`);
	}
	for (const workspaceId of logins) await login(workspaceId);
	dropPresetAfterLogin(scenario, home);
	const before = hf.receiver.requests.length;

	return {
		...fixture,
		run,
		login,
		sessionRequests: () => hf.receiver.requests.slice(before),
		readHome: (...segments) => readFileSync(join(home, ...segments), "utf8"),
	};
}
