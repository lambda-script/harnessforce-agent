import { type Static, Type } from "@sinclair/typebox";
import { Agent, Count, closed, Instant, Sha256Hex, Token } from "./common.js";

// catch-layers.md「L1/L2」: pushの前のcommandを分ける種類。
export const CHECK_KINDS = [
	"typecheck",
	"build",
	"lint",
	"test",
	"other",
] as const;
// catch-layers.md「変更の区分」。境界を緩める変更はゲートを緩める形として数え、区分に重ねない。
export const CHANGE_CLASSES = ["irreversible", "external"] as const;
// catch-layers.md「網羅率」の報告の形。順にcoverage-summary.json、lcov.info、Coberturaのcoverage.xml。
export const COVERAGE_REPORT_FORMATS = [
	"istanbul_summary",
	"lcov",
	"cobertura",
] as const;
// semantic-conventions.md「Config snapshot」: repository_rulesを直列化したUTF-8の上限。JSON Schemaでは
// byte数を表せないため、受け取る側が別に確かめ、超えた要素をinvalid_elementで拒否する。
export const REPOSITORY_RULES_MAX_BYTES = 64 * 1024;

const literals = <T extends readonly string[]>(values: T) =>
	Type.Union(values.map((v) => Type.Literal(v)));

// globと正規表現はpathの空白や\sを含みうるため、tokenにしない。長さは全体の上限で抑える。
const Glob = Type.String({ minLength: 1 });
const Regex = Type.String({ minLength: 1 });
const Scope = Type.Object(
	{ include: Type.Array(Glob), exclude: Type.Array(Glob) },
	closed,
);

// 道具ごとの規則（catch-layers.md「静的解析ツールの規則」）。
const ToolRules = Type.Object(
	{
		tool: Token(),
		suppressions: Type.Array(Regex),
		gate_loosenings: Type.Array(Regex),
		commands: Type.Array(
			Type.Object({ pattern: Regex, kind: literals(CHECK_KINDS) }, closed),
		),
		test_skips: Type.Array(Regex),
	},
	closed,
);

// harnessforce rules buildが作る、repositoryの規則（catch-layers.md「規則を作る処理」）。
// pathの形、正規表現、数、識別子だけを持ち、fileの名前、ruleの本文、codeを持たない。
export const RepositoryRulesSchema = Type.Object(
	{
		built_at: Instant,
		// 規則を作った入力のhash。同じ入力からは作り直さない。
		input_hash: Sha256Hex,
		// 規則を作ったagentのsession。serverはこのsessionのtelemetryを利用者のSessionとして数えない。
		built_by: Type.Object({ agent: Agent, agent_session_id: Token() }, closed),
		tools: Type.Array(ToolRules),
		test_files: Type.Array(Glob),
		code_files: Type.Array(Glob),
		lint_scope: Scope,
		type_scope: Scope,
		strength: Type.Object(
			{ lint_errors: Count, lint_warnings: Count, type_strict: Type.Boolean() },
			closed,
		),
		// 他のjobの結果をまとめるjobは、まとめるjobの種類を持つ。CIのjobはotherを走らせない。
		ci_jobs: Type.Array(
			Type.Object(
				{
					job: Token(),
					kinds: Type.Array(literals(CHECK_KINDS.slice(0, 4)), {
						minItems: 1,
					}),
				},
				closed,
			),
		),
		coverage_reports: Type.Array(
			Type.Object(
				{ path: Glob, format: literals(COVERAGE_REPORT_FORMATS) },
				closed,
			),
		),
		// 検証の判定のcommit statusのcontext。判定を残さないrepositoryでは省略。
		verification_context: Type.Optional(Token()),
		change_classes: Type.Array(
			Type.Object({ path: Glob, class: literals(CHANGE_CLASSES) }, closed),
		),
		// 検出器を持つruleの、config snapshotのruleの識別子。検出器の正規表現は端末に残す。
		detector_rules: Type.Array(Token()),
	},
	closed,
);
export type RepositoryRules = Static<typeof RepositoryRulesSchema>;
