import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readClaudeRateLimits } from "@harnessforce/agent-core/claude-rate-limits";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../support/cli.js";

const NOW = new Date("2026-12-22T00:00:00Z");
const INPUT = JSON.stringify({
	session_id: "s-1",
	rate_limits: {
		five_hour: {
			used_percentage: 12,
			resets_at: Date.parse("2026-12-22T03:00:00Z") / 1000,
		},
	},
});

describe("harnessforce status-line", () => {
	let home: string;
	beforeEach(async () => {
		home = await mkdtemp(join(tmpdir(), "hf-status-line-"));
	});
	afterEach(async () => {
		await rm(home, { recursive: true, force: true });
	});

	const record = async (content: string) => {
		await mkdir(join(home, ".harnessforce"), { recursive: true });
		await writeFile(join(home, ".harnessforce", "status-line.json"), content);
	};
	const run = async (exitCode = 0) => {
		const calls: { command: string; input: string }[] = [];
		const result = await runCli(["status-line"], {
			homeDir: home,
			now: () => NOW,
			readStdin: async () => Buffer.from(INPUT),
			runStatusLine: async (command, input) => {
				calls.push({ command, input: input.toString() });
				return exitCode;
			},
		});
		return { ...result, calls };
	};

	it("keeps the rate limits and runs the user's status line with the same input", async () => {
		await record(
			JSON.stringify({ original: { type: "command", command: "my-line" } }),
		);
		const r = await run(3);
		expect(r.calls).toEqual([{ command: "my-line", input: INPUT }]);
		expect(r.code).toBe(3);
		expect(r.out).toBe("");
		expect(await readClaudeRateLimits(home, "s-1", NOW)).toHaveLength(1);
	});

	it.each([
		["no record", undefined],
		["a broken record", "{"],
		["a record without a command", JSON.stringify({ original: {} })],
		[
			"a record that names itself",
			JSON.stringify({ original: { command: "harnessforce status-line" } }),
		],
	])("shows nothing with %s", async (_name, content) => {
		if (content !== undefined) await record(content);
		const r = await run();
		expect(r.calls).toEqual([]);
		expect(r.code).toBe(0);
		expect(r.out + r.err).toBe("");
	});

	it("still runs the user's status line when the rate limits cannot be saved", async () => {
		await record(JSON.stringify({ original: { command: "my-line" } }));
		await writeFile(join(home, ".harnessforce", "claude-rate-limits"), "");
		expect((await run()).calls).toHaveLength(1);
	});

	it("refuses arguments", async () => {
		const r = await runCli(["status-line", "x"]);
		expect(r.code).toBe(2);
		expect(r.err).toContain('unexpected argument "x"');
	});
});
