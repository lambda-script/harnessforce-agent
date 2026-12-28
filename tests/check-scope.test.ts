import { describe, expect, it } from "vitest";
import { scopeOf } from "../scripts/check-scope.mjs";

const NONE = { tests: false, runtimes: false, native: false };
const UBUNTU = { tests: true, runtimes: false, native: false };
const LINUX = { tests: true, runtimes: true, native: false };
const ALL = { tests: true, runtimes: true, native: true };

// 差分の前後のfileの中身。指定の無いfileは、OSに触れない中身とする。
const scope = (files: string[], contents: Record<string, string[]> = {}) =>
	scopeOf(files, (file) => contents[file] ?? ["export const value = 1;"]);

describe("checks a pull request runs", () => {
	it.each([
		"README.md",
		"SECURITY.md",
		"AGENTS.md",
		"docs/development.md",
		"docs/specs/release-checks.md",
		"packages/cli/README.md",
		"packages/semconv/CHANGELOG.md",
	])("runs no test suite for the document %s", (file) =>
		expect(scope([file])).toEqual(NONE),
	);

	// どのOSでも同じ結果になる検査だけが読むfile。
	it.each([
		".changeset/brave-owls.md",
		".claude-plugin/marketplace.json",
		".agents/plugins/marketplace.json",
		".claude/harness.json",
		".github/workflows/release.yml",
		".github/workflows/egress-real.yml",
		"distribution/harnessforce/skills/setup/SKILL.md",
		"plugins/harnessforce/evals/setup/case/prompt.md",
		"plugins/harnessforce/evals-no-mcp/setup/case/prompt.md",
		"scripts/verify-published.mjs",
		"tests/plugin.test.ts",
		"biome.json",
		"knip.jsonc",
		"renovate.json",
		"LICENSE",
	])("tests only the ubuntu check job for %s", (file) =>
		expect(scope([file], { [file]: ['process.platform === "win32"'] })).toEqual(
			UBUNTU,
		),
	);

	it.each([
		"packages/agent-core/src/ingest.ts",
		"packages/cli/test/login/login.test.ts",
		"packages/recorder/src/index.ts",
		"packages/semconv/package.json",
		"plugins/harnessforce/src/main.ts",
		// 配るSKILL.mdとpluginのREADMEは、文書ではなく配布物である。
		"plugins/harnessforce/skills/record-session/SKILL.md",
		"plugins/harnessforce/README.md",
		"package.json",
		"pnpm-lock.yaml",
		"scripts/nested/README.md",
		"a-file-no-rule-names",
	])("tests only on Linux for %s", (file) =>
		expect(scope([file])).toEqual(LINUX),
	);

	// 中身を見なくてもOSで結果が変わるpath（docs/specs/release-checks.md）。
	it.each([
		".node-version",
		".github/workflows/ci.yml",
		"packages/agent-core/src/process/lookup.ts",
		"packages/agent-core/test/process/git.test.ts",
		"packages/cli/src/credentials/keyctl.ts",
		"packages/cli/test/credentials/windows-keychain.test.ts",
		"packages/cli/src/forward/port.ts",
		"packages/cli/src/run/launch.ts",
		"plugins/harnessforce/build.mjs",
		"plugins/harnessforce/codex/hooks.json",
	])("tests on macOS and Windows too for %s", (file) =>
		expect(scope([file])).toEqual(ALL),
	);

	it.each([
		'if (process.platform === "win32") {}',
		'const shell = os === "darwin";',
		'import { spawn } from "node:child_process";',
	])("tests on macOS and Windows too for a source file with %s", (content) => {
		const file = "packages/cli/src/status/command.ts";
		expect(scope([file], { [file]: [content] })).toEqual(ALL);
	});

	// 分岐を消した差分は、消す前の中身で分かる。
	it("reads the content before the change too", () => {
		const file = "plugins/harnessforce/src/main.ts";
		expect(
			scope([file], { [file]: ["export {};", "process.platform"] }),
		).toEqual(ALL);
	});

	// testの中の分岐は、配る物を変えない。OSごとの失敗は、公開の前の全件で分かる。
	it("does not read the content of a test file", () => {
		const file = "packages/cli/test/login/login.test.ts";
		expect(scope([file], { [file]: ["process.platform"] })).toEqual(LINUX);
	});

	it("takes the widest scope among the changed files", () => {
		expect(scope(["README.md", "tests/plugin.test.ts"])).toEqual(UBUNTU);
		expect(scope(["README.md", "pnpm-lock.yaml"])).toEqual(LINUX);
		expect(scope(["README.md", ".node-version"])).toEqual(ALL);
	});

	// 差分が読めていないときは、何も省かない。
	it("runs everything when no changed file is known", () =>
		expect(scope([])).toEqual(ALL));
});
