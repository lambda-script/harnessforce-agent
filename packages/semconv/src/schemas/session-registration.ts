import { type Static, Type } from "@sinclair/typebox";
import {
	Agent,
	CommitSha,
	closed,
	Instant,
	RepositorySlug,
	schemaId,
	Token,
} from "./common.js";

export const REGISTRATION_SOURCES = ["hook", "cli", "mcp", "import"] as const;

// infrastructure.md「有効にする」: hostの計測の状態。`windows`と`container`は計測しない環境であることを示す。
export const HOST_METRICS_STATES = [
	"on",
	"off",
	"windows",
	"container",
] as const;
export type HostMetricsState = (typeof HOST_METRICS_STATES)[number];

// client-collection-control.md「metadataだけの構成」: そのsessionで端末が送るものを、端末が自分の構成から書く。
// serverは端末が送らない構成を推測せず、画面はこの値を根拠に「取得しない」を0件と区別する。
export const SendConfigurationSchema = Type.Object(
	{
		// agentのOTLPのsignalごとに、この端末が送るか。
		otlp: Type.Object(
			{
				logs: Type.Boolean(),
				traces: Type.Boolean(),
				metrics: Type.Boolean(),
			},
			closed,
		),
		// 本文の区分（privacy-and-retention.md「本文データ」）ごとに、この端末が送るか。
		content: Type.Object(
			{ prompts: Type.Boolean(), model_and_tools: Type.Boolean() },
			closed,
		),
		// config snapshotと利用の要約を送るか（`omit_config_and_usage`が`on`の端末は偽）。
		config_and_usage: Type.Boolean(),
		// この欄を持たない版のclientは省略する。serverは省略から計測の状態を推測しない。
		host_metrics: Type.Optional(
			Type.Union(HOST_METRICS_STATES.map((s) => Type.Literal(s))),
		),
	},
	closed,
);
export type SendConfiguration = Static<typeof SendConfigurationSchema>;

export const registrationProperties = {
	agent: Agent,
	agent_session_id: Token(),
	first_prompt_id: Type.Optional(Token()),
	repository: Type.Optional(RepositorySlug),
	branch: Type.Optional(Token()),
	commit: Type.Optional(CommitSha),
	issue_identifier: Type.Optional(Token(300)),
	// agent-coverage.md「Antigravity」: OTLPを送らないagentのSessionが、登録でmodelを知らせる。
	model: Type.Optional(Token(128)),
	source: Type.Union(REGISTRATION_SOURCES.map((s) => Type.Literal(s))),
	started_at: Instant,
	send_configuration: Type.Optional(SendConfigurationSchema),
};

export const SessionRegistrationSchema = Type.Object(registrationProperties, {
	$id: schemaId("session-registration"),
	...closed,
});
export type SessionRegistration = Static<typeof SessionRegistrationSchema>;
