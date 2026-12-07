import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import type { CapturedRequest } from "@harnessforce/test-support/egress/receiver";
import type { EgressScenario } from "@harnessforce/test-support/egress/scenarios";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { startLoopback } from "../../src/login/loopback.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import { CONTEXT, type EgressFixture, egressFixture } from "./fixture.js";

export { CONTEXT };

// client-collection-control.md「送信の実物の回帰test」: 組み合わせ1つ分の端末。一時のhomeで`harnessforce login`を
// 手元の受け口へ行い、本物のgitのrepositoryでCLIを動かす。HTTPは差し替えず、受け口が受けた要求で判定する。

export type EgressDevice = EgressFixture & {
	run(
		argv: string[],
		options?: { stdin?: unknown; cwd?: string; env?: Record<string, string> },
	): ReturnType<typeof runCli>;
	// loginの後に受け口へ届いた要求。
	sessionRequests(): CapturedRequest[];
	readHome(...segments: string[]): string;
};

export async function egressDevice(
	scenario: EgressScenario,
): Promise<EgressDevice> {
	const { hf, home, sessionCwd, otherCwd } = await egressFixture(scenario);

	const { keychain } = fakeKeychain();
	const hookTmpDir = tempDir("hf-egress-tmp-");
	const gitRunner = (excludeTarget: boolean) =>
		createGitRunner({
			platform: process.platform,
			env: process.env,
			processCwd: process.cwd(),
			excludeTarget,
		});
	const run: EgressDevice["run"] = (argv, options = {}) =>
		runCli(argv, {
			homeDir: home,
			defaultUrl: hf.url,
			keychain,
			cwd: options.cwd ?? sessionCwd,
			env: options.env ?? {},
			git: gitRunner(false),
			hookGit: gitRunner(true),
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
				callback.searchParams.set("code", hf.loginCode(CONTEXT.workspaceId));
				callback.searchParams.set(
					"state",
					authorization.searchParams.get("state") ?? "",
				);
				void fetch(callback, { redirect: "manual" }).catch(() => {});
				return true;
			},
		});

	const login = await run(["login"]);
	if (login.code !== 0)
		throw new Error(`login to the fake Harnessforce failed: ${login.err}`);
	const before = hf.receiver.requests.length;

	return {
		hf,
		home,
		sessionCwd,
		otherCwd,
		run,
		sessionRequests: () => hf.receiver.requests.slice(before),
		readHome: (...segments) => readFileSync(join(home, ...segments), "utf8"),
	};
}
