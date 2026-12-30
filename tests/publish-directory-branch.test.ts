import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishDirectoryBranch } from "../scripts/publish-directory-branch.mjs";

let dir: string;
let work: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const write = (path: string, text: string) => {
	mkdirSync(join(work, path, ".."), { recursive: true });
	writeFileSync(join(work, path), text);
};

/** 版と配る内容を持つcommitを作り、そのSHAを返す。 */
const commit = (version: string, plugin = version) => {
	write("plugins/a/package.json", JSON.stringify({ name: "a", version }));
	write(
		"packages/b/package.json",
		JSON.stringify({ name: "b", private: true }),
	);
	write("distribution/a/plugin.json", plugin);
	write(".github/workflows/release.yml", `# ${version} ${plugin}`);
	git(work, "add", "--all");
	git(work, "commit", "--quiet", "--allow-empty", "-m", version);
	return git(work, "rev-parse", "HEAD");
};

const published = async () => true;
const publish = (isPublished: (spec: string) => Promise<boolean> = published) =>
	publishDirectoryBranch({ cwd: work, isPublished });
const files = () =>
	git(remote, "ls-tree", "-r", "--name-only", "directory").split("\n");
const content = () =>
	git(remote, "show", "directory:distribution/a/plugin.json");
const count = () => Number(git(remote, "rev-list", "--count", "directory"));

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "directory-branch-"));
	work = join(dir, "work");
	remote = join(dir, "remote.git");
	mkdirSync(work);
	git(dir, "init", "--quiet", "--bare", remote);
	git(work, "init", "--quiet", "-b", "main");
	git(work, "config", "user.name", "t");
	git(work, "config", "user.email", "t@example.com");
	git(work, "config", "commit.gpgsign", "false");
	git(work, "remote", "add", "origin", remote);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("directory branch", () => {
	// GITHUB_TOKENはworkflowのfileを持つcommitをpushできないため、配るfolderだけを載せる。
	it("creates the branch with only the distributed plugins", async () => {
		commit("1.0.0");
		await publish();
		expect(files()).toEqual(["distribution/a/plugin.json"]);
	});

	it("does not move while a released version is missing from npm, and moves on the retry", async () => {
		commit("1.0.0");
		await publish();
		commit("1.1.0");
		await expect(publish(async (spec) => spec !== "a@1.1.0")).rejects.toThrow(
			"a@1.1.0 is not on npm",
		);
		expect(content()).toBe("1.0.0");
		await publish();
		expect(content()).toBe("1.1.0");
		expect(count()).toBe(2);
	});

	it("adds no commit when run again for the same release", async () => {
		commit("1.0.0");
		await publish();
		await publish();
		expect(count()).toBe(1);
	});

	it("does not go back when an older release is run again", async () => {
		const older = commit("1.0.0");
		commit("1.1.0");
		await publish();
		git(work, "checkout", "--quiet", older);
		await publish();
		expect(content()).toBe("1.1.0");
		expect(count()).toBe(1);
	});
});
