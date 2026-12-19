import { execFile, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { markerPath } from "../../src/collect/marker.js";
import { bashEnvPath, gitHooksDir } from "../../src/collect/setup.js";
import { watchPidPath } from "../../src/collect/watch.js";
import { runCli } from "../support/cli.js";

// gitのhookとBASH_ENVのscriptは、POSIXのshellとbashで動く。
const onPosix = process.platform === "win32" ? it.skip : it;

// harnessforceの代わり: 受け取った引数とNODE_USE_ENV_PROXYを1行ずつ書く。
function fakeHarnessforce(dir: string) {
	const log = join(dir, "calls.log");
	const script = join(dir, "harnessforce");
	writeFileSync(
		script,
		`#!/bin/sh\necho "$* proxy=$NODE_USE_ENV_PROXY" >> '${log}'\n`,
	);
	chmodSync(script, 0o755);
	return {
		self: { execPath: "/bin/sh", args: [script] },
		calls: () =>
			existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
	};
}

// HOMEだけを差し替えた、本物のgit。`--global`はこのHOMEの`.gitconfig`を読み書きする。
const gitEnv = (home: string) => ({
	PATH: process.env.PATH ?? "",
	HOME: home,
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.test",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.test",
});
const realExecGit =
	(home: string) =>
	(args: readonly string[]): Promise<{ ok: boolean; stdout: string }> =>
		new Promise((resolve) =>
			execFile("git", [...args], { env: gitEnv(home) }, (error, stdout) =>
				resolve({ ok: !error, stdout: String(stdout) }),
			),
		);
const git = (home: string, cwd: string, ...args: string[]) =>
	spawnSync("git", args, {
		cwd,
		env: gitEnv(home),
		encoding: "utf8",
		// hookが自分を呼び続けても、testを止めずに落とす。
		timeout: 10_000,
		killSignal: "SIGKILL",
	});

async function setup(home: string, self: { execPath: string; args: string[] }) {
	const spawned: string[] = [];
	const r = await runCli(["collect", "setup", "codex"], {
		homeDir: home,
		forwardSelf: self,
		execGit: realExecGit(home),
		spawnWatcher: () => spawned.push("watch"),
		now: () => new Date("2026-12-20T01:00:00.000Z"),
	});
	return { ...r, spawned };
}

// 1秒待って、背後で起動したprocessが書き終えるのを待つ。
const settle = () => new Promise((resolve) => setTimeout(resolve, 1000));

describe("harnessforce collect setup codex", () => {
	onPosix(
		"writes the cloud marker, starts the collector, and points core.hooksPath at its hooks",
		async () => {
			const home = tempDir("hf-setup-home-");
			const fake = fakeHarnessforce(tempDir("hf-setup-bin-"));
			const r = await setup(home, fake.self);
			expect(r.code).toBe(0);
			expect(r.spawned).toEqual(["watch"]);
			expect(r.out).toContain(`BASH_ENV=${bashEnvPath(home)}`);
			expect(JSON.parse(readFileSync(markerPath(home), "utf8"))).toMatchObject({
				agent: "codex",
				vm_session_id: expect.stringMatching(/^cloud-/),
				created_at: "2026-12-20T01:00:00.000Z",
			});
			expect(
				git(home, home, "config", "--global", "core.hooksPath").stdout.trim(),
			).toBe(gitHooksDir(home));
			expect(readFileSync(join(home, ".bashrc"), "utf8")).toContain(
				bashEnvPath(home),
			);

			// 2回目は同じ印を保ち、`.bashrc`の行を重ねない。
			const before = readFileSync(markerPath(home), "utf8");
			await setup(home, fake.self);
			expect(readFileSync(markerPath(home), "utf8")).toBe(before);
			expect(
				readFileSync(join(home, ".bashrc"), "utf8").split(bashEnvPath(home))
					.length,
			).toBe(3);
		},
	);

	onPosix(
		"restarts the collector from BASH_ENV only when it is not running",
		async () => {
			const home = tempDir("hf-setup-home-");
			const fake = fakeHarnessforce(tempDir("hf-setup-bin-"));
			await setup(home, fake.self);
			const shell = () =>
				spawnSync("bash", ["-c", "true"], {
					env: {
						PATH: process.env.PATH ?? "",
						HOME: home,
						BASH_ENV: bashEnvPath(home),
					},
					encoding: "utf8",
				});

			expect(shell().status).toBe(0);
			await settle();
			expect(fake.calls()).toEqual(["collect --watch proxy=1"]);

			// 動いている常駐のpid（このtestのprocess）があれば起動しない。
			mkdirSync(join(home, ".harnessforce", "cloud"), { recursive: true });
			writeFileSync(watchPidPath(home), `${process.pid}\n`);
			expect(shell().status).toBe(0);
			await settle();
			expect(fake.calls()).toHaveLength(1);
		},
	);

	onPosix(
		"runs the repository's own hooks, keeps their exit code, and records each commit",
		async () => {
			const home = tempDir("hf-setup-home-");
			const fake = fakeHarnessforce(tempDir("hf-setup-bin-"));
			const repo = join(home, "workspace", "web");
			mkdirSync(repo, { recursive: true });
			expect(git(home, repo, "init", "-q", "-b", "main").status).toBe(0);
			const ran = join(home, "own-hooks.log");
			const hook = (name: string, body: string) => {
				const path = join(repo, ".git", "hooks", name);
				writeFileSync(path, `#!/bin/sh\n${body}\n`);
				chmodSync(path, 0o755);
			};
			hook("post-commit", `echo post-commit >> '${ran}'`);
			hook(
				"pre-commit",
				`echo pre-commit >> '${ran}'\n[ -f '${join(home, "block")}' ] && exit 1\nexit 0`,
			);
			await setup(home, fake.self);

			const commit = git(
				home,
				repo,
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"a",
			);
			expect(commit.status).toBe(0);
			await settle();
			expect(readFileSync(ran, "utf8").trim().split("\n")).toEqual([
				"pre-commit",
				"post-commit",
			]);
			expect(fake.calls()).toEqual(["collect --post-commit proxy=1"]);

			// 元のpre-commitの失敗はcommitを止める。
			writeFileSync(join(home, "block"), "");
			expect(
				git(home, repo, "commit", "-q", "--allow-empty", "-m", "b").status,
			).not.toBe(0);
		},
	);

	onPosix(
		"keeps calling the hooks of the core.hooksPath that was set before",
		async () => {
			const home = tempDir("hf-setup-home-");
			const fake = fakeHarnessforce(tempDir("hf-setup-bin-"));
			const previous = join(home, "team-hooks");
			mkdirSync(previous);
			const ran = join(home, "team.log");
			writeFileSync(
				join(previous, "post-commit"),
				`#!/bin/sh\necho team >> '${ran}'\n`,
			);
			chmodSync(join(previous, "post-commit"), 0o755);
			git(home, home, "config", "--global", "core.hooksPath", previous);
			const repo = join(home, "repo");
			mkdirSync(repo);
			git(home, repo, "init", "-q", "-b", "main");
			await setup(home, fake.self);
			// 2回目のsetupは、自分のdirectoryを前の値として扱わない。
			await setup(home, fake.self);

			git(home, repo, "commit", "-q", "--allow-empty", "-m", "a");
			await settle();
			expect(readFileSync(ran, "utf8").trim()).toBe("team");
			expect(fake.calls()).toEqual(["collect --post-commit proxy=1"]);

			// 印が消えた後のsetupも、自分のhookを呼び続けない。
			rmSync(markerPath(home));
			await setup(home, fake.self);
			expect(
				git(home, repo, "commit", "-q", "--allow-empty", "-m", "b").status,
			).toBe(0);
		},
	);
});
