import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	readClaudeRateLimits,
	saveClaudeRateLimits,
} from "../src/claude-rate-limits.js";

const NOW = new Date("2026-12-22T00:00:00Z");
const later = Date.parse("2026-12-22T03:00:00Z") / 1000;
const nextWeek = Date.parse("2026-12-28T00:00:00Z") / 1000;
const earlier = Date.parse("2026-12-21T23:00:00Z") / 1000;

const input = (rateLimits: unknown, sessionId = "s-1") =>
	JSON.stringify({ session_id: sessionId, rate_limits: rateLimits });

describe("Claude Code rate limits of the status line input", () => {
	let home: string;
	beforeEach(async () => {
		home = await mkdtemp(join(tmpdir(), "hf-rate-"));
	});
	afterEach(async () => {
		await rm(home, { recursive: true, force: true });
	});

	it("keeps the percentage and the reset time of each window", async () => {
		await saveClaudeRateLimits(
			home,
			input({
				five_hour: { used_percentage: 23.5, resets_at: later },
				seven_day: { used_percentage: 41, resets_at: nextWeek },
				spend_limit: { used_percentage: 9, resets_at: nextWeek },
			}),
			NOW,
		);
		expect(await readClaudeRateLimits(home, "s-1", NOW)).toEqual([
			{
				window_minutes: 300,
				used_percent: 23.5,
				resets_at: "2026-12-22T03:00:00.000Z",
			},
			{
				window_minutes: 10080,
				used_percent: 41,
				resets_at: "2026-12-28T00:00:00.000Z",
			},
		]);
	});

	it("keeps sessions apart", async () => {
		await saveClaudeRateLimits(
			home,
			input({ five_hour: { used_percentage: 1, resets_at: later } }),
			NOW,
		);
		expect(await readClaudeRateLimits(home, "s-2", NOW)).toEqual([]);
	});

	it("drops a window that has reset since it was saved", async () => {
		await saveClaudeRateLimits(
			home,
			input({
				five_hour: { used_percentage: 90, resets_at: later },
				seven_day: { used_percentage: 41, resets_at: nextWeek },
			}),
			NOW,
		);
		const afterReset = new Date(later * 1000);
		expect(
			(await readClaudeRateLimits(home, "s-1", afterReset)).map(
				(w) => w.window_minutes,
			),
		).toEqual([10080]);
	});

	it.each([
		["over 100", { used_percentage: 101, resets_at: later }],
		["negative", { used_percentage: -1, resets_at: later }],
		["not a number", { used_percentage: "5", resets_at: later }],
		["without a reset time", { used_percentage: 5 }],
		["already reset", { used_percentage: 5, resets_at: earlier }],
		["reset time out of range", { used_percentage: 5, resets_at: 1e20 }],
	])("skips a window that is %s", async (_name, window) => {
		await saveClaudeRateLimits(home, input({ five_hour: window }), NOW);
		expect(await readClaudeRateLimits(home, "s-1", NOW)).toEqual([]);
	});

	it.each([
		["not JSON", "{"],
		["without rate_limits", JSON.stringify({ session_id: "s-1" })],
		[
			"with a session ID that is not a file name",
			input({ five_hour: { used_percentage: 5, resets_at: later } }, "../x"),
		],
		[
			"whose windows have all reset",
			input({ five_hour: { used_percentage: 5, resets_at: earlier } }),
		],
	])("writes nothing for input %s", async (_name, text) => {
		await saveClaudeRateLimits(home, text, NOW);
		await expect(readdir(join(home, ".harnessforce"))).rejects.toThrow();
	});

	it("removes the files of sessions older than the longest window", async () => {
		const limits = { five_hour: { used_percentage: 5, resets_at: later } };
		await saveClaudeRateLimits(home, input(limits, "old"), NOW);
		const dir = join(home, ".harnessforce", "claude-rate-limits");
		const old = new Date("2026-12-13T00:00:00Z");
		await utimes(join(dir, "old.json"), old, old);
		await saveClaudeRateLimits(home, input(limits, "new"), NOW);
		expect(await readdir(dir)).toEqual(["new.json"]);
	});
});
