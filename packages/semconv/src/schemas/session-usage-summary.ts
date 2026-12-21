import { type Static, Type } from "@sinclair/typebox";
import { REDACTION_KINDS } from "../redaction.js";
import {
	Agent,
	CommitSha,
	Count,
	closed,
	Instant,
	SemVer,
	schemaId,
	Token,
} from "./common.js";
import { CHECK_KINDS } from "./repository-rules.js";

const Calls = Type.Integer({ minimum: 1 });
// semantic-conventions.md「Session usage summary」: 1つの一覧のitemsの上限。残りはotherへ加える。
const limited = { maxItems: 200 };

// skills、subagents、mcp_serversの一覧。
const CallList = Type.Object(
	{
		items: Type.Array(
			Type.Object({ name: Token(), calls: Calls, failures: Count }, closed),
			limited,
		),
		other: Type.Object({ calls: Count, failures: Count }, closed),
	},
	closed,
);

// commandの展開には失敗の記録が無いため、0と数えた失敗を持たない。
const CommandList = Type.Object(
	{
		items: Type.Array(
			Type.Object({ name: Token(), calls: Calls }, closed),
			limited,
		),
		other: Type.Object({ calls: Count }, closed),
	},
	closed,
);

const SecretCount = {
	kind: Type.Union(REDACTION_KINDS.map((k) => Type.Literal(k))),
	count: Count,
};
// tool_nameは、toolの入力と出力で見つけたときだけ持つ。
const Secret = Type.Union([
	Type.Object({ ...SecretCount, location: Type.Literal("prompt") }, closed),
	Type.Object(
		{
			...SecretCount,
			location: Type.Union([
				Type.Literal("tool_input"),
				Type.Literal("tool_output"),
			]),
			tool_name: Token(),
		},
		closed,
	),
]);

// collector_versionの0.2.0で加えた項目（catch-layers.md「送信」）。本体は欠けた項目を0ではなく未計測として扱うため、
// どれも省略できる。commandの文字列、fileのpath、違反した文字列、秘密の値を持たない。
const CatchLayerCounts = {
	pre_push_checks: Type.Optional(
		Type.Object(
			Object.fromEntries(CHECK_KINDS.map((k) => [k, Count])) as Record<
				(typeof CHECK_KINDS)[number],
				typeof Count
			>,
			closed,
		),
	),
	agent_pushes: Type.Optional(Count),
	rule_detectors: Type.Optional(
		Type.Array(
			Type.Object(
				{ rule: Token(), caught: Count, remaining_at_push: Count },
				closed,
			),
			{ maxItems: 200 },
		),
	),
	local_stops: Type.Optional(
		Type.Object({ rejected: Count, interrupted: Count }, closed),
	),
	secrets: Type.Optional(Type.Array(Secret, { maxItems: 100 })),
	local_coverage: Type.Optional(
		Type.Array(
			Type.Object(
				{
					commit: CommitSha,
					line_rate: Type.Number({ minimum: 0, maximum: 1 }),
					measured_at: Instant,
				},
				closed,
			),
			{ maxItems: 20 },
		),
	),
	limit_hits: Type.Optional(Count),
};

// itemsのnameとrule_detectorsのruleの重複、failuresがcallsを超える値、started_atがlast_event_atより後の値もschema違反だが、
// JSON Schemaでは表せないため、受け取る側が別に確かめる。
export const SessionUsageSummarySchema = Type.Object(
	{
		agent: Agent,
		agent_session_id: Token(),
		first_prompt_id: Type.Optional(Token()),
		started_at: Instant,
		last_event_at: Instant,
		collector_version: SemVer,
		skills: CallList,
		commands: CommandList,
		subagents: CallList,
		mcp_servers: CallList,
		permission_requests: Count,
		compactions: Type.Object({ auto: Count, manual: Count }, closed),
		...CatchLayerCounts,
	},
	{ $id: schemaId("session-usage-summary"), ...closed },
);
export type SessionUsageSummary = Static<typeof SessionUsageSummarySchema>;
