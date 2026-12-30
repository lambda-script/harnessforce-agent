// docs/specs/release-checks.md「受け口の検査」: 出すCLIとpluginが送るすべてのpathを、本番のingestが受け付けることを確かめる。
// 受け口の無いpathを持つreleaseは、更新した利用者の送信がすべて404になる。
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { releasedIngestPaths } from "./ingest-paths.mjs";

const PRODUCTION_INGEST = "https://ingest.harnessforce.dev";
// どのserverにも無いpath。これが404にならないserverでは、404の有無から受け口の有無を読めない。
const UNDEFINED_PATH = "v1/release-check-undefined";
const ATTEMPTS = 3;
const RETRY_MS = 5_000;
const TIMEOUT_MS = 10_000;

/**
 * 本文も資格情報も持たないGETのstatusで、受け口の有無を決める。ingestは、受け口のあるPOSTのpathへのGETに405、無いpathに404を返す。
 * GETの受け口（client-status）は2xxを返す。それ以外の答えからは決められない。
 */
export function answerOf(status) {
	if (status === 404) return "missing";
	if (status === 405 || (status >= 200 && status < 300)) return "served";
	return "unknown";
}

async function probe(url, { fetchImpl, wait }) {
	let detail = "";
	for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
		if (attempt > 0) await wait(RETRY_MS);
		try {
			const response = await fetchImpl(url, {
				method: "GET",
				redirect: "manual",
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			await response.body?.cancel();
			const answer = answerOf(response.status);
			if (answer !== "unknown") return { answer };
			detail = `HTTP ${response.status}`;
		} catch (error) {
			detail = error instanceof Error ? error.name : "unknown error";
		}
	}
	return { answer: "unknown", detail };
}

/** 見つかった問題。空なら合格。受け付けるか決められないpathも、確かめずに通さないため問題とする。 */
export async function ingestPathProblems(
	paths,
	base,
	{ fetchImpl = fetch, wait = sleep } = {},
) {
	const ask = (path) => probe(new URL(path, `${base}/`), { fetchImpl, wait });
	const control = await ask(UNDEFINED_PATH);
	if (control.answer !== "missing")
		return [
			`${base} did not answer 404 for a path that does not exist (${control.detail ?? control.answer}), so this check cannot tell which paths it accepts`,
		];
	const results = await Promise.all(
		paths.map(async (path) => ({ path, ...(await ask(path)) })),
	);
	return results.flatMap(({ path, answer, detail }) => {
		if (answer === "served") return [];
		return answer === "missing"
			? [`${base} does not accept /${path}, which this release sends to`]
			: [`could not tell whether ${base} accepts /${path} (${detail})`];
	});
}

async function main() {
	const paths = releasedIngestPaths();
	const problems = await ingestPathProblems(paths, PRODUCTION_INGEST);
	if (problems.length > 0) {
		for (const problem of problems) console.error(problem);
		process.exitCode = 1;
		return;
	}
	console.log(
		`${PRODUCTION_INGEST} accepts all ${paths.length} paths: ${paths.join(", ")}`,
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
