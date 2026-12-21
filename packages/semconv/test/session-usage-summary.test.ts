import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { SessionUsageSummarySchema } from "../src/schemas/session-usage-summary.js";
import {
	sessionUsageSummary as u,
	sessionUsageSummaryV020 as v,
} from "./support/fixtures.js";

const check = compileSchema(SessionUsageSummarySchema);

const skillItems = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		name: `skill-${i}`,
		calls: 1,
		failures: 0,
	}));

describe("session usage summary", () => {
	it("accepts the example", () => expect(check(u)).toBe(true));

	it.each([
		["without first_prompt_id", { first_prompt_id: undefined }],
		[
			"200 items in a list",
			{ skills: { items: skillItems(200), other: u.skills.other } },
		],
		[
			"a 256 code point name",
			{
				skills: {
					items: [{ name: "a".repeat(256), calls: 1, failures: 1 }],
					other: u.skills.other,
				},
			},
		],
	])("accepts a summary %s", (_, overrides) =>
		expect(check(JSON.parse(JSON.stringify({ ...u, ...overrides })))).toBe(
			true,
		),
	);

	it.each([
		["offset-less last_event_at", { last_event_at: "2026-09-26T01:30:00" }],
		["a missing collector_version", { collector_version: undefined }],
		[
			"201 items in a list",
			{ skills: { items: skillItems(201), other: u.skills.other } },
		],
		[
			"an item without calls",
			{
				subagents: {
					items: [{ name: "reviewer", calls: 0, failures: 0 }],
					other: u.subagents.other,
				},
			},
		],
		[
			"a command item with failures",
			{
				commands: {
					items: [{ name: "deploy", calls: 1, failures: 0 }],
					other: u.commands.other,
				},
			},
		],
		[
			"command other with failures",
			{ commands: { items: [], other: { calls: 0, failures: 0 } } },
		],
		[
			"the arguments of a command",
			{
				commands: {
					items: [{ name: "deploy", calls: 1, args: "--prod" }],
					other: u.commands.other,
				},
			},
		],
		[
			"a name with white space",
			{
				mcp_servers: {
					items: [{ name: "my server", calls: 1, failures: 0 }],
					other: u.mcp_servers.other,
				},
			},
		],
		[
			"a name over 256 code points",
			{
				skills: {
					items: [{ name: "a".repeat(257), calls: 1, failures: 0 }],
					other: u.skills.other,
				},
			},
		],
		["a list without other", { skills: { items: [] } }],
		[
			"a compaction trigger other than auto and manual",
			{
				compactions: { auto: 0, manual: 0, resume: 1 },
			},
		],
		["compactions without manual", { compactions: { auto: 1 } }],
		["negative permission requests", { permission_requests: -1 }],
		["an unknown top-level field", { prompt: "fix the build" }],
	])("rejects %s", (_, overrides) =>
		expect(check(JSON.parse(JSON.stringify({ ...u, ...overrides })))).toBe(
			false,
		),
	);
});

const detectors = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		rule: `rule-${i}`,
		caught: 0,
		remaining_at_push: 1,
	}));
const secrets = (count: number) =>
	Array.from({ length: count }, () => ({
		kind: "email",
		location: "prompt",
		count: 1,
	}));
const coverage = (count: number) =>
	Array.from({ length: count }, () => v.local_coverage[0]);
const withV020 = (overrides: object) =>
	JSON.parse(JSON.stringify({ ...v, ...overrides }));

describe("session usage summary 0.2.0 fields", () => {
	it("accepts the example", () => expect(check(v)).toBe(true));

	it.each([
		["200 rule detectors", { rule_detectors: detectors(200) }],
		["100 secrets", { secrets: secrets(100) }],
		["20 coverage readings", { local_coverage: coverage(20) }],
		[
			"a coverage reading with a SHA-256 commit and full coverage",
			{
				local_coverage: [
					{ ...v.local_coverage[0], commit: "f".repeat(64), line_rate: 1 },
				],
			},
		],
		["no detectors", { rule_detectors: undefined }],
	])("accepts a summary with %s", (_, overrides) =>
		expect(check(withV020(overrides))).toBe(true),
	);

	it.each([
		[
			"a pre-push check kind outside the five",
			{ pre_push_checks: { ...v.pre_push_checks, format: 1 } },
		],
		[
			"pre-push checks without other",
			{
				pre_push_checks: { typecheck: 0, build: 0, lint: 0, test: 0 },
			},
		],
		["negative agent pushes", { agent_pushes: -1 }],
		["201 rule detectors", { rule_detectors: detectors(201) }],
		[
			"a detector with the violating text",
			{
				rule_detectors: [
					{ ...v.rule_detectors[0], match: "export default foo" },
				],
			},
		],
		[
			"a detector without remaining_at_push",
			{ rule_detectors: [{ rule: "no-default-export", caught: 1 }] },
		],
		[
			"local stops with a third reason",
			{ local_stops: { rejected: 0, interrupted: 0, denied: 1 } },
		],
		["101 secrets", { secrets: secrets(101) }],
		[
			"a secret of an unknown kind",
			{ secrets: [{ kind: "password", location: "prompt", count: 1 }] },
		],
		[
			"a secret with its value",
			{
				secrets: [
					{ kind: "api_key", location: "prompt", count: 1, value: "sk-x" },
				],
			},
		],
		[
			"a secret in a prompt with a tool name",
			{
				secrets: [
					{ kind: "api_key", location: "prompt", tool_name: "Bash", count: 1 },
				],
			},
		],
		[
			"a secret in a tool input without the tool name",
			{ secrets: [{ kind: "api_key", location: "tool_input", count: 1 }] },
		],
		[
			"a secret in an unknown location",
			{ secrets: [{ kind: "jwt", location: "file", count: 1 }] },
		],
		["21 coverage readings", { local_coverage: coverage(21) }],
		[
			"a line rate above 1",
			{ local_coverage: [{ ...v.local_coverage[0], line_rate: 1.01 }] },
		],
		[
			"a line rate as a percentage string",
			{ local_coverage: [{ ...v.local_coverage[0], line_rate: "82%" }] },
		],
		[
			"a short commit",
			{ local_coverage: [{ ...v.local_coverage[0], commit: "abc1234" }] },
		],
		[
			"a coverage reading with the report path",
			{
				local_coverage: [
					{ ...v.local_coverage[0], path: "coverage/lcov.info" },
				],
			},
		],
		["fractional limit hits", { limit_hits: 0.5 }],
	])("rejects %s", (_, overrides) =>
		expect(check(withV020(overrides))).toBe(false),
	);
});
