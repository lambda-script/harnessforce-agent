import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import {
	MCP_AGENT_QUERIES,
	MCP_AGENT_QUERY_WORD,
	MCP_AGENT_QUERY_WORD_PATTERN,
	MCP_AGENT_TOOLS,
	openResult,
} from "../src/index.js";

const tools = Object.entries(MCP_AGENT_TOOLS);

// mcp.md「agentとの契約」: この時点の契約は12のtool、分岐に使うerrorのcode、1つの`q`。
describe("the mcp agent contract", () => {
	it("names the tools the plugin calls", () =>
		expect(Object.keys(MCP_AGENT_TOOLS).sort()).toEqual([
			"aggregate_sessions",
			"complete_session",
			"get_issue",
			"get_metric_catalog",
			"get_metric_series",
			"get_session",
			"list_evaluations",
			"list_issues",
			"list_sessions",
			"search_artifacts",
			"search_logs",
			"start_session",
		]));

	it("names the error codes the plugin branches on", () =>
		expect(
			Object.fromEntries(tools.map(([name, tool]) => [name, tool.errorCodes])),
		).toEqual({
			get_issue: ["not_found"],
			start_session: ["forbidden", "conflict"],
			complete_session: ["forbidden", "conflict"],
			list_issues: [],
			list_sessions: [],
			aggregate_sessions: [],
			get_session: [],
			search_logs: [],
			list_evaluations: [],
			search_artifacts: [],
			get_metric_catalog: [],
			get_metric_series: [],
		}));

	it.each(tools)("accepts the input examples of %s", (_, tool) => {
		const check = compileSchema(tool.input);
		for (const example of tool.inputExamples) expect(check(example)).toBe(true);
	});

	it.each(tools)("refuses an input field %s does not define", (_, tool) => {
		const check = compileSchema(tool.input);
		expect(check({ ...tool.inputExamples[0], project_key: "ENG" })).toBe(false);
	});

	it("puts the word of every query where the word pattern allows a word", () => {
		const word = new RegExp(MCP_AGENT_QUERY_WORD_PATTERN);
		for (const query of MCP_AGENT_QUERIES)
			expect(query.split(" ")).toContain(MCP_AGENT_QUERY_WORD);
		expect(["login", "auth/flow"].every((w) => word.test(w))).toBe(true);
		expect(
			["-login", "status:open", "two words"].some((w) => word.test(w)),
		).toBe(false);
	});
});

describe("the results of the mcp agent contract", () => {
	const issues = MCP_AGENT_TOOLS.list_issues.result;
	const result = {
		items: [
			{
				identifier: "acme/app#42",
				title: "Fix the login",
				updated_at: "2026-11-22T09:00:00Z",
				state: "open",
			},
		],
		next_cursor: null,
	};

	it("lets the server add fields when it is opened", () =>
		expect(compileSchema(openResult(issues))(result)).toBe(true));

	it("refuses a field the plugin does not read while it stays closed", () =>
		expect(compileSchema(issues)(result)).toBe(false));

	it("keeps the closed schema as it was after opening", () => {
		openResult(issues);
		expect(issues.additionalProperties).toBe(false);
		expect(issues.properties.items.items.additionalProperties).toBe(false);
	});
});

