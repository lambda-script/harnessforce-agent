import type { TranscriptEvent } from "@harnessforce/agent-core/transcript";
import { describe, expect, it } from "vitest";
import {
	analyzeSession,
	classifyPrompt,
	emptyProposalCounts,
} from "../../src/insights/analyze.js";
import { mcpConfigOf } from "../../src/insights/mcp-config.js";

type Kind = "continue" | "ci_relay" | "review_relay" | "other";
type Language = "en" | "ja" | "zh";

// 言語と種類の組ごとに、その種類に当たる例と、当たらない例を持つ。
const CASES: Record<
	Language,
	Record<Kind, { hits: string[]; misses: string[] }>
> = {
	en: {
		continue: {
			hits: ["continue", "Continue.", "go ahead", "LGTM"],
			misses: ["continue with the refactor", "what should I continue with?"],
		},
		ci_relay: {
			hits: [
				"GitHub Actions is failing",
				"the CI is failing on main",
				"CI failed: Error: Process completed with exit code 1.",
				"tests are broken in CI",
			],
			misses: [
				"What is GitHub Actions?",
				"Set up GitHub Actions for releases",
				"CI should run the redesign checks",
			],
		},
		review_relay: {
			hits: [
				"The reviewer left comments on the PR: please rename x",
				"reviewer requested changes",
			],
			misses: ["Please review this function", "what does a reviewer do?"],
		},
		other: {
			hits: ["also rename the button", "What is GitHub Actions?"],
			misses: ["continue", "CI failed on main"],
		},
	},
	ja: {
		continue: {
			hits: ["続けて", "続行して", "進めてください", "はい"],
			misses: ["続けてテストも書いて", "続行の仕組みを説明して"],
		},
		ci_relay: {
			hits: [
				"CIが落ちています",
				"CIが失敗した",
				"GitHub Actionsがエラーになる",
			],
			misses: ["GitHub Actions の設定を見直して", "CIとは何ですか"],
		},
		review_relay: {
			hits: ["レビューの指摘を直して", "レビューコメントが来ました"],
			misses: ["レビューしてください", "コメントを足して"],
		},
		other: {
			hits: ["ボタンの名前も変えて", "GitHub Actions の設定を見直して"],
			misses: ["続けて", "CIが落ちています"],
		},
	},
	zh: {
		continue: {
			hits: ["继续", "繼續", "好的", "可以", "继续。"],
			misses: ["继续写测试", "可以解释一下吗"],
		},
		ci_relay: {
			hits: ["CI 失败了", "CI 失敗了", "GitHub Actions 报错了", "CI失败"],
			misses: [
				"什么是 GitHub Actions？",
				"CI 的配置在哪里",
				"请配置 GitHub Actions",
			],
		},
		review_relay: {
			hits: [
				"代码审查的意见请处理",
				"代碼審查的意見請處理",
				"reviewer 的评论你看一下",
			],
			misses: ["请审查这段代码", "请评审方案"],
		},
		other: {
			hits: ["把按钮改名", "什么是 GitHub Actions？"],
			misses: ["继续", "CI 失败了"],
		},
	},
};

describe("classifyPrompt", () => {
	for (const [language, kinds] of Object.entries(CASES))
		for (const [kind, { hits, misses }] of Object.entries(kinds)) {
			it(`${language}: ${kind} matches its examples`, () => {
				for (const text of hits) expect(classifyPrompt(text), text).toBe(kind);
			});
			it(`${language}: ${kind} does not match its counterexamples`, () => {
				for (const text of misses)
					expect(classifyPrompt(text), text).not.toBe(kind);
			});
		}

	it("counts a prompt that only names CI when the last tool output was a CI failure", () => {
		expect(classifyPrompt("GitHub Actions の設定を見直して")).toBe("other");
		expect(classifyPrompt("GitHub Actions の設定を見直して", true)).toBe(
			"ci_relay",
		);
		expect(classifyPrompt("あとはお願い", true)).toBe("other");
	});
});

const T0 = Date.parse("2026-09-20T01:00:00Z");
const at = (seconds: number) => T0 + seconds * 1000;
const run = (
	command: string,
	output: string,
	isError: boolean,
): TranscriptEvent[] => [
	{ type: "tool_use", ms: at(2), id: "t1", name: "Bash", command },
	{
		type: "tool_result",
		ms: at(3),
		toolUseId: "t1",
		isError,
		isDenied: false,
		output,
	},
];
const countsOf = (events: TranscriptEvent[]) =>
	analyzeSession({
		agent: "claude_code",
		session: { sessionId: "s1", startedAt: "2026-09-20T01:00:00.000Z" },
		parserVersion: "1.1.0",
		events,
		skippedLines: 0,
		mcp: mcpConfigOf([]),
		proposals: emptyProposalCounts(),
	}).interventions as unknown as Record<string, { count: number }>;
const ciRelays = (events: TranscriptEvent[]) =>
	countsOf(events).ci_relay?.count;

describe("ci_relay from the previous tool output", () => {
	const prompt = (s: number, text: string): TranscriptEvent => ({
		type: "prompt",
		ms: at(s),
		text,
	});
	const response = (s: number): TranscriptEvent => ({
		type: "response",
		ms: at(s),
	});

	it("counts a CI-naming prompt after a failed CI check", () => {
		expect(
			ciRelays([
				prompt(0, "start"),
				response(1),
				...run("gh run view 1", "X build failed", false),
				response(4),
				prompt(5, "GitHub Actions の設定を見直して"),
			]),
		).toBe(1);
	});

	it("does not count it after a CI check that passed or a failure of another command", () => {
		const passed = [
			prompt(0, "start"),
			response(1),
			...run("gh run view 1", "all checks passed", false),
			response(4),
			prompt(5, "GitHub Actions の設定を見直して"),
		];
		const otherCommand = [
			prompt(0, "start"),
			response(1),
			...run("pnpm test", "1 failed", true),
			response(4),
			prompt(5, "GitHub Actions の設定を見直して"),
		];
		expect(ciRelays(passed)).toBe(0);
		expect(ciRelays(otherCommand)).toBe(0);
	});
});
