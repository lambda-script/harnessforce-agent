import type {
	ResponseUsage,
	TranscriptUsage,
} from "@harnessforce/agent-core/transcript";
import type { RolloutResponse, RolloutUsage } from "./codex-rollout.js";
import type { ToolFailure, ToolStops } from "./tool-stops.js";

// improvement-loop.md「端末だけの値」: 端末で数えて表示し、提案の根拠にするが、送らない値。
export const USAGE_KINDS = [
	"frequent_compaction",
	"low_cache_reuse",
	"model_choice",
] as const;
type UsageKind = (typeof USAGE_KINDS)[number];

// 規則と閾値はanalyzer_versionに含める。効果を測った根拠ではなく、使い方を見直す目安として決めた値である。
// Claude Codeは自動の圧縮、Codexは自動と手動を区別できないため圧縮の回数で数える。
const FREQUENT_COMPACTION_MIN = 2;
export const LOW_CACHE_REUSE_MIN_RESPONSES = 20;
const LOW_CACHE_REUSE_MAX_RATIO = 0.5;

type ModelUsage = {
	model: string;
	responses: number;
	output_tokens: number;
};

export type SessionUsage = ToolStops & {
	// Codexの`compacted`の行は自動か手動かを示さないため、Codexではnull。
	compactions_auto: number | null;
	compactions_manual: number | null;
	compactions: number;
	responses: number;
	cache_reuse_ratio: number | null;
	models: ModelUsage[] | null;
	subagent_models: ModelUsage[] | null;
	// 当たるusage.kind。model_choiceはsessionごとには判定しない。
	kinds: UsageKind[];
};

const sum = (values: readonly (number | undefined)[]): number | null =>
	values.every((v) => v !== undefined)
		? values.reduce<number>((total, v) => total + (v as number), 0)
		: null;

function cacheReuseRatio(responses: readonly ResponseUsage[]): number | null {
	const read = sum(responses.map((r) => r.cacheReadTokens));
	const input = sum(responses.map((r) => r.inputTokens));
	const creation = sum(responses.map((r) => r.cacheCreationTokens));
	if (read === null || input === null || creation === null) return null;
	const total = input + read + creation;
	return total === 0 ? null : read / total;
}

// Claude Codeの記録は圧縮の契機を持つため、自動と手動の回数を必ず数えられる。
export type ClaudeSessionUsage = SessionUsage & {
	compactions_auto: number;
	compactions_manual: number;
};

type ModelOutput = {
	model: string | undefined;
	outputTokens: number | undefined;
};

// modelかoutput_tokensを読めない応答が1つでもあればnull。
function modelsOf(responses: readonly ModelOutput[]): ModelUsage[] | null {
	const byModel = new Map<string, ModelUsage>();
	for (const response of responses) {
		if (response.model === undefined || response.outputTokens === undefined)
			return null;
		const current = byModel.get(response.model) ?? {
			model: response.model,
			responses: 0,
			output_tokens: 0,
		};
		byModel.set(response.model, {
			model: response.model,
			responses: current.responses + 1,
			output_tokens: current.output_tokens + response.outputTokens,
		});
	}
	return [...byModel.values()].sort((a, b) =>
		a.model < b.model ? -1 : a.model > b.model ? 1 : 0,
	);
}

function kindsOf(
	compactions: number,
	responses: number,
	ratio: number | null,
): UsageKind[] {
	const kinds: UsageKind[] = [];
	if (compactions >= FREQUENT_COMPACTION_MIN) kinds.push("frequent_compaction");
	if (
		responses >= LOW_CACHE_REUSE_MIN_RESPONSES &&
		ratio !== null &&
		ratio < LOW_CACHE_REUSE_MAX_RATIO
	)
		kinds.push("low_cache_reuse");
	return kinds;
}

