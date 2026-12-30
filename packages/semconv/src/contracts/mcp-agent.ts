import { Type } from "@sinclair/typebox";
import { Agent, closed, Token } from "../schemas/common.js";

// mcp.md「agentとの契約」: pluginの資産（skill、command、session context）が名前で呼ぶMCPのtoolと、送る`q`の正本。
// 入力のschemaは閉じたobjectとし、本体のtoolの`inputSchema`の部分集合とする。結果のschemaはagentが読む項目だけを持つ。
// 結果は、本体の検査では未知の項目を許す開いたobjectとして、agentの検査では閉じたobjectとして当てる（`openResult`）。

const IssueIdentifier = Token(300);
const SessionId = Type.String({
	pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ format: "date-time" });

// 指標の名前と区間の開始、値。型と単位は、点が無ければnullになる。
const MetricSeriesList = Type.Array(
	Type.Object(
		{
			name: Type.String(),
			type: Type.Union([Type.String(), Type.Null()]),
			unit: Type.Union([Type.String(), Type.Null()]),
			series: Type.Array(
				Type.Object(
					{
						group: Type.Union([Type.String(), Type.Null()]),
						points: Type.Array(
							Type.Object({ start: Instant, value: Type.Number() }, closed),
						),
					},
					closed,
				),
			),
		},
		closed,
	),
);

// `reverted`は`fact.item.state`ではなく`fact.revert.state`に入る。
const PullRequestRow = Type.Object(
	{
		fact: Type.Object(
			{
				item: Type.Object(
					{
						title: Type.String(),
						number: Type.Integer(),
						repository: Type.String(),
						state: Type.String(),
						merge_duration_ms: Type.Union([Type.Number(), Type.Null()]),
						opened_at: Instant,
					},
					closed,
				),
				revert: Type.Object({ state: Type.String() }, closed),
				cost_usd: Type.Union([Type.Number(), Type.Null()]),
			},
			closed,
		),
	},
	closed,
);

const IssueSummary = Type.Object(
	{ identifier: Type.String(), title: Type.String() },
	closed,
);

// session contextが過去の作業を調べる入口として名指すtool。期間はどのtoolでも必須で、絞り込みの`q`はagentが定めて送らない。
const TimeRange = Type.Object({ from: Instant, to: Instant }, closed);
const TIME_RANGE_EXAMPLE = {
	from: "2026-12-01T00:00:00Z",
	to: "2026-12-08T00:00:00Z",
};

