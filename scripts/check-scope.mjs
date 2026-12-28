// pull requestの差分から、CIで走らせるtestを決める。どの規則にも当たらないfileは、Linuxの全てを走らせる。
// macOSとWindowsは、OSで結果が変わるcodeに触れる差分だけで走らせる。全件はpublishの前に走る（docs/specs/release-checks.md）。
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// testのsuiteを走らせない文書。これらを読む検査は、ci.ymlの`documents` jobが走らせる。
const DOCUMENTS = [
	/^docs\/.*\.md$/,
	/^(README|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|SUPPORT|AGENTS)\.md$/,
	/^packages\/[^/]+\/(README|CHANGELOG)\.md$/,
];

// どのOSでも結果が変わらないfile。ubuntuの`check` jobのtestだけで足りる。
const UBUNTU_ONLY = [
	/^\.changeset\//,
	/^\.claude(-plugin)?\//,
	/^\.agents\//,
	/^\.github\/workflows\/(release|egress-real)\.yml$/,
	/^distribution\//,
	/^plugins\/[^/]+\/evals(-no-mcp)?\//,
	/^scripts\/[^/]+$/,
	/^tests\//,
	/^(biome\.json|knip\.jsonc|renovate\.json|LICENSE)$/,
];

// 中身を見なくてもOSで結果が変わるpath。理由はdocs/specs/release-checks.mdに置く。
const OS_DEPENDENT_PATHS = [
	/^\.node-version$/,
	/^\.github\/workflows\/ci\.yml$/,
	/^packages\/agent-core\/(src|test)\/process\//,
	/^packages\/cli\/(src|test)\/(credentials|forward|run)\//,
	/^plugins\/[^/]+\/(build\.mjs$|hooks\/|codex\/)/,
];

// 配るsourceは、OSを分岐するかprocessを起こす中身なら、置き場所に依らずOSで結果が変わる。一覧を手で保たない。
const SOURCE = /^(packages|plugins)\/[^/]+\/src\/.*\.[cm]?[jt]s$/;
const OS_DEPENDENT_CONTENT =
	/process\.platform|\bwin32\b|\bdarwin\b|node:child_process/;

const matches = (rules, file) => rules.some((rule) => rule.test(file));

export function scopeOf(files, contentsOf) {
	if (files.length === 0) return { tests: true, runtimes: true, native: true };
	const code = files.filter((file) => !matches(DOCUMENTS, file));
	const shipped = code.filter((file) => !matches(UBUNTU_ONLY, file));
	return {
		tests: code.length > 0,
		runtimes: shipped.length > 0,
		native: shipped.some(
			(file) =>
				matches(OS_DEPENDENT_PATHS, file) ||
				(SOURCE.test(file) &&
					contentsOf(file).some((text) => OS_DEPENDENT_CONTENT.test(text))),
		),
	};
}

// 差分の前後の中身。足したfileと消したfileは片方だけを持つ。どちらも読めなければ、省かずに失敗する。
function contentsAtMergeAndBase(file) {
	const contents = ["HEAD", "HEAD^1"].flatMap((revision) => {
		try {
			return execFileSync("git", ["show", `${revision}:${file}`], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				maxBuffer: 64 * 1024 * 1024,
			});
		} catch {
			return [];
		}
	});
	if (contents.length === 0) throw new Error(`cannot read ${file}`);
	return contents;
}

// 標準入力は`git diff --name-only`の出力。引数に`all`を渡すと、差分を読まずに全てを走らせる。
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	let input = "";
	if (process.argv[2] !== "all")
		for await (const chunk of process.stdin) input += chunk;
	const { tests, runtimes, native } = scopeOf(
		input.split("\n").filter(Boolean),
		contentsAtMergeAndBase,
	);
	const output = `tests=${tests}\nruntimes=${runtimes}\nnative=${native}\n`;
	process.stdout.write(output);
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, output);
}
