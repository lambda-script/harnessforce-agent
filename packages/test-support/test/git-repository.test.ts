import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { writeGitRepository } from "../src/git-repository.js";
import { tempDir } from "../src/temp-dir.js";

const git = (dir: string, ...args: string[]) =>
	execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

describe("writeGitRepository", () => {
	it("writes a repository that the real git reads and checks without errors", () => {
		const dir = tempDir("hf-git-");
		const sha = writeGitRepository(dir, {
			branch: "eng-42-login",
			remotes: {
				upstream: "https://github.com/Other/Fork.git",
				origin: "git@github.com:Acme/Web.git",
			},
			commit: { message: "first", at: new Date("2026-12-11T00:00:00Z") },
		});
		expect(git(dir, "rev-parse", "HEAD")).toBe(sha);
		expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("eng-42-login");
		expect(git(dir, "remote", "get-url", "origin")).toBe(
			"git@github.com:Acme/Web.git",
		);
		expect(git(dir, "remote").split("\n").sort()).toEqual([
			"origin",
			"upstream",
		]);
		expect(
			git(dir, "reflog", "show", "--date=unix", "--format=%H %gd %gs", "HEAD"),
		).toBe(`${sha} HEAD@{1796947200} commit (initial): first`);
		expect(git(dir, "status", "--porcelain")).toBe("");
		// 壊れたobjectやrefがあれば、gitが0以外で終わり、execFileSyncが投げる。
		git(dir, "fsck", "--strict", "--no-dangling");
	});

	it("writes a repository without a commit or a remote", () => {
		const dir = tempDir("hf-git-");
		expect(writeGitRepository(dir)).toBeUndefined();
		expect(git(dir, "rev-parse", "--is-inside-work-tree")).toBe("true");
		expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
		expect(git(dir, "remote")).toBe("");
	});
});
