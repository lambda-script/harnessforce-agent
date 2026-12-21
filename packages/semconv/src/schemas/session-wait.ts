import { type Static, Type } from "@sinclair/typebox";
import { Agent, closed, Instant, schemaId, Token } from "./common.js";

export const SESSION_WAIT_KINDS = ["permission", "turn"] as const;
export const SESSION_WAIT_EDGES = ["start", "end"] as const;

const common = {
	agent: Agent,
	agent_session_id: Token(),
	occurred_at: Instant,
};

// semantic-conventions.md「Session wait」: tool_nameを持てるのはpermissionのstartだけで、そこでも省略できる。
// 他の組み合わせにtool_nameを書けないよう、組み合わせごとのobjectに分ける。
// prompt、command、path、toolの入力は、どの形もadditionalPropertiesで拒否する。
export const SessionWaitSchema = Type.Union(
	[
		Type.Object(
			{
				...common,
				kind: Type.Literal("permission"),
				edge: Type.Literal("start"),
				tool_name: Type.Optional(Token()),
			},
			closed,
		),
		Type.Object(
			{
				...common,
				kind: Type.Union(SESSION_WAIT_KINDS.map((k) => Type.Literal(k))),
				edge: Type.Union(SESSION_WAIT_EDGES.map((e) => Type.Literal(e))),
			},
			closed,
		),
	],
	{ $id: schemaId("session-wait") },
);
export type SessionWait = Static<typeof SessionWaitSchema>;
