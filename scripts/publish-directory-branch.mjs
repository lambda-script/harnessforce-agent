// Claudeのdirectoryが追うbranchを、releaseしたcommitの`distribution/`へ進める。
// 理由はdocs/specs/releasing.md、手順はdocs/runbooks/releasing.mdを参照。
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { npmHasVersion } from "./check-first-release.mjs";

const BRANCH = "directory";
const SOURCE = /^Source: ([0-9a-f]{40,64})$/m;
const BOT = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";

const run = promisify(execFile);

function releasedPackages(cwd) {
	return ["packages", "plugins"]
		.flatMap((group) =>
			readdirSync(join(cwd, group)).map((dir) =>
				JSON.parse(readFileSync(join(cwd, group, dir, "package.json"), "utf8")),
			),
		)
		.filter((pkg) => !pkg.private)
		.map(({ name, version }) => `${name}@${version}`);
}

/** HEADの`distribution/`をbranchの新しいcommitにする。進めたときはそのSHA、進めるものが無ければundefinedを返す。 */
export async function publishDirectoryBranch({ cwd, isPublished }) {
	const git = async (...args) =>
		(
			await run("git", args, {
				cwd,
				env: {
					...process.env,
					GIT_AUTHOR_NAME: BOT,
					GIT_AUTHOR_EMAIL: BOT_EMAIL,
					GIT_COMMITTER_NAME: BOT,
					GIT_COMMITTER_EMAIL: BOT_EMAIL,
				},
			})
		).stdout.trim();

	// publishが途中で止まったreleaseを配らない。
	for (const spec of releasedPackages(cwd))
		if (!(await isPublished(spec))) throw new Error(`${spec} is not on npm`);

	const head = await git("rev-parse", "HEAD");
	let parent;
	if (await git("ls-remote", "--heads", "origin", `refs/heads/${BRANCH}`)) {
		await git(
			"fetch",
			"--quiet",
			"--no-tags",
			"origin",
			`refs/heads/${BRANCH}`,
		);
		parent = await git("rev-parse", "FETCH_HEAD");
	}

	if (parent) {
		const source = SOURCE.exec(
			await git("log", "-1", "--format=%B", parent),
		)?.[1];
		if (!source) throw new Error(`${BRANCH} has a commit without Source`);
		// 新しいreleaseが進めた後に、古いrunを再実行しても戻さない。
		const newer = await git("rev-list", "--count", `${head}..${source}`);
		const older = await git("rev-list", "--count", `${source}..${head}`);
		if (newer !== "0" && older === "0") return undefined;
	}

	// 配るfolderだけのtreeにする。GITHUB_TOKENは、`.github/workflows/`が変わるcommitをpushできない。
	const distribution = await git("rev-parse", `${head}:distribution`);
	const mktree = run("git", ["mktree"], { cwd });
	mktree.child.stdin.end(`040000 tree ${distribution}\tdistribution\n`);
	const tree = (await mktree).stdout.trim();
	if (parent && tree === (await git("rev-parse", `${parent}^{tree}`)))
		return undefined;

	const commit = await git(
		"commit-tree",
		tree,
		...(parent ? ["-p", parent] : []),
		"-m",
		`release\n\nSource: ${head}`,
	);
	// forceを付けない。他の実行が先に進めていれば失敗する。
	await git("push", "--quiet", "origin", `${commit}:refs/heads/${BRANCH}`);
	return commit;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const cwd = fileURLToPath(new URL("../", import.meta.url));
	const commit = await publishDirectoryBranch({
		cwd,
		isPublished: npmHasVersion,
	});
	console.log(
		commit ? `${BRANCH} is now ${commit}` : `${BRANCH} has nothing to add`,
	);
}