// mcp.md「agentとの契約」の3つの読み取りのtool: agentが送る入力と読む結果の項目。
describe("the inputs of the pull request and metric tools", () => {
	const search = compileSchema(MCP_AGENT_TOOLS.search_artifacts.input);
	const series = compileSchema(MCP_AGENT_TOOLS.get_metric_series.input);
	const range = {
		from: "2026-12-01T00:00:00Z",
		to: "2026-12-08T00:00:00Z",
	};

	it("takes the q, sort and limit of search_artifacts", () => {
		for (const sort of ["opened", "merged", "cost", "sessions"])
			expect(search({ ...range, q: "state:merged", sort, limit: 100 })).toBe(
				true,
			);
	});

	it.each([
		["no from", { to: range.to }],
		["no to", { from: range.from }],
		["a time without an offset", { ...range, from: "2026-12-01T00:00:00" }],
		["an unknown sort", { ...range, sort: "title" }],
		["a limit over 100", { ...range, limit: 101 }],
		["a cursor", { ...range, cursor: "n" }],
	])("refuses %s for search_artifacts", (_, input) =>
		expect(search(input)).toBe(false),
	);

	it("takes up to four metrics with the optional split and comparison", () =>
		expect(
			series({
				...range,
				metrics: ["a", "b", "c", "d"],
				granularity: "1d",
				group_by: "model",
				compare: "previous_period",
			}),
		).toBe(true));

	it.each([
		["no metric", { ...range, metrics: [] }],
		["five metrics", { ...range, metrics: ["a", "b", "c", "d", "e"] }],
		["no from", { to: range.to, metrics: ["a"] }],
		["a q", { ...range, metrics: ["a"], q: "model:x" }],
		["a split by person", { ...range, metrics: ["a"], group_by: "actor" }],
	])("refuses %s for get_metric_series", (_, input) =>
		expect(series(input)).toBe(false),
	);
});

// 本体の結果はsnake_caseで返る（mcp.md「結果」）。開いたschemaは、agentが読まない項目を許す。
describe("the results of the pull request and metric tools", () => {
	const opened = (name: keyof typeof MCP_AGENT_TOOLS) =>
		compileSchema(openResult(MCP_AGENT_TOOLS[name].result));

	const row = {
		fact: {
			item: {
				title: "Fix the login",
				number: 42,
				repository: "acme/app",
				state: "merged",
				merge_duration_ms: 3_600_000,
				opened_at: "2026-12-01T00:00:00.000Z",
				url: "https://github.com/acme/app/pull/42",
			},
			revert: { state: "reverted" },
			cost_usd: null,
		},
		waiting_ms: null,
	};
	const page = {
		items: [row],
		next_cursor: null,
		total: 10_000,
		total_capped: true,
	};

	it("reads the rows and the count of search_artifacts", () =>
		expect(opened("search_artifacts")(page)).toBe(true));

	it.each(["items", "total", "total_capped"] as const)(
		"refuses a page of search_artifacts without %s",
		(field) => {
			const { [field]: _, ...lacking } = page;
			expect(opened("search_artifacts")(lacking)).toBe(false);
		},
	);

	it.each([
		["item", "title"],
		["item", "number"],
		["item", "repository"],
		["item", "state"],
		["item", "merge_duration_ms"],
		["item", "opened_at"],
		["fact", "revert"],
		["fact", "cost_usd"],
	])("refuses a row whose %s lacks %s", (level, field) => {
		const lacking = structuredClone(page);
		const fact = lacking.items[0]?.fact as Record<string, unknown>;
		const holder = level === "item" ? fact.item : fact;
		delete (holder as Record<string, unknown>)[field];
		expect(opened("search_artifacts")(lacking)).toBe(false);
	});

	it("reads the names of the metric catalog", () => {
		const item = {
			name: "claude_code.cost.usage",
			type: "sum",
			unit: "USD",
			last_received_at: "2026-12-07T23:00:00+00:00",
		};
		const check = opened("get_metric_catalog");
		expect(check({ items: [item], next_cursor: null })).toBe(true);
		const { name: _, ...nameless } = item;
		expect(check({ items: [nameless] })).toBe(false);
	});

	const metrics = [
		{
			name: "claude_code.cost.usage",
			type: "sum",
			unit: "USD",
			aggregation: "sum",
			series: [
				{
					group: null,
					points: [{ start: "2026-12-01T00:00:00Z", value: 1.5 }],
				},
			],
		},
		{ name: "unknown", type: null, unit: null, series: [] },
	];

	it.each([
		["no comparison", null],
		["the previous period", { status: "ok", metrics }],
		["a previous period out of retention", { status: "beyond_retention" }],
	])("reads a metric series with %s", (_, baseline) =>
		expect(opened("get_metric_series")({ metrics, baseline })).toBe(true),
	);

	it("refuses a compared period that lost its series", () =>
		expect(
			opened("get_metric_series")({ metrics, baseline: { status: "ok" } }),
		).toBe(false));
});
