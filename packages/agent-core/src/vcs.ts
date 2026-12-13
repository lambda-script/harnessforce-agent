import { isAbsolute } from "node:path";
import { normalizeRepository } from "@harnessforce/semconv";
import type { RunGit } from "./process/git.js";

export type Vcs = { repository?: string; branch?: string; commit?: string };

// correlation.md「repositoryとbranchの求め方」: remoteはoriginを優先し、無ければ最初のremote。
// repositoryの外とremoteの無いrepositoryはundefined。
async function selectRemote(
	cwd: string,
	git: RunGit,
): Promise<string | undefined> {
	if ((await git(cwd, ["rev-parse", "--is-inside-work-tree"])) !== "true")
		return undefined;
	const remotes = (await git(cwd, ["remote"]))?.split("\n") ?? [];
	return remotes.includes("origin") ? "origin" : remotes[0];
}

// hookのsession registrationとharnessforce runの`hf.*`の値。repositoryの外とremoteの無いrepositoryはundefined（付けない）。
export async function resolveVcs(
	cwd: string,
	git: RunGit,
): Promise<Vcs | undefined> {
	const remote = await selectRemote(cwd, git);
	if (!remote) return undefined;
	const [url, branch, commit] = await Promise.all([
		git(cwd, ["remote", "get-url", remote]),
		git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
		git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]),
	]);
	const repository = url === undefined ? undefined : normalizeRepository(url);
	return {
		...(repository === undefined ? {} : { repository }),
		...(branch === undefined ? {} : { branch }),
		...(commit === undefined ? {} : { commit }),
	};
}

// session importのsessionのcwdのrepository（semantic-conventions.md「repositoryの正規化」）。
// repositoryの外、remoteの無いrepository、正規化できないremote、今は無いcwdはundefined（送らない）。
export async function resolveRepository(
	cwd: string,
	git: RunGit,
): Promise<string | undefined> {
	// 空のpathを`git -C`へ渡すと、現在のdirectoryが対象になる。
	if (!isAbsolute(cwd)) return undefined;
	const remote = await selectRemote(cwd, git);
	if (!remote) return undefined;
	const url = await git(cwd, ["remote", "get-url", remote]);
	return url === undefined ? undefined : normalizeRepository(url);
}

/** directoryを含むworking treeの最上位のpath。gitの外や求められない場合はundefined。 */
export async function resolveWorkTree(
	directory: string,
	git: RunGit,
): Promise<string | undefined> {
	const topLevel = await git(directory, ["rev-parse", "--show-toplevel"]);
	return topLevel && isAbsolute(topLevel) ? topLevel : undefined;
}

// session-scope.md「commit」のliveのhook: commitを作る操作。reflogの記述の先頭だけを見て、続くcommit messageは使わない。
// 最初のcommitは`commit (initial)`、`git commit`で衝突を解いたmergeとcherry-pickは`commit (merge)`と`commit (cherry-pick)`、
// `git rebase`の終わりは`rebase (finish)`（`-i`では`rebase -i (finish)`、`git pull --rebase`では`pull --rebase (finish)`）と書かれる。
const COMMIT_OPERATION =
	/^(?:commit(?: \((?:amend|merge|initial|cherry-pick)\))?|cherry-pick|(?:pull --rebase|rebase(?: -i)?) \(finish\)): /;
// `--date=unix`の`%gd`は`HEAD@{<秒>}`の形になる。
const REFLOG_LINE = /^([0-9a-f]{40})\tHEAD@\{(\d+)\}\t(.*)$/;
// 1回に読むreflogの行の上限。hookを待たせない。
const MAX_REFLOG_ENTRIES = 200;

/**
 * working treeのHEADのreflogから、sinceSec（unix秒）以降にcommitを作った操作の新しいSHAを、古い順に返す。reflogは秒の単位で
 * 時刻を持つため、同じ秒の操作も含める。呼び出し側がSHAで重ねないようにする。gitが失敗すれば空の配列を返す。
 */
export async function readCommitsSince(
	workTree: string,
	sinceSec: number,
	git: RunGit,
): Promise<string[]> {
	const output = await git(workTree, [
		"reflog",
		"show",
		"--date=unix",
		"--format=%H%x09%gd%x09%gs",
		`--max-count=${MAX_REFLOG_ENTRIES}`,
		"HEAD",
	]);
	const shas: string[] = [];
	for (const line of output?.split("\n") ?? []) {
		const match = REFLOG_LINE.exec(line);
		if (!match) continue;
		const [, sha = "", at = "", operation = ""] = match;
		// 新しい順に並ぶため、sinceSecより前の操作で読むのをやめる。
		if (Number(at) < sinceSec) break;
		if (COMMIT_OPERATION.test(operation) && !shas.includes(sha)) shas.push(sha);
	}
	return shas.reverse();
}

// correlation.md「構成の収集」: project rootはrepositoryのroot。repositoryの外やgitの失敗ではcwd。
export async function resolveProjectRoot(
	cwd: string,
	git: RunGit,
): Promise<string> {
	const topLevel = await git(cwd, ["rev-parse", "--show-toplevel"]);
	return topLevel && isAbsolute(topLevel) ? topLevel : cwd;
}
