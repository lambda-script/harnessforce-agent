import { type Static, Type } from "@sinclair/typebox";
import { Agent, Count, closed, Instant, schemaId, Token } from "./common.js";

// semantic-conventions.md「Session turn」: 配列ごとの件数の上限。
export const MAX_TURN_COMPACTIONS = 20;
export const MAX_TURN_ATTACHMENTS = 100;
export const MAX_TURN_USAGE_LIMITS = 4;

export const TURN_ATTACHMENT_KINDS = ["image", "file", "pasted_text"] as const;
export const TURN_COMPACTION_TRIGGERS = ["auto", "manual"] as const;

// Codexは圧縮の契機を持たないため、triggerは省略できる。
export const TurnCompactionSchema = Type.Object(
	{
		occurred_at: Instant,
		pre_tokens: Count,
		post_tokens: Count,
		trigger: Type.Optional(
			Type.Union(TURN_COMPACTION_TRIGGERS.map((t) => Type.Literal(t))),
		),
	},
	closed,
);
export type TurnCompaction = Static<typeof TurnCompactionSchema>;

// 添付の中身とfile名、pathは持たない。種類と大きさだけ。
export const TurnAttachmentSchema = Type.Object(
	{
		kind: Type.Union(TURN_ATTACHMENT_KINDS.map((k) => Type.Literal(k))),
		size_bytes: Count,
	},
	closed,
);
export type TurnAttachment = Static<typeof TurnAttachmentSchema>;

export const TurnUsageLimitSchema = Type.Object(
	{
		window_minutes: Type.Integer({ minimum: 1 }),
		used_percent: Type.Number({ minimum: 0, maximum: 100 }),
		resets_at: Instant,
	},
	closed,
);
export type TurnUsageLimit = Static<typeof TurnUsageLimitSchema>;

// contextは読めなければ省略する。消費率を送らない端末はusage_limitsを空の配列で送る。
export const SessionTurnSchema = Type.Object(
	{
		agent: Agent,
		agent_session_id: Token(),
		turn_id: Token(),
		ended_at: Instant,
		context: Type.Optional(
			Type.Object({ used_tokens: Count, window_tokens: Count }, closed),
		),
		compactions: Type.Array(TurnCompactionSchema, {
			maxItems: MAX_TURN_COMPACTIONS,
		}),
		attachments: Type.Array(TurnAttachmentSchema, {
			maxItems: MAX_TURN_ATTACHMENTS,
		}),
		usage_limits: Type.Array(TurnUsageLimitSchema, {
			maxItems: MAX_TURN_USAGE_LIMITS,
		}),
	},
	{ $id: schemaId("session-turn"), ...closed },
);
export type SessionTurn = Static<typeof SessionTurnSchema>;
