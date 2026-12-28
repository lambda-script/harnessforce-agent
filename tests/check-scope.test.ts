import { describe, expect, it } from "vitest";
import { scopeOf } from "../scripts/check-scope.mjs";

const NONE = { tests: false, os: false };
const UBUNTU = { tests: true, os: false };
const ALL = { tests: true, os: true };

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
		expect(scopeOf([file])).toEqual(NONE),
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
	])("tests only on ubuntu for %s", (file) =>
		expect(scopeOf([file])).toEqual(UBUNTU),
	);

	it.each([
		"packages/agent-core/src/ingest.ts",
		"packages/cli/test/run/run.test.ts",
		"packages/recorder/src/index.ts",
		"packages/semconv/package.json",
		"packages/test-support/src/temp-dir.ts",
		"plugins/harnessforce/src/main.ts",
		// 配るSKILL.mdとpluginのREADMEは、文書ではなく配布物である。
		"plugins/harnessforce/skills/record-session/SKILL.md",
		"plugins/harnessforce/README.md",
		"package.json",
		"pnpm-lock.yaml",
		".node-version",
		".github/workflows/ci.yml",
		"scripts/nested/README.md",
		"a-file-no-rule-names",
	])("tests on every OS for %s", (file) =>
		expect(scopeOf([file])).toEqual(ALL),
	);

	it("takes the widest scope among the changed files", () => {
		expect(scopeOf(["README.md", "tests/plugin.test.ts"])).toEqual(UBUNTU);
		expect(scopeOf(["README.md", "pnpm-lock.yaml"])).toEqual(ALL);
	});

	// 差分が読めていないときは、何も省かない。
	it("runs everything when no changed file is known", () =>
		expect(scopeOf([])).toEqual(ALL));
});
