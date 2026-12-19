import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// client-collection-control.md「Claude Codeのplugin」: 版ごとのtagの`marketplace.json`と、mainの`marketplace.json`は、
// npmのsourceに版を持つ（版を持たないnpmのsourceは置かない）。GitHubのfolder（`git-subdir`）のsourceは、`ref`にその版のtagを持つ。changesetsはpackage.jsonの版だけを上げるため、
// version pull requestを作る`pnpm run version-packages`が、上げた版をmarketplaceへ写す。publishはそのcommitにtagを付けるため、
// tagのmarketplaceも同じ版を持つ。

const root = new URL("../", import.meta.url);
export const MARKETPLACE_FILES = [
	".claude-plugin/marketplace.json",
	".agents/plugins/marketplace.json",
];

const readJson = (url) => JSON.parse(readFileSync(url, "utf8"));

/** workspaceのpublishするpackageの名前と版。 */
export function workspaceVersions() {
	return new Map(
		readdirSync(new URL("plugins/", root)).map((dir) => {
			const { name, version } = readJson(
				new URL(`plugins/${dir}/package.json`, root),
			);
			return [name, version];
		}),
	);
}

/** `distribution/<plugin>`（scripts/write-distribution.mjsが写すfolder）と、そのpluginのpackageの名前。 */
export function distributedPackages() {
	return new Map(
		readdirSync(new URL("plugins/", root)).map((dir) => [
			`distribution/${dir}`,
			readJson(new URL(`plugins/${dir}/package.json`, root)).name,
		]),
	);
}

// changesetsがpublishのときに付けるtag。
export const releaseTag = (name, version) => `${name}@${version}`;

function versionOf(entry, name, versions) {
	const version = name === undefined ? undefined : versions.get(name);
	if (version === undefined)
		throw new Error(
			`${entry.name}: ${name ?? entry.source.path} is not a plugin package of this repository`,
		);
	return version;
}

/**
 * npmのsourceの版を、そのpackageのworkspaceの版にする。`git-subdir`のsourceの`ref`を、そのfolderのpackageの版のtagにする。
 * workspaceに無いpackageは失敗させる。
 */
export function withVersions(marketplace, versions, distributed = new Map()) {
	return {
		...marketplace,
		plugins: marketplace.plugins.map((entry) => {
			if (entry.source?.source === "npm") {
				const version = versionOf(entry, entry.source.package, versions);
				return { ...entry, source: { ...entry.source, version } };
			}
			if (entry.source?.source === "git-subdir") {
				const name = distributed.get(entry.source.path);
				const version = versionOf(entry, name, versions);
				return {
					...entry,
					source: { ...entry.source, ref: releaseTag(name, version) },
				};
			}
			return entry;
		}),
	};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const versions = workspaceVersions();
	const distributed = distributedPackages();
	for (const file of MARKETPLACE_FILES) {
		const url = new URL(file, root);
		const next = withVersions(readJson(url), versions, distributed);
		writeFileSync(url, `${JSON.stringify(next, null, "\t")}\n`);
	}
}
