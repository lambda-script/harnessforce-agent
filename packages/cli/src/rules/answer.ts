import type { Detector } from "@harnessforce/agent-core/repository-rules/store";
import {
	REPOSITORY_RULES_MAX_BYTES,
	type RepositoryRules,
	RepositoryRulesSchema,
} from "@harnessforce/semconv";
import { FormatRegistry, type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

// Instantは形をpatternで確かめる。typeboxは登録の無いformatを持つ値をすべて拒否するため、登録する。
if (!FormatRegistry.Has("date-time"))
	FormatRegistry.Set("date-time", () => true);

const {
	built_at: _builtAt,
	input_hash: _inputHash,
	built_by: _builtBy,
	detector_rules: _detectorRules,
	...answered
} = RepositoryRulesSchema.properties;

/** agentに返させる形。CLIが決める項目を除き、端末に残す検出器の正規表現を加える。 */
export const ANSWER_SCHEMA = Type.Object(
	{
		...answered,
		detectors: Type.Array(
			Type.Object(
				{
					rule: Type.String({ minLength: 1 }),
					patterns: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
					files: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
				},
				{ additionalProperties: false },
			),
		),
	},
	{ additionalProperties: false },
);

/**
 * OpenAIのstrictな形式。全項目をrequiredにして省略はnullで表し、長さや個数の制約は持たせない。
 * ここで省いた制約は`rulesFrom`が確かめる。
 */
export function strictSchema(schema: TSchema): Record<string, unknown> {
	// このschemaのunionは、文字列のliteralの並びだけである。
	if (schema.anyOf)
		return {
			type: "string",
			enum: (schema.anyOf as TSchema[]).map((literal) => literal.const),
		};
	if (schema.type === "array")
		return { type: "array", items: strictSchema(schema.items as TSchema) };
	if (schema.type !== "object") return { type: schema.type };
	const properties = Object.entries(
		schema.properties as Record<string, TSchema>,
	).map(([key, property]) => {
		const strict = strictSchema(property);
		return [
			key,
			schema.required?.includes(key)
				? strict
				: { anyOf: [strict, { type: "null" }] },
		];
	});
	return {
		type: "object",
		properties: Object.fromEntries(properties),
		required: properties.map(([key]) => key),
		additionalProperties: false,
	};
}

const compiles = (pattern: string) => {
	try {
		new RegExp(pattern);
		return true;
	} catch {
		return false;
	}
};

// 応答の文のうち、最初の`{`から最後の`}`まで。前後の説明やcode fenceは読まない。
function jsonIn(text: string): unknown {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start === -1 || end < start) return undefined;
	try {
		// strictな形式の応答は、省略する項目をnullで返す。
		return JSON.parse(text.slice(start, end + 1), (_key, value) =>
			value === null ? undefined : value,
		);
	} catch {
		return undefined;
	}
}

type Stamp = Pick<RepositoryRules, "built_at" | "input_hash" | "built_by">;

/** agentの応答から規則と検出器を作る。schema、正規表現、大きさのどれかを満たさなければundefined。 */
export function rulesFrom(
	text: string,
	stamp: Stamp,
	ruleIds: ReadonlySet<string>,
): { rules: RepositoryRules; detectors: Detector[] } | undefined {
	const value = jsonIn(text);
	if (!Value.Check(ANSWER_SCHEMA, value)) return undefined;
	const { detectors: found, ...answer } = value;
	// 端末に無いruleの検出器は、数えても結び付く先が無い。
	const detectors = found.filter((detector) => ruleIds.has(detector.rule));
	const patterns = [
		...detectors.flatMap((detector) => detector.patterns),
		...answer.tools.flatMap((tool) => [
			...tool.suppressions,
			...tool.gate_loosenings,
			...tool.test_skips,
			...tool.commands.map((command) => command.pattern),
		]),
	];
	if (!patterns.every(compiles)) return undefined;
	const rules = {
		...stamp,
		...answer,
		detector_rules: [...new Set(detectors.map((detector) => detector.rule))],
	};
	if (
		!Value.Check(RepositoryRulesSchema, rules) ||
		Buffer.byteLength(JSON.stringify(rules)) > REPOSITORY_RULES_MAX_BYTES
	)
		return undefined;
	return { rules, detectors };
}
