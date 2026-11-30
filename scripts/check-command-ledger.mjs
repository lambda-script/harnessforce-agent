// correlation.md「端末に残るcommand」: `main`の台帳の行が、commandと置き場所の組で照合して、pull requestの台帳にすべて残る。
// 書き換えてよいのは状態、退役した版、退役した後の振る舞い、移行、版の範囲の終わりだけで、範囲の始まりと対象のpackageは変えない。
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const LEDGER = "packages/cli/command-ledger.json";
const MAIN = "origin/main";

/** 台帳の行を見分ける鍵。commandと置き場所の組。 */
export const keyOf = (row) => `${row.command} @ ${row.location}`;

/** mainの行のうち、pull requestの台帳に残らない行と、変えてはいけない値を変えた行。空なら合格。 */
export function keptRowProblems(mainRows, pullRequestRows) {
	const byKey = new Map(pullRequestRows.map((row) => [keyOf(row), row]));
	return mainRows.flatMap((mainRow) => {
		const kept = byKey.get(keyOf(mainRow));
		if (!kept) return [`the row ${keyOf(mainRow)} on main is missing`];
		return ["package", "first"]
			.filter((field) => kept.versions[field] !== mainRow.versions[field])
			.map(
				(field) =>
					`the row ${keyOf(mainRow)} changed its versions.${field} from ${mainRow.versions[field]} to ${kept.versions[field]}`,
			);
	});
}

/**
 * origin/mainの台帳を読む。CIでorigin/mainを読めなければ失敗させ、照合を飛ばさない。
 * CIの外でorigin/mainを取得していなければ、飛ばした理由を返す。
 */
export async function readMainLedger({ isCi, git }) {
	try {
		await git(["rev-parse", "--verify", "--quiet", `${MAIN}^{commit}`]);
	} catch {
		const reason = `${MAIN} is not fetched, so the ledger on main cannot be read`;
		if (isCi) throw new Error(reason);
		return { skipped: reason };
	}
	// 台帳を加えるpull requestだけが、mainに台帳の無い状態で照合される。mainのtreeに無いと分かったときに限り空とする。
	const listed = await git(["ls-tree", "--name-only", MAIN, "--", LEDGER]);
	if (listed.trim() === "") return { rows: [] };
	return JSON.parse(await git(["show", `${MAIN}:${LEDGER}`]));
}

const execFileAsync = promisify(execFile);

async function main() {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const git = async (args) =>
		(await execFileAsync("git", args, { cwd: root, maxBuffer: 16 << 20 }))
			.stdout;
	const ledger = await readMainLedger({
		isCi: process.env.CI === "true",
		git,
	});
	if ("skipped" in ledger) {
		console.warn(`Skipped the ledger check: ${ledger.skipped}`);
		return;
	}
	const pullRequest = JSON.parse(
		readFileSync(new URL(`../${LEDGER}`, import.meta.url), "utf8"),
	);
	const problems = keptRowProblems(ledger.rows, pullRequest.rows);
	if (problems.length > 0) {
		for (const problem of problems) console.error(problem);
		process.exitCode = 1;
		return;
	}
	console.log(
		`The ${pullRequest.rows.length} rows of the ledger keep the ${ledger.rows.length} rows on main`,
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
