import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { RunGit } from "../process/git.js";

// catch-layers.md「規則を作る処理」: 入力はruleとskillのfile、CLAUDE.md、AGENTS.md、道具の設定file、package scripts、
// CIとdeployのworkflow、利用者のharnessが宣言する境界の設定。上限を超えたとき残すものから順に並べる。
const PATTERNS: readonly (readonly string[])[] = [
	[".claude/harness.json"],
	["**/CLAUDE.md", "**/AGENTS.md", "**/AGENTS.override.md"],
	[".claude/rules/**/*.md"],
	[
		"**/package.json",
		"pnpm-workspace.yaml",
		"**/turbo.json",
		"**/Makefile",
		"lefthook.yml",
	],
	[".github/workflows/*.yml", ".github/workflows/*.yaml"],
	[".gitlab-ci.yml", ".circleci/config.yml", "**/vercel.json"],
	["**/wrangler.toml", "**/wrangler.jsonc"],
	[
		"**/biome.json",
		"**/biome.jsonc",
		"**/eslint.config.*",
		"**/.eslintrc*",
		"**/.eslintignore",
		"**/tsconfig*.json",
		"**/vitest.config.*",
		"**/vitest.workspace.*",
		"**/jest.config.*",
		"**/playwright.config.*",
		"**/pyproject.toml",
		"**/pytest.ini",
		"**/setup.cfg",
		"**/tox.ini",
		"**/mypy.ini",
		"**/ruff.toml",
		"**/.ruff.toml",
		"**/go.mod",
		"**/.golangci.yml",
		"**/.golangci.yaml",
		"**/.golangci.toml",
		"**/Cargo.toml",
		"**/clippy.toml",
		"**/.rubocop.yml",
	],
	[".claude/skills/**/SKILL.md", ".agents/skills/**/SKILL.md"],
];

const MAX_FILE_BYTES = 64 * 1024;
// promptへ渡す本文の合計の上限。超えたfileは本文を渡さないが、hashには数える。
const MAX_TOTAL_BYTES = 512 * 1024;
const MAX_HASHED_BYTES = 1024 * 1024;

export type RuleInput = { path: string; text: string };

export type RuleInputs = { hash: string; files: RuleInput[] };

// repositoryが置いたsymlinkで、repositoryの外のfileや、gitが追跡しないfileをmodelの提供者へ送らない。
async function readInside(
	root: string,
	path: string,
	git: RunGit,
): Promise<Buffer | undefined> {
	try {
		const joined = join(root, path);
		const real = await realpath(joined);
		if (!real.startsWith(`${root}${sep}`)) return undefined;
		if (real !== joined) {
			const target = relative(root, real).split(sep).join("/");
			const tracked = await git(root, [
				"ls-files",
				"-z",
				"--",
				`:(top,literal)${target}`,
			]);
			if (!tracked) return undefined;
		}
		const stats = await lstat(real);
		if (!stats.isFile() || stats.size > MAX_HASHED_BYTES) return undefined;
		return await readFile(real);
	} catch {
		return undefined;
	}
}

/**
 * gitが追跡するfileだけを読む（`.env`や`settings.local.json`のような端末だけのfileを渡さない）。
 * gitのrepositoryの外、gitの失敗、入力が1件も無い場合はundefined。
 */
export async function collectRuleInputs(
	projectRoot: string,
	git: RunGit,
): Promise<RuleInputs | undefined> {
	const listed = await Promise.all(
		PATTERNS.map((group) =>
			git(projectRoot, [
				"ls-files",
				"-z",
				"--",
				...group.map((pattern) => `:(top,glob)${pattern}`),
			]),
		),
	);
	const paths = [
		...new Set(
			listed.flatMap((output) => output?.split("\0").filter(Boolean) ?? []),
		),
	];
	if (paths.length === 0) return undefined;
	const root = await realpath(projectRoot).catch(() => projectRoot);
	const hash = createHash("sha256");
	const files: RuleInput[] = [];
	let total = 0;
	for (const path of paths) {
		const content = await readInside(root, path, git);
		if (content === undefined) continue;
		const digest = createHash("sha256").update(content).digest("hex");
		hash.update(`${path}\0${digest}\0`);
		if (
			content.length > MAX_FILE_BYTES ||
			total + content.length > MAX_TOTAL_BYTES
		)
			continue;
		total += content.length;
		files.push({ path, text: content.toString("utf8") });
	}
	return { hash: hash.digest("hex"), files };
}