// `subagents`は`<session>/subagents/*.jsonl`ごとのusage。1つでも読めなければnull。
export function summarizeUsage(
	main: TranscriptUsage,
	subagents: readonly TranscriptUsage[] | null,
	toolStops: ToolStops,
): ClaudeSessionUsage {
	const responses = main.responses.length;
	const ratio = cacheReuseRatio(main.responses);
	return {
		compactions_auto: main.compactionsAuto,
		compactions_manual: main.compactionsManual,
		compactions: main.compactionsAuto + main.compactionsManual,
		responses,
		cache_reuse_ratio: ratio,
		models: modelsOf(main.responses),
		subagent_models:
			subagents === null
				? null
				: modelsOf(subagents.flatMap((s) => s.responses)),
		kinds: kindsOf(main.compactionsAuto, responses, ratio),
		...toolStops,
	};
}

// improvement-loop.md「端末だけの値」のCodexでの定義。圧縮の要求の応答は作業の応答ではないため数えない。
const codexResponses = (usage: RolloutUsage) =>
	usage.responses.filter(
		(r) =>
			r.responseId === undefined ||
			!usage.compactionResponseIds.has(r.responseId),
	);

// Codexの`input_tokens`はcacheから読んだ入力を含み、cache writeは含まないものとして足す。
function codexCacheReuseRatio(
	responses: readonly RolloutResponse[],
): number | null {
	const cached = sum(responses.map((r) => r.cachedInputTokens));
	const input = sum(responses.map((r) => r.inputTokens));
	const written = sum(responses.map((r) => r.cacheWriteInputTokens));
	if (cached === null || input === null || written === null) return null;
	const total = input + written;
	return total === 0 ? null : cached / total;
}

const codexModelsOf = (usage: RolloutUsage) =>
	codexResponses(usage).map((r) => ({
		model: r.turnId === undefined ? undefined : usage.turnModels.get(r.turnId),
		outputTokens: r.outputTokens,
	}));

// `subagents`は、そのsessionを親とするsubagentのthreadのrolloutごとのusage。
export function summarizeCodexUsage(
	main: RolloutUsage,
	subagents: readonly RolloutUsage[],
	toolFailures: ToolFailure[] | null,
): SessionUsage {
	const responses = codexResponses(main);
	const ratio = codexCacheReuseRatio(responses);
	return {
		compactions_auto: null,
		compactions_manual: null,
		compactions: main.compactions,
		responses: responses.length,
		cache_reuse_ratio: ratio,
		models: modelsOf(codexModelsOf(main)),
		subagent_models: modelsOf(subagents.flatMap(codexModelsOf)),
		kinds: kindsOf(main.compactions, responses.length, ratio),
		// `declined`は、hook、利用者、policy、timeoutのどれが止めたかを区別できない。
		hook_blocks: null,
		tool_failures: toolFailures,
	};
}

type ModelShare = { model: string; share: number };
export type ModelShares = { main: ModelShare[]; subagent: ModelShare[] };

// modelの使い分けを数えられるsession。modelsかsubagent_modelsがnullのsessionは除く。
export const countsModels = (usage: SessionUsage) =>
	usage.models !== null && usage.subagent_models !== null;

// improvement-loop.md「前回の提案の前後」の`model_choice`の値: modelsとsubagent_modelsのoutput_tokensの合計を分母とした、
// 本体とsubagentそれぞれのmodelごとの割合。分母が0ならnull。
export function modelShares(
	usages: readonly SessionUsage[],
): ModelShares | null {
	const counted = usages.filter(countsModels);
	const totals = (pick: (u: SessionUsage) => ModelUsage[] | null) => {
		const byModel = new Map<string, number>();
		for (const usage of counted)
			for (const m of pick(usage) ?? [])
				byModel.set(m.model, (byModel.get(m.model) ?? 0) + m.output_tokens);
		return byModel;
	};
	const main = totals((u) => u.models);
	const subagent = totals((u) => u.subagent_models);
	const denominator = [...main.values(), ...subagent.values()].reduce(
		(total, v) => total + v,
		0,
	);
	if (denominator === 0) return null;
	const shares = (byModel: Map<string, number>) =>
		[...byModel]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([model, tokens]) => ({ model, share: tokens / denominator }));
	return { main: shares(main), subagent: shares(subagent) };
}
