import { type Static, Type } from "@sinclair/typebox";
import { Count, closed, Instant, SemVer, schemaId, Token } from "./common.js";
import { registrationProperties } from "./session-registration.js";

// agent-coverage.md「Codexのcloud」: 端末で読んだsessionは`import`、cloudから取り込んだsessionは`cloud`。
export const IMPORT_SOURCES = ["import", "cloud"] as const;

// 1つの要素が持つmodelの上限。
export const MAX_IMPORT_MODELS = 32;

const ToolCallSummary = Type.Object(
	{ tool: Token(128), calls: Count, failures: Type.Optional(Count) },
	closed,
);

// session-scope.md「modelと費用」: modelごとのtoken数。複数のmodelを1つにまとめず、単価の分からないmodelだけを費用から外せるようにする。
// 同じmodelを重ねない。
export const ModelTokensSchema = Type.Object(
	{
		model: Token(128),
		input_tokens: Count,
		output_tokens: Count,
		cache_read_tokens: Type.Optional(Count),
		cache_write_tokens: Type.Optional(Count),
	},
	closed,
);
export type ModelTokens = Static<typeof ModelTokensSchema>;

export const SessionImportSchema = Type.Object(
	{
		...registrationProperties,
		source: Type.Union(IMPORT_SOURCES.map((s) => Type.Literal(s))),
		ended_at: Instant,
		model: Token(128),
		input_tokens: Count,
		output_tokens: Count,
		// 古いCLIは送らない。
		cache_read_tokens: Type.Optional(Count),
		cache_write_tokens: Type.Optional(Count),
		// 古いCLIと、modelごとに分けられないsessionでは省略する。
		models: Type.Optional(
			Type.Array(ModelTokensSchema, {
				minItems: 1,
				maxItems: MAX_IMPORT_MODELS,
				uniqueItems: true,
			}),
		),
		tool_calls: Type.Array(ToolCallSummary),
		parser_version: SemVer,
	},
	{ $id: schemaId("session-import"), ...closed },
);
export type SessionImport = Static<typeof SessionImportSchema>;
