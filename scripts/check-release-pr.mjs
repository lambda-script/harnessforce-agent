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
/** sourceの版を除いた値。npmのsourceは`version`、GitHubのfolderのsourceは`ref`（版のtag）に版を持つ。 */
const withoutSourceVersions = (marketplace) => ({
	...marketplace,
	plugins: marketplace.plugins.map((entry) => {
		if (typeof entry.source !== "object") return entry;
		const { ref: _ref, ...source } = withoutVersion(entry.source);
		return { ...entry, source };
	}),
});

// GitHubのfolderから配るplugin（scripts/write-distribution.mjs）。version pull requestはbuildし直して版を埋め込む。
const DISTRIBUTION = /^distribution\/([^/]+)\//;

/** pluginのpackage.jsonの変更から、`plugins/<dir>`ごとの上げる前と後の版。 */
function pluginVersionChanges(changes) {
	return new Map(
		changes.flatMap(({ path, before, after }) => {
			const dir = /^plugins\/([^/]+)\/package\.json$/.exec(path)?.[1];
			if (!dir || before === undefined || after === undefined) return [];
			return [
				[
					dir,
					{ from: JSON.parse(before).version, to: JSON.parse(after).version },
				],
			];
		}),
	);
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 変更のうち、版を上げる変更に含まれないものの説明。空なら合格。
 * change は { status, path, before, after }。before と after は JSON の file と`distribution/`の file の本文（無ければ undefined）。
 */
export function releasePrProblems(changes) {
	const versions = pluginVersionChanges(changes);
	return changes.flatMap(({ status, path, before, after }) => {
		const distributed = DISTRIBUTION.exec(path)?.[1];
		if (distributed !== undefined) {
			const version = versions.get(distributed);
			if (status !== "M" || !version)
				return [`${path}: a distributed plugin changes only with its version`];
			// buildし直した出力が、埋め込んだ版の他はmainと同じであること。
			const bumped = before?.replaceAll(
				JSON.stringify(version.from),
				JSON.stringify(version.to),
			);
			return bumped === after
				? []
				: [`${path}: something other than the version changed`];
		}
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
				: [`${path}: a field other than the source version changed`];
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
		const hasText = path.endsWith(".json") || DISTRIBUTION.test(path);
		changes.push({
			status,
			path,
			before: hasText && status !== "A" ? await show(MAIN, path) : undefined,
			after: hasText && status !== "D" ? await show("HEAD", path) : undefined,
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
