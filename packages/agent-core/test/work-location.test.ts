import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createGitRunner } from "../src/process/git.js";
import {
	codexLocationStatePath,
	emptyLocationState,
	hasPendingWork,
	locationElements,
	observedDirectories,
	observePair,
	pendingWork,
	readLocationState,
	recordObservedWork,
	recordSessionStart,
	withHandled,
	withObservedCommits,
	withObservedPair,
	writeLocationState,
} from "../src/work-location.js";

const runGit = createGitRunner({
	platform: process.platform,
	env: process.env,
	processCwd: process.cwd(),
	excludeTarget: false,
	timeoutMs: 5000,
});

const git = (dir: string, ...args: string[]) =>
	execFileSync("git", ["-C", dir, ...args], {
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
		},
	});

// gitが返すworking treeのpath。Windowsでは長い名前と`/`で返り、realpathSyncの8.3形式の短い名前と`\`に一致しない。
const gitPath = (dir: string) => realpathSync.native(dir).replaceAll("\\", "/");

/** origin を持ち、`main`を checkout した root と、`eng-42-login`の worktree。 */
function checkoutWithWorktree() {
	const root = tempDir("hf-root-");
	execFileSync("git", ["init", "-q", "-b", "main", root]);
	git(root, "remote", "add", "origin", "git@github.com:Acme/Web.git");
	// sessionの開始より前に作ったcommit（`commit (initial)`）にする。reflogの時刻はcommitterの時刻である。
	execFileSync(
		"git",
		["-C", root, "commit", "-q", "--allow-empty", "-m", "init"],
		{
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "t",
				GIT_AUTHOR_EMAIL: "t@example.com",
				GIT_COMMITTER_NAME: "t",
				GIT_COMMITTER_EMAIL: "t@example.com",
				GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - 3600} +0000`,
			},
		},
	);
	const worktree = join(root, ".worktrees", "eng-42-login");
	git(root, "worktree", "add", "-q", "-b", "eng-42-login", worktree);
	mkdirSync(join(worktree, "src"));
	return { root, worktree };
}

describe("observedDirectories", () => {
	const cwd = "/repo";

	it("uses the cwd at the end of a turn for both agents", () => {
		expect(observedDirectories("claude_code", "stop", {}, cwd)).toEqual([cwd]);
		expect(observedDirectories("codex", "stop", {}, cwd)).toEqual([cwd]);
	});

	it("uses the new cwd of Claude Code when it changes", () => {
		expect(
			observedDirectories(
				"claude_code",
				"cwd-changed",
				{ old_cwd: "/repo", new_cwd: "/repo/.worktrees/a" },
				cwd,
			),
		).toEqual(["/repo/.worktrees/a"]);
		expect(
			observedDirectories("claude_code", "cwd-changed", { new_cwd: "a" }, cwd),
		).toEqual([]);
	});

	it("uses the parent of the file that Claude Code wrote or edited", () => {
		for (const tool_name of ["Write", "Edit"])
			expect(
				observedDirectories(
					"claude_code",
					"post-tool-use",
					{ tool_name, tool_input: { file_path: "/w/src/a.ts", content: "x" } },
					cwd,
				),
			).toEqual([dirname("/w/src/a.ts")]);
		expect(
			observedDirectories(
				"claude_code",
				"post-tool-use",
				{ tool_name: "Bash", tool_input: { command: "cd /w" } },
				cwd,
			),
		).toEqual([]);
		expect(
			observedDirectories(
				"claude_code",
				"post-tool-use",
				{ tool_name: "Edit", tool_input: { file_path: "src/a.ts" } },
				cwd,
			),
		).toEqual([]);
	});

	it("uses the parents of the files named in a Codex patch, resolving relative paths from the cwd", () => {
		const command = [
			"*** Begin Patch",
			"*** Update File: src/a.ts",
			"@@",
			"-*** Add File: not/a/header.ts",
			"+x",
			"*** Move to: lib/b.ts",
			"*** Add File: /w/docs/c.md",
			"+y",
			"*** Delete File: src/d.ts",
			"*** End Patch",
		].join("\n");
		expect(
			observedDirectories(
				"codex",
				"post-tool-use",
				{ tool_name: "apply_patch", tool_input: { command } },
				cwd,
			),
		).toEqual([resolve(cwd, "src"), resolve(cwd, "lib"), resolve("/w/docs")]);
		expect(
			observedDirectories(
				"codex",
				"post-tool-use",
				{ tool_name: "Bash", tool_input: { command } },
				cwd,
			),
		).toEqual([cwd]);
	});

	// correlation.md「sessionの作業位置」。Codexのshellのcommandはcommandごとのworking directoryで動き、Bashの
	// PostToolUseの`cwd`はそのdirectoryである。
	it("uses the cwd of a Codex Bash command, which is the command's working directory", () => {
		const codexBash = (
			command: unknown,
			commandCwd: string,
			platform: NodeJS.Platform = "linux",
		) =>
			observedDirectories(
				"codex",
				"post-tool-use",
				{ tool_name: "Bash", tool_input: { command } },
				commandCwd,
				platform,
			);
		expect(codexBash("git branch --show-current", "/work/other")).toEqual([
			"/work/other",
		]);
		expect(
			codexBash("cd /work/repo/.worktrees/eng-42 && ls", "/work/other"),
		).toEqual(["/work/repo/.worktrees/eng-42", "/work/other"]);
		expect(codexBash("cd /work/other && ls", "/work/other")).toEqual([
			"/work/other",
		]);
		expect(codexBash(["git", "status"], "/work/other")).toEqual([
			"/work/other",
		]);
		expect(codexBash("cd /w && ls", "C:\\work\\other", "win32")).toEqual([
			"C:\\work\\other",
		]);
	});

	// correlation.md「Bashのcommandの先頭のpath」。
	describe("the leading path of a Bash command", () => {
		const bash = (
			command: unknown,
			agent: "claude_code" | "codex" = "claude_code",
			platform: NodeJS.Platform = "linux",
		) =>
			observedDirectories(
				agent,
				"post-tool-use",
				{ tool_name: "Bash", tool_input: { command } },
				cwd,
				platform,
			);

		// parserはagentを問わない。Codexでは、これに入力の`cwd`が加わる（上）。
		it("reads the absolute path that the command first moves to", () => {
			expect(bash("cd /work/repo/.worktrees/eng-42 && pnpm test")).toEqual([
				"/work/repo/.worktrees/eng-42",
			]);
			expect(bash('git -C "/work/repo" status')).toEqual(["/work/repo"]);
		});

		it("accepts leading blanks, tabs, quotes and no blank before &&", () => {
			expect(bash(" \tcd\t/w&& ls")).toEqual(["/w"]);
			expect(bash("cd '/work/my repo' && ls")).toEqual(["/work/my repo"]);
			expect(bash('cd "/work/my repo"\t&& ls')).toEqual(["/work/my repo"]);
			expect(bash("git\t-C /w\tlog")).toEqual(["/w"]);
		});

		it.each([
			["empty single quotes", "cd '' && ls", []],
			["a backtick inside double quotes", 'cd "/work/a`b" && ls', []],
			["a backslash inside double quotes", 'cd "/work/a\\b" && ls', []],
			["a CR in an unquoted path", "cd /work/a\rb && ls", []],
			["a CR before &&", "cd /work/repo\r&& ls", []],
			["git -C with a single-quoted path", "git -C '/w' log", ["/w"]],
		])("reads %s at the boundary of the rules", (_, command, expected) => {
			expect(bash(command)).toEqual(expected);
		});

		it("reads only the first path of the command", () => {
			expect(bash("cd /a && cd /b && ls")).toEqual(["/a"]);
		});

		it.each([
			["a relative path", "cd ../repo && ls"],
			["a cd that is not first", "pnpm test && cd /work/repo"],
			["a variable", "cd $DIR && ls"],
			["a separator other than &&", "cd /work/repo; ls"],
			["no command after cd", "cd /work/repo"],
			["a home directory", "cd ~/repo && ls"],
			["a subshell", "(cd /work/repo && ls)"],
			["a backslash", "cd /work/my\\ repo && ls"],
			["a glob", "cd /work/* && ls"],
			["a variable in double quotes", 'cd "/work/$X" && ls'],
			["text after the quotes", "cd '/work/a'b && ls"],
			["a newline before &&", "cd /work/repo\n&& ls"],
			["git -C at the end", "git -C /work/repo"],
			["git -C with a relative path", "git -C repo status"],
			["git with another option first", "git --no-pager -C /w log"],
		])("observes nothing for %s", (_, command) => {
			expect(bash(command)).toEqual([]);
		});

		it("observes nothing when the command is not a string, or on Windows", () => {
			expect(bash(["cd", "/w", "&&", "ls"])).toEqual([]);
			expect(bash(undefined)).toEqual([]);
			expect(bash("cd /w && ls", "claude_code", "win32")).toEqual([]);
		});
	});
});

