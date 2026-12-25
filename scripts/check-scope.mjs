// pull requestの差分から、CIで走らせるtestを決める。どの規則にも当たらないfileは、全てを走らせる。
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

const matches = (rules, file) => rules.some((rule) => rule.test(file));

export function scopeOf(files) {
	if (files.length === 0) return { tests: true, os: true };
	const code = files.filter((file) => !matches(DOCUMENTS, file));
	return {
		tests: code.length > 0,
		os: code.some((file) => !matches(UBUNTU_ONLY, file)),
	};
}

// 標準入力は`git diff --name-only`の出力。引数に`all`を渡すと、差分を読まずに全てを走らせる。
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	let input = "";
	if (process.argv[2] !== "all")
		for await (const chunk of process.stdin) input += chunk;
	const { tests, os } = scopeOf(input.split("\n").filter(Boolean));
	const output = `tests=${tests}\nos=${os}\n`;
	process.stdout.write(output);
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, output);
}