export const MCP_AGENT_TOOLS = {
	get_issue: {
		input: Type.Object({ identifier: IssueIdentifier }, closed),
		inputExamples: [{ identifier: "acme/app#42" }],
		result: IssueSummary,
		errorCodes: ["not_found"],
	},
	start_session: {
		input: Type.Object(
			{
				issue_identifier: IssueIdentifier,
				agent: Agent,
				agent_session_id: Token(),
			},
			closed,
		),
		inputExamples: [
			{
				issue_identifier: "acme/app#42",
				agent: "claude_code",
				agent_session_id: "0b6f3c2e-5d1a-4c8e-9f7a-2e4d6b8a1c3f",
			},
		],
		result: Type.Object({ session_id: SessionId }, closed),
		errorCodes: ["forbidden", "conflict"],
	},
	complete_session: {
		input: Type.Object({ session_id: SessionId }, closed),
		inputExamples: [{ session_id: "018f2a4b-6c7d-7e8f-9a0b-1c2d3e4f5a6b" }],
		result: Type.Object({}, closed),
		errorCodes: ["forbidden", "conflict"],
	},
	list_issues: {
		input: Type.Object(
			{ q: Type.String(), sort: Type.Literal("updated") },
			closed,
		),
		inputExamples: [
			{ q: "-status:resolved,not_planned login", sort: "updated" },
		],
		result: Type.Object(
			{
				items: Type.Array(
					Type.Object(
						{
							identifier: Type.String(),
							title: Type.String(),
							updated_at: Instant,
						},
						closed,
					),
				),
			},
			closed,
		),
		errorCodes: [],
	},
	list_sessions: {
		input: TimeRange,
		inputExamples: [TIME_RANGE_EXAMPLE],
		result: Type.Object(
			{ items: Type.Array(Type.Object({ session_id: SessionId }, closed)) },
			closed,
		),
		errorCodes: [],
	},
	aggregate_sessions: {
		input: Type.Object(
			{
				from: Instant,
				to: Instant,
				kind: Type.Union([
					Type.Literal("by_issue"),
					Type.Literal("by_agent"),
					Type.Literal("by_actor"),
				]),
			},
			closed,
		),
		inputExamples: [{ ...TIME_RANGE_EXAMPLE, kind: "by_actor" }],
		result: Type.Object({}, closed),
		errorCodes: [],
	},
	get_session: {
		input: Type.Object({ session_id: SessionId }, closed),
		inputExamples: [{ session_id: "018f2a4b-6c7d-7e8f-9a0b-1c2d3e4f5a6b" }],
		result: Type.Object({}, closed),
		errorCodes: [],
	},
	search_logs: {
		input: TimeRange,
		inputExamples: [TIME_RANGE_EXAMPLE],
		result: Type.Object({}, closed),
		errorCodes: [],
	},
	list_evaluations: {
		input: TimeRange,
		inputExamples: [TIME_RANGE_EXAMPLE],
		result: Type.Object({}, closed),
		errorCodes: [],
	},
	search_artifacts: {
		input: Type.Object(
			{
				q: Type.Optional(Type.String()),
				sort: Type.Optional(
					Type.Union([
						Type.Literal("opened"),
						Type.Literal("merged"),
						Type.Literal("cost"),
						Type.Literal("sessions"),
					]),
				),
				from: Instant,
				to: Instant,
				limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
			},
			closed,
		),
		inputExamples: [
			{ ...TIME_RANGE_EXAMPLE, q: "state:merged", sort: "merged", limit: 20 },
		],
		result: Type.Object(
			{
				items: Type.Array(PullRequestRow),
				total: Type.Integer(),
				total_capped: Type.Boolean(),
			},
			closed,
		),
		errorCodes: [],
	},
	get_metric_catalog: {
		input: Type.Object({}, closed),
		inputExamples: [{}],
		result: Type.Object(
			{
				items: Type.Array(
					Type.Object(
						{
							name: Type.String(),
							type: Type.String(),
							unit: Type.String(),
							last_received_at: Instant,
						},
						closed,
					),
				),
			},
			closed,
		),
		errorCodes: [],
	},
	get_metric_series: {
		input: Type.Object(
			{
				metrics: Type.Array(Type.String(), { minItems: 1, maxItems: 4 }),
				from: Instant,
				to: Instant,
				granularity: Type.Optional(
					Type.Union([
						Type.Literal("1m"),
						Type.Literal("15m"),
						Type.Literal("1h"),
						Type.Literal("1d"),
					]),
				),
				group_by: Type.Optional(
					Type.Union([
						Type.Literal("agent"),
						Type.Literal("model"),
						Type.Literal("project"),
						Type.Literal("repository"),
					]),
				),
				compare: Type.Optional(Type.Literal("previous_period")),
			},
			closed,
		),
		inputExamples: [
			{ ...TIME_RANGE_EXAMPLE, metrics: ["claude_code.cost.usage"] },
		],
		// `baseline`は`compare`を送らなければnull。保持期間より前を含めば`beyond_retention`で、系列を持たない。
		result: Type.Object(
			{
				metrics: MetricSeriesList,
				baseline: Type.Union([
					Type.Null(),
					Type.Object(
						{ status: Type.Literal("ok"), metrics: MetricSeriesList },
						closed,
					),
					Type.Object({ status: Type.Literal("beyond_retention") }, closed),
				]),
			},
			closed,
		),
		errorCodes: [],
	},
} as const;

export type McpAgentToolName = keyof typeof MCP_AGENT_TOOLS;

/** `q`の中で、agentが作業の要約から選ぶ1語の自由文を置く位置。 */
export const MCP_AGENT_QUERY_WORD = "<word>";

/** `<word>`に置ける語。空白と`:`を含まず、`-`で始まらない。 */
export const MCP_AGENT_QUERY_WORD_PATTERN = "^[^\\s:-][^\\s:]*$";

/** agentが`list_issues`の`q`として送る文字列。 */
export const MCP_AGENT_QUERIES = [
	`-status:resolved,not_planned ${MCP_AGENT_QUERY_WORD}`,
] as const;

/**
 * 結果のschemaを、未知の項目を許す開いたobjectへ写す（本体の検査が使う）。入れ子のobjectと配列の要素にも当てる。
 * 本体が結果に項目を加えても契約を破らないようにするためである（read-api.md「互換性」の未知のfieldを無視する規則）。
 */
export function openResult<T>(schema: T): T {
	return open(schema) as T;
}

// TypeBoxの型の印（symbolのkey）も写し、TypeBoxのvalidatorでも同じschemaとして読めるようにする。
function open(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(open);
	if (typeof value !== "object" || value === null) return value;
	const opened: Record<PropertyKey, unknown> = {};
	for (const key of Reflect.ownKeys(value)) {
		if (key === "additionalProperties") continue;
		opened[key] = open((value as Record<PropertyKey, unknown>)[key]);
	}
	return opened;
}