describe("observePair", () => {
	it("finds the repository and branch of the working tree that holds the directory", async () => {
		const { root, worktree } = checkoutWithWorktree();
		expect(await observePair(join(worktree, "src"), runGit)).toEqual({
			repository: "github.com/acme/web",
			branch: "eng-42-login",
		});
		expect(await observePair(root, runGit)).toEqual({
			repository: "github.com/acme/web",
			branch: "main",
		});
	});

	it("observes nothing outside git, on a detached HEAD, or in a missing directory", async () => {
		const { root } = checkoutWithWorktree();
		expect(await observePair(tempDir("hf-plain-"), runGit)).toBeUndefined();
		expect(await observePair(join(root, "missing"), runGit)).toBeUndefined();
		git(root, "checkout", "-q", "--detach");
		expect(await observePair(root, runGit)).toBeUndefined();
	});
});

describe("location state", () => {
	const pair = (branch: string) => ({
		repository: "github.com/acme/web",
		branch,
	});

	it("keeps at most ten distinct pairs", () => {
		let state = emptyLocationState();
		for (let i = 0; i < 12; i += 1)
			state = withObservedPair(state, pair(`b${i % 11}`));
		expect(state.pairs).toHaveLength(10);
		expect(withObservedPair(state, pair("b0")).pairs).toHaveLength(10);
	});

	const commit = (sha: string, repository = "github.com/acme/web") => ({
		repository,
		sha: sha.repeat(40),
		observed_at: "2026-12-11T00:00:00.000Z",
	});

	it("lists only what was not sent yet, and nothing after a 401", () => {
		const observed = withObservedCommits(
			withObservedPair(emptyLocationState(), pair("main")),
			[commit("a")],
		);
		expect(pendingWork(observed)).toEqual({
			pairs: [pair("main")],
			commits: [commit("a")],
		});
		const handled = withHandled(observed, [pair("main")], [commit("a")]);
		expect(hasPendingWork(handled)).toBe(false);
		expect(pendingWork(withObservedPair(handled, pair("topic")))).toEqual({
			pairs: [pair("topic")],
			commits: [],
		});
		expect(hasPendingWork({ ...observed, unauthorized: true })).toBe(false);
	});

	it("keeps a commit once and the hundred newest commits", () => {
		const shas = Array.from({ length: 101 }, (_, i) =>
			i.toString(16).padStart(40, "0"),
		);
		const once = withObservedCommits(emptyLocationState(), [commit("a")]);
		expect(withObservedCommits(once, [commit("a")])).toBe(once);
		const full = withObservedCommits(
			emptyLocationState(),
			shas.map((sha) => ({ ...commit("a"), sha })),
		);
		expect(full.commits).toHaveLength(100);
		expect(full.commits[0]?.sha).toBe(shas[1]);
	});

	it("puts every pair in each element and splits the commits by a hundred", () => {
		const item = { agent: "codex", sessionId: "s" } as const;
		const commits = Array.from({ length: 101 }, (_, i) => ({
			...commit("a"),
			sha: i.toString(16).padStart(40, "0"),
		}));
		const elements = locationElements(item, [pair("main")], commits);
		expect(elements.map((element) => element.commits?.length)).toEqual([
			100, 1,
		]);
		expect(elements.every((element) => element.locations.length === 1)).toBe(
			true,
		);
		expect(locationElements(item, [pair("main")], [])).toEqual([
			{ agent: "codex", agent_session_id: "s", locations: [pair("main")] },
		]);
		// 組の無い要素は作れない。
		expect(locationElements(item, [], [commit("a")])).toEqual([]);
	});

	it("reads a state file written before commits were recorded", async () => {
		const path = join(tempDir("hf-state-"), "locations-s.json");
		writeFileSync(
			path,
			JSON.stringify({
				pairs: [pair("main")],
				sent: [],
				unauthorized: false,
				allowed: ["github.com/acme/web"],
				withheld: [],
			}),
		);
		expect(await readLocationState(path)).toEqual({
			...emptyLocationState(),
			pairs: [pair("main")],
		});
	});

	it("reads back what it wrote and treats a broken file as empty", async () => {
		const path = join(tempDir("hf-state-"), "locations-s.json");
		expect(await readLocationState(path)).toEqual(emptyLocationState());
		const state = withObservedPair(emptyLocationState(), pair("main"));
		await writeLocationState(path, state);
		expect(await readLocationState(path)).toEqual(state);
		writeFileSync(path, "{not json");
		expect(await readLocationState(path)).toEqual(emptyLocationState());
	});
});

