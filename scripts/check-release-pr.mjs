// release PR（`changeset-release/main`）の差分が、版を上げる変更だけであることを確かめる。
// この PR では test を走らせない。code が通った main と同じであることを、差分の形で保証する。
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const MAIN = "origin/main";
const MARKETPLACES = new Set([
	".claude-plugin/marketplace.json",
	".agents/plugins/marketplace.json",
]);

/** versionだけを除いた値。npmのsourceの版はmarketplaceの版である。 */
const withoutVersion = (value) => {
	const { version: _version, ...rest } = value;
	return rest;
};
const withoutSourceVersions = (marketplace) => ({
	...marketplace,
	plugins: marketplace.plugins.map((entry) => ({
		...entry,
		source:
			typeof entry.source === "object"
				? withoutVersion(entry.source)
				: entry.source,
	})),
});

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 変更のうち、版を上げる変更に含まれないものの説明。空なら合格。
 * change は { status, path, before, after }。before と after は JSON の file の本文（無ければ undefined）。
 */
export function releasePrProblems(changes) {
	return changes.flatMap(({ status, path, before, after }) => {
		if (/^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(path))
			return status === "D" ? [] : [`${path}: a changeset is only deleted`];
		if (/^(packages|plugins)\/[^/]+\/CHANGELOG\.md$/.test(path)) return [];
		if (/^(packages|plugins)\/[^/]+\/package\.json$/.test(path)) {
			if (status !== "M") return [`${path}: a package.json is only modified`];
			return sameJson(
				withoutVersion(JSON.parse(before)),
				withoutVersion(JSON.parse(after)),
			)
				? []
				: [`${path}: a field other than version changed`];
		}
		if (MARKETPLACES.has(path)) {
			if (status !== "M") return [`${path}: a marketplace is only modified`];
			return sameJson(
				withoutSourceVersions(JSON.parse(before)),
				withoutSourceVersions(JSON.parse(after)),
			)
				? []
				: [`${path}: a field other than the npm source version changed`];
		}
		return [`${path}: a release pull request does not change this file`];
	});
}

const execFileAsync = promisify(execFile);

async function main() {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const git = async (args) =>
		(await execFileAsync("git", args, { cwd: root, maxBuffer: 64 << 20 }))
			.stdout;
	const show = (ref, path) => git(["show", `${ref}:${path}`]);
	const listed = await git([
		"diff",
		"--name-status",
		"--no-renames",
		"-z",
		MAIN,
		"HEAD",
	]);
	const fields = listed.split("\0").filter(Boolean);
	const changes = [];
	for (let i = 0; i < fields.length; i += 2) {
		const [status, path] = [fields[i], fields[i + 1]];
		const isJson = path.endsWith(".json");
		changes.push({
			status,
			path,
			before: isJson && status !== "A" ? await show(MAIN, path) : undefined,
			after: isJson && status !== "D" ? await show("HEAD", path) : undefined,
		});
	}
	const problems = releasePrProblems(changes);
	if (problems.length > 0) {
		for (const problem of problems) console.error(problem);
		process.exitCode = 1;
		return;
	}
	console.log(
		`The ${changes.length} changed files are only version bumps, changelogs and deleted changesets`,
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
