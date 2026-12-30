import type { Detector } from "@harnessforce/agent-core/repository-rules/store";
import {
	isToken,
	REPOSITORY_RULES_MAX_BYTES,
	type RepositoryRules,
	RepositoryRulesSchema,
} from "@harnessforce/semconv";
import {
	FormatRegistry,
	type Static,
	type TSchema,
	Type,
} from "@sinclair/typebox";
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

type Answer = Static<typeof ANSWER_SCHEMA>;

/** `ANSWER_SCHEMA`から、strictな形式が持たない文字列と個数の制約を除いた形。 */
function withoutLimits<T extends TSchema>(schema: T): T {
	const { pattern: _p, minLength: _l, minItems: _i, ...rest } = schema;
	return {
		...rest,
		...(schema.items ? { items: withoutLimits(schema.items) } : {}),
		...(schema.properties
			? {
					properties: Object.fromEntries(
						Object.entries(schema.properties as Record<string, TSchema>).map(
							([key, property]) => [key, withoutLimits(property)],
						),
					),
				}
			: {}),
	} as unknown as T;
}
const ANSWER_SHAPE = withoutLimits(ANSWER_SCHEMA);

/**
 * OpenAIのstrictな形式。全項目をrequiredにして省略はnullで表し、長さや個数の制約は持たせない。
 * ここで省いた制約に合わない値は、`fitted`が除く。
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

const isRegex = (pattern: string) => {
	if (pattern === "") return false;
	try {
		new RegExp(pattern);
		return true;
	} catch {
		return false;
	}
};
const isFilled = (text: string) => text !== "";

/**
 * 規則のschemaが持てない値だけを除く。modelは形を守っても、種類の無いCIのjob、空白を含む名前、正規表現の欄のglobを
 * 返すことがあり、1つの値のために規則の全体を捨てると、そのrepositoryの規則がいつまでも作れない。
 */
function fitted({ verification_context, ...answer }: Answer): Answer {
	const scope = ({ include, exclude }: Answer["lint_scope"]) => ({
		include: include.filter(isFilled),
		exclude: exclude.filter(isFilled),
	});
	return {
		...answer,
		tools: answer.tools
			.map((tool) => ({
				// 道具の名前はrepositoryの値と突き合わせないため、空白を置き換えて残す。
				tool: tool.tool.trim().replace(/\s+/g, "-"),
				suppressions: tool.suppressions.filter(isRegex),
				gate_loosenings: tool.gate_loosenings.filter(isRegex),
				commands: tool.commands.filter(({ pattern }) => isRegex(pattern)),
				test_skips: tool.test_skips.filter(isRegex),
			}))
			.filter(({ tool }) => isToken(tool)),
		test_files: answer.test_files.filter(isFilled),
		code_files: answer.code_files.filter(isFilled),
		lint_scope: scope(answer.lint_scope),
		type_scope: scope(answer.type_scope),
		ci_jobs: answer.ci_jobs.filter(
			({ job, kinds }) => isToken(job) && kinds.length > 0,
		),
		coverage_reports: answer.coverage_reports.filter(({ path }) =>
			isFilled(path),
		),
		...(verification_context !== undefined && isToken(verification_context)
			? { verification_context }
			: {}),
		change_classes: answer.change_classes.filter(({ path }) => isFilled(path)),
		detectors: answer.detectors.flatMap(({ rule, patterns, files }) => {
			const valid = patterns.filter(isRegex);
			const globs = files?.filter(isFilled) ?? [];
			return valid.length === 0
				? []
				: [
						{
							rule,
							patterns: valid,
							...(globs.length > 0 ? { files: globs } : {}),
						},
					];
		}),
	};
}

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

/** agentの応答から規則と検出器を作る。応答の形、schema、大きさのどれかを満たさなければundefined。 */
export function rulesFrom(
	text: string,
	stamp: Stamp,
	ruleIds: ReadonlySet<string>,
): { rules: RepositoryRules; detectors: Detector[] } | undefined {
	const value = jsonIn(text);
	if (!Value.Check(ANSWER_SHAPE, value)) return undefined;
	const { detectors: found, ...answer } = fitted(value);
	// 端末に無いruleの検出器は、数えても結び付く先が無い。
	const detectors = found.filter((detector) => ruleIds.has(detector.rule));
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
