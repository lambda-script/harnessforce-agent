import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { ConfigSnapshotSchema } from "../src/schemas/config-snapshot.js";
import {
	CHANGE_CLASSES,
	CHECK_KINDS,
	COVERAGE_REPORT_FORMATS,
	REPOSITORY_RULES_MAX_BYTES,
	RepositoryRulesSchema,
} from "../src/schemas/repository-rules.js";
import { configSnapshot, repositoryRules as r } from "./support/fixtures.js";

const check = compileSchema(RepositoryRulesSchema);
const checkSnapshot = compileSchema(ConfigSnapshotSchema);
const withRules = (overrides: object) =>
	JSON.parse(JSON.stringify({ ...r, ...overrides }));
const [biome] = r.tools;

describe("repository rules", () => {
	it("accepts the example", () => expect(check(r)).toBe(true));

	it("fixes the vocabularies", () => {
		expect(CHECK_KINDS).toEqual([
			"typecheck",
			"build",
			"lint",
			"test",
			"other",
		]);
		expect(CHANGE_CLASSES).toEqual(["irreversible", "external"]);
		expect(COVERAGE_REPORT_FORMATS).toEqual([
			"istanbul_summary",
			"lcov",
			"cobertura",
		]);
		expect(REPOSITORY_RULES_MAX_BYTES).toBe(64 * 1024);
	});

	it("keeps the example within the size limit", () =>
		expect(
			new TextEncoder().encode(JSON.stringify(r)).length,
		).toBeLessThanOrEqual(REPOSITORY_RULES_MAX_BYTES));

	it.each([
		["without the verification context", { verification_context: undefined }],
		["without tools and detectors", { tools: [], detector_rules: [] }],
		["a glob with a space", { test_files: ["my tests/**"] }],
	])("accepts rules %s", (_, overrides) =>
		expect(check(withRules(overrides))).toBe(true),
	);

	it.each([
		["offset-less built_at", { built_at: "2026-12-21T08:00:00" }],
		["a non-hex input hash", { input_hash: "not-a-hash" }],
		["built_by without the session", { built_by: { agent: "claude_code" } }],
		[
			"a rule body in a tool",
			{ tools: [{ ...biome, body: "Do not use biome-ignore." }] },
		],
		[
			"a command of an unknown kind",
			{
				tools: [
					{ ...biome, commands: [{ pattern: "\\bbiome\\b", kind: "format" }] },
				],
			},
		],
		["an empty glob", { test_files: [""] }],
		[
			"an empty regular expression",
			{ tools: [{ ...biome, suppressions: [""] }] },
		],
		[
			"a CI job running other",
			{ ci_jobs: [{ job: "misc", kinds: ["other"] }] },
		],
		["a CI job with no kind", { ci_jobs: [{ job: "deploy", kinds: [] }] }],
		[
			"a CI job name with white space",
			{ ci_jobs: [{ job: "unit tests", kinds: ["test"] }] },
		],
		[
			"an unknown coverage format",
			{ coverage_reports: [{ path: "coverage/**", format: "jacoco" }] },
		],
		[
			"a change class for loosening a gate",
			{ change_classes: [{ path: ".github/**", class: "boundary" }] },
		],
		[
			"lint strength as a flag",
			{ strength: { lint_errors: true, lint_warnings: 0, type_strict: true } },
		],
		["a negative lint count", { strength: { ...r.strength, lint_errors: -1 } }],
		["a lint scope without exclude", { lint_scope: { include: ["**"] } }],
		["a detector rule with white space", { detector_rules: ["no default"] }],
		["a file name", { files: ["CLAUDE.md"] }],
		["a missing detector list", { detector_rules: undefined }],
	])("rejects %s", (_, overrides) =>
		expect(check(withRules(overrides))).toBe(false),
	);
});

describe("config snapshot with repository rules", () => {
	it("accepts a snapshot with repository_rules", () =>
		expect(checkSnapshot({ ...configSnapshot, repository_rules: r })).toBe(
			true,
		));

	it("rejects a snapshot whose repository_rules break the schema", () =>
		expect(
			checkSnapshot({
				...configSnapshot,
				repository_rules: withRules({ input_hash: "x" }),
			}),
		).toBe(false));
});
