import type { Detector } from "@harnessforce/agent-core/repository-rules/store";
import {
	REPOSITORY_RULES_MAX_BYTES,
	type RepositoryRules,
	RepositoryRulesSchema,
} from "@harnessforce/semconv";
import { FormatRegistry, Type } from "@sinclair/typebox";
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
		return JSON.parse(text.slice(start, end + 1));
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
