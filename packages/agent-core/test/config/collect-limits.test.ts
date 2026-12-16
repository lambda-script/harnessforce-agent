import { describe, expect, it } from "vitest";
import { COLLECT_BUDGET_MS, collectConfig } from "../../src/config/collect.js";
import { fixture } from "./support.js";

describe("collection limits", () => {
	it("skips the snapshot when the deadline has passed", async () => {
		const f = fixture();
		f.project({ "CLAUDE.md": "a", ".claude/rules/b.md": "b" });
		// 実際の時計を読まず、収集の開始からの経過をtestが決める。
		const collectAfter = (elapsedMs: number) =>
			collectConfig({
				...f.options,
				isExpired: () => elapsedMs > COLLECT_BUDGET_MS,
			});
		expect(await collectAfter(COLLECT_BUDGET_MS)).toMatchObject({
			kind: "collected",
		});
		expect(await collectAfter(COLLECT_BUDGET_MS + 1)).toEqual({
			kind: "skipped",
			reason: "timeout",
		});
	});

	it("collects exactly 1,000 components but skips 1,001", async () => {
		const f = fixture();
		// 上限は種類をまたいだ合計で数える。大半を1つのfileに並ぶMCP serverにし、Windowsで遅いfileの作成を増やさない。
		const servers = Object.fromEntries(
			Array.from({ length: 990 }, (_, i) => [`s${i}`, { command: `${i}` }]),
		);
		f.project({
			".mcp.json": JSON.stringify({ mcpServers: servers }),
			...Object.fromEntries(
				Array.from({ length: 10 }, (_, i) => [
					`.claude/rules/r${i}.md`,
					`${i}`,
				]),
			),
		});
		const collected = await collectConfig(f.options);
		expect(collected.kind === "collected" && collected.components).toHaveLength(
			1000,
		);

		f.project({ ".claude/rules/r10.md": "10" });
		expect(await collectConfig(f.options)).toEqual({
			kind: "skipped",
			reason: "too many components",
		});
	});
});
