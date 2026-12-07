import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createGitRunner } from "../src/process/git.js";
import {
	codexLocationStatePath,
	emptyLocationState,
	locationsToSend,
	observedDirectories,
	observePair,
	readLocationState,
	recordDecidedRepositories,
	undecidedRepositories,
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

/** origin を持ち、`main`を checkout した root と、`eng-42-login`の worktree。 */
function checkoutWithWorktree() {
	const root = tempDir("hf-root-");
	execFileSync("git", ["init", "-q", "-b", "main", root]);
	git(root, "remote", "add", "origin", "git@github.com:Acme/Web.git");
	git(root, "commit", "-q", "--allow-empty", "-m", "init");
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

	it("sends only when the pairs differ from the pairs sent last", () => {
		const observed = withObservedPair(emptyLocationState(), pair("main"));
		expect(locationsToSend(observed)).toEqual([pair("main")]);
		expect(locationsToSend({ ...observed, sent: [pair("main")] })).toBe(
			undefined,
		);
		expect(
			locationsToSend({
				...observed,
				sent: [pair("main")],
				unauthorized: true,
			}),
		).toBe(undefined);
	});

	// client-collection-control.md「hookの送信」: 作業位置は許可したrepositoryの分だけ送る。
	describe("repositories this machine does not send", () => {
		const other = { repository: "github.com/acme/other", branch: "main" };
		const both = () =>
			withObservedPair(
				withObservedPair(emptyLocationState(), pair("main")),
				other,
			);

		it("lists each observed repository until it is decided", async () => {
			const path = join(tempDir("hf-state-"), "locations-s.json");
			const observed = withObservedPair(both(), pair("topic"));
			expect(undecidedRepositories(observed)).toEqual([
				"github.com/acme/web",
				"github.com/acme/other",
			]);
			const decided = await recordDecidedRepositories(
				path,
				observed,
				undecidedRepositories(observed),
				new Set(["github.com/acme/web"]),
			);
			expect(decided.allowed).toEqual(["github.com/acme/web"]);
			expect(decided.withheld).toEqual(["github.com/acme/other"]);
			expect(undecidedRepositories(decided)).toEqual([]);
			// 判定はsessionの間変えないため、fileに残す。
			expect(await readLocationState(path)).toEqual(decided);
		});

		it("leaves the withheld repository out of what is sent and keeps it recorded", () => {
			const state = { ...both(), withheld: ["github.com/acme/other"] };
			expect(locationsToSend(state)).toEqual([pair("main")]);
			expect(state.pairs).toContainEqual(other);
			// 送る組が変わらなければ、許可外の組が増えても送らない。
			expect(locationsToSend({ ...state, sent: [pair("main")] })).toBe(
				undefined,
			);
		});

		it("sends nothing when every observed repository is withheld", () =>
			expect(
				locationsToSend({
					...both(),
					withheld: ["github.com/acme/web", "github.com/acme/other"],
				}),
			).toBe(undefined));

		it("reads a state file written before the decision was recorded", async () => {
			const path = join(tempDir("hf-state-"), "locations-s.json");
			writeFileSync(
				path,
				JSON.stringify({
					pairs: [pair("main")],
					sent: [],
					unauthorized: false,
				}),
			);
			expect(await readLocationState(path)).toEqual({
				...emptyLocationState(),
				pairs: [pair("main")],
			});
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
