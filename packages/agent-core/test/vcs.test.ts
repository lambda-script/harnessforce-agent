import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createGitRunner, type RunGit } from "../src/process/git.js";
import { readCommitsSince, resolveRepository } from "../src/vcs.js";

const runGit = createGitRunner({
	platform: process.platform,
	env: process.env,
	processCwd: process.cwd(),
	excludeTarget: false,
	timeoutMs: 5000,
});

function repository(remotes: Record<string, string>): string {
	const dir = tempDir("hf-repo-");
	execFileSync("git", ["init", "-q", dir]);
	for (const [name, url] of Object.entries(remotes))
		execFileSync("git", ["-C", dir, "remote", "add", name, url]);
	return dir;
}

describe("resolveRepository", () => {
	it("normalizes the origin remote of the session cwd", async () => {
		const dir = repository({
			upstream: "https://github.com/Other/Fork.git",
			origin: "git@github.com:Acme/Web.git",
		});
		mkdirSync(join(dir, "sub"));
		expect(await resolveRepository(join(dir, "sub"), runGit)).toBe(
			"github.com/acme/web",
		);
	});

	it("uses the first remote without origin", async () =>
		expect(
			await resolveRepository(
				repository({ upstream: "https://gitlab.example/acme/api" }),
				runGit,
			),
		).toBe("gitlab.example/acme/api"));

	it("has no repository outside git, without remotes, or for a missing cwd", async () => {
		expect(
			await resolveRepository(tempDir("hf-plain-"), runGit),
		).toBeUndefined();
		expect(await resolveRepository(repository({}), runGit)).toBeUndefined();
		expect(
			await resolveRepository("/nonexistent/hf-session-cwd", runGit),
		).toBeUndefined();
	});

	it("has no repository when the remote cannot be normalized", async () =>
		expect(
			await resolveRepository(
				repository({ origin: "https://gitlab.example/group/sub/api" }),
				runGit,
			),
		).toBeUndefined());

	it("does not run git for a relative cwd", async () => {
		const calls: string[] = [];
		expect(
			await resolveRepository("", async (cwd) => {
				calls.push(cwd);
				return "true";
			}),
		).toBeUndefined();
		expect(calls).toEqual([]);
	});
});

// session-scope.md「commit」: reflogの記述のうち、commitを作る操作だけを数える。
describe("readCommitsSince", () => {
	const sha = (seed: string) => seed.repeat(40).slice(0, 40);
	const reflogOf =
		(lines: string[]): RunGit =>
		async (_cwd, args) =>
			args[0] === "reflog" ? lines.join("\n") : undefined;

	it("counts the operations that make a commit, oldest first, and stops at the start", async () => {
		const lines = [
			[sha("1"), 109, "pull --rebase (finish): returning to refs/heads/main"],
			[sha("2"), 108, "commit (cherry-pick): fix the parser"],
			[sha("3"), 107, "commit (initial): first"],
			[sha("4"), 106, "rebase -i (finish): returning to refs/heads/x"],
			[sha("5"), 105, "commit (merge): Merge branch x"],
			[sha("6"), 104, "checkout: moving from main to x"],
			[sha("7"), 103, "reset: moving to HEAD~1"],
			[sha("8"), 102, "rebase (start): checkout main"],
			[sha("9"), 99, "commit: before the session"],
		].map(([hash, at, operation]) => `${hash}\tHEAD@{${at}}\t${operation}`);
		expect(await readCommitsSince("/work", 100, reflogOf(lines))).toEqual([
			sha("5"),
			sha("4"),
			sha("3"),
			sha("2"),
			sha("1"),
		]);
	});
});
