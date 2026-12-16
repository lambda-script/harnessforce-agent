import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

const IDENTITY = "Test <test@example.test>";

function writeObject(gitDir: string, type: string, body: string): string {
	const content = Buffer.from(`${type} ${Buffer.byteLength(body)}\0${body}`);
	const sha = createHash("sha1").update(content).digest("hex");
	const path = join(gitDir, "objects", sha.slice(0, 2), sha.slice(2));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, deflateSync(content));
	return sha;
}

export type GitRepositoryOptions = {
	branch?: string;
	// remoteの名前とURL。並びのまま`.git/config`へ書く。
	remotes?: Record<string, string>;
	// 最初の、fileの無いcommit。`at`はreflogとcommitterの時刻になる。無ければcommitの無いrepositoryになる。
	commit?: { message: string; at?: Date };
};

/**
 * `dir`に、本物のgitが読めるrepositoryを、gitを起動せずに作る。最初のcommitのSHAを返す。
 *
 * `git init`、`git remote add`、`git commit`の3回の起動は、Windowsのrunnerで待機中に約130ms、CPUが埋まると約500msかかる。
 * 数百のtestが同じ形のrepositoryを作るため、確かめる対象でない準備ではgitを起動しない。
 */
export function writeGitRepository(
	dir: string,
	{ branch = "main", remotes = {}, commit }: GitRepositoryOptions = {},
): string | undefined {
	const gitDir = join(dir, ".git");
	for (const name of ["objects", "refs/heads"])
		mkdirSync(join(gitDir, name), { recursive: true });
	writeFileSync(join(gitDir, "HEAD"), `ref: refs/heads/${branch}\n`);
	writeFileSync(
		join(gitDir, "config"),
		[
			"[core]\n\trepositoryformatversion = 0\n\tbare = false\n",
			...Object.entries(remotes).map(
				([name, url]) =>
					`[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${name}/*\n`,
			),
		].join(""),
	);
	if (commit === undefined) return undefined;

	const tree = writeObject(gitDir, "tree", "");
	const signature = `${IDENTITY} ${Math.floor((commit.at ?? new Date()).getTime() / 1000)} +0000`;
	const sha = writeObject(
		gitDir,
		"commit",
		`tree ${tree}\nauthor ${signature}\ncommitter ${signature}\n\n${commit.message}\n`,
	);
	const reflog = `${"0".repeat(40)} ${sha} ${signature}\tcommit (initial): ${commit.message}\n`;
	for (const [path, content] of [
		[`refs/heads/${branch}`, `${sha}\n`],
		["logs/HEAD", reflog],
		[`logs/refs/heads/${branch}`, reflog],
	] as const) {
		mkdirSync(dirname(join(gitDir, path)), { recursive: true });
		writeFileSync(join(gitDir, path), content);
	}
	return sha;
}