describe.skipIf(process.platform === "win32")("codexLocationStatePath", () => {
	it("creates a private directory under the temporary directory", async () => {
		const tmp = tempDir("hf-tmp-");
		expect(await codexLocationStatePath(tmp, "s-1")).toBe(
			join(tmp, "harnessforce-locations", "codex-s-1.json"),
		);
	});

	it("refuses a directory that others can read and a symbolic link", async () => {
		const open = tempDir("hf-tmp-");
		mkdirSync(join(open, "harnessforce-locations"));
		chmodSync(join(open, "harnessforce-locations"), 0o755);
		expect(await codexLocationStatePath(open, "s-1")).toBeUndefined();
		const linked = tempDir("hf-tmp-");
		symlinkSync(tempDir("hf-target-"), join(linked, "harnessforce-locations"));
		expect(await codexLocationStatePath(linked, "s-1")).toBeUndefined();
	});

	it("refuses a session ID that could leave the directory", async () =>
		expect(
			await codexLocationStatePath(tempDir("hf-tmp-"), "../s"),
		).toBeUndefined());
});

// session-scope.md「commit」のliveのhook。
describe("recordObservedWork", () => {
	const statePath = () => join(tempDir("hf-state-"), "locations-s.json");
	const head = (dir: string) =>
		execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
			encoding: "utf8",
		}).trim();
	// reflogの時刻は秒の単位のため、sessionの開始を1秒前に置き、開始より前の操作は2秒前より古いものとする。
	const at = (offsetSec: number) => new Date(Date.now() + offsetSec * 1000);

	it("records the commits the session made in a working tree since it started, never the message", async () => {
		const { worktree } = checkoutWithWorktree();
		const path = statePath();
		await recordSessionStart(path, at(-1));
		git(worktree, "commit", "-q", "--allow-empty", "-m", "secret message");
		const first = head(worktree);
		git(worktree, "commit", "-q", "--amend", "--allow-empty", "-m", "again");
		const amended = head(worktree);
		const state = await recordObservedWork(path, [join(worktree, "src")], {
			git: runGit,
			now: () => new Date(),
		});
		expect(state.pairs).toEqual([
			{ repository: "github.com/acme/web", branch: "eng-42-login" },
		]);
		expect(state.commits.map((c) => c.sha)).toEqual([first, amended]);
		expect(
			state.commits.every((c) => c.repository === "github.com/acme/web"),
		).toBe(true);
		expect(JSON.stringify(state)).not.toContain("secret message");
		// init（sessionの開始より前）のcommitも、rootの作業も記録しない。
		expect(state.trees.map((tree) => tree.path)).toEqual([gitPath(worktree)]);
		expect(state.firstObservations).toEqual([
			{
				repository: "github.com/acme/web",
				branch: "eng-42-login",
				commit: amended,
			},
		]);
	});

	it("reads the cherry-pick and the end of a rebase, but not a checkout or a reset", async () => {
		const { root } = checkoutWithWorktree();
		const path = statePath();
		await recordSessionStart(path, at(-1));
		git(root, "checkout", "-q", "-b", "topic");
		git(root, "commit", "-q", "--allow-empty", "-m", "topic");
		const topic = head(root);
		git(root, "checkout", "-q", "main");
		git(root, "commit", "-q", "--allow-empty", "-m", "main");
		git(root, "cherry-pick", "--allow-empty", topic);
		const picked = head(root);
		git(root, "checkout", "-q", "topic");
		git(root, "rebase", "-q", "main");
		const rebased = head(root);
		git(root, "reset", "-q", "--hard", "HEAD~1");
		const state = await recordObservedWork(path, [root], {
			git: runGit,
			now: () => new Date(),
		});
		const shas = state.commits.map((c) => c.sha);
		expect(shas).toContain(topic);
		expect(shas).toContain(picked);
		expect(shas).toContain(rebased);
		// rebaseの途中の`pick`と、checkoutとresetは、commitの操作として数えない。
		expect(shas).toHaveLength(4);
	});

	it("reads the first commit of a repository the session made", async () => {
		const root = tempDir("hf-root-");
		execFileSync("git", ["init", "-q", "-b", "main", root]);
		git(root, "remote", "add", "origin", "git@github.com:Acme/Web.git");
		const path = statePath();
		await recordSessionStart(path, at(-1));
		git(root, "commit", "-q", "--allow-empty", "-m", "first");
		const state = await recordObservedWork(path, [root], {
			git: runGit,
			now: () => new Date(),
		});
		expect(state.commits.map((c) => c.sha)).toEqual([head(root)]);
	});

	it("reads at the end of a turn every working tree the session observed, from where it read last", async () => {
		const { root, worktree } = checkoutWithWorktree();
		const path = statePath();
		const deps = { git: runGit, now: () => new Date() };
		await recordSessionStart(path, at(-1));
		await recordObservedWork(path, [worktree], deps);
		// Bashのcommandだけで、観測の後にcommitした。
		git(worktree, "commit", "-q", "--allow-empty", "-m", "by a script");
		const scripted = head(worktree);
		const stopped = await recordObservedWork(path, [root], deps, {
			includeAllTrees: true,
		});
		expect(stopped.commits.map((c) => c.sha)).toEqual([scripted]);
		expect(stopped.trees.map((tree) => tree.path)).toEqual(
			expect.arrayContaining([gitPath(worktree), gitPath(root)]),
		);
		// 同じ秒の操作を読み直しても重ねない。
		const again = await recordObservedWork(path, [], deps, {
			includeAllTrees: true,
		});
		expect(again.commits).toHaveLength(1);
	});

	it("records nothing outside git and keeps a later start time on resume", async () => {
		const path = statePath();
		const state = await recordObservedWork(path, [tempDir("hf-plain-")], {
			git: runGit,
			now: () => new Date(),
		});
		expect(state).toEqual(emptyLocationState());
		await recordSessionStart(path, new Date("2026-12-11T00:00:00Z"));
		await recordSessionStart(path, new Date("2026-12-12T00:00:00Z"));
		expect((await readLocationState(path)).startedAt).toBe(
			"2026-12-11T00:00:00.000Z",
		);
	});
});
