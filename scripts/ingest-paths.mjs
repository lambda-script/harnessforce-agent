// docs/specs/release-checks.md: 出すCLIとpluginが送るingestのpath。人が並べず、型とbuildの出力から読む。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const INGEST_SOURCE = new URL("packages/agent-core/src/ingest.ts", root);
// npmへpublishする出力（plugins/harnessforceは`publishConfig.directory`のdist/npm）。
const SHIPPED_DIRECTORIES = [
	"packages/cli/dist",
	"plugins/harnessforce/dist/npm",
];

/** `packages/agent-core/src/ingest.ts`の`IngestPath`の値。hookの送信はすべてこの型を通る。 */
export function ingestPathsOf(source) {
	const union = /export type IngestPath =([^;]*);/.exec(source)?.[1] ?? "";
	const paths = [...union.matchAll(/"([^"]+)"/g)].map(([, path]) => path);
	// 型の書き方が変わって読めなくなったとき、何も確かめずに通さない。
	if (paths.length === 0)
		throw new Error(
			"could not read IngestPath from packages/agent-core/src/ingest.ts",
		);
	return paths;
}

/**
 * build済みのJavaScriptの文字列のうち、ingestのpath（`v1/`で始まる）。Read APIのpathは`api/v1/`で始まる。
 * `IngestPath`を通らない送信（OTLP、analysis report、recording、client-status）もここで見つかる。
 */
export const shippedPathsOf = (code) =>
	[...code.matchAll(/(["'`])\/?(v1\/[a-z][a-z/-]*)\1/g)].map(
		([, , path]) => path,
	);

export const hookIngestPaths = () =>
	ingestPathsOf(readFileSync(INGEST_SOURCE, "utf8"));

/** 出すCLIとpluginが送るすべてのingestのpath。先にbuildしておく。`base`はbuildの出力を持つdirectory。 */
export function releasedIngestPaths(base = root) {
	const shipped = SHIPPED_DIRECTORIES.flatMap((directory) => {
		const path = fileURLToPath(new URL(`${directory}/`, base));
		const paths = readdirSync(path, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name))
			.flatMap((entry) =>
				shippedPathsOf(
					readFileSync(join(entry.parentPath, entry.name), "utf8"),
				),
			);
		if (paths.length === 0)
			throw new Error(`no ingest path found in ${directory}; build it first`);
		return paths;
	});
	return [...new Set([...hookIngestPaths(), ...shipped])].sort();
}
