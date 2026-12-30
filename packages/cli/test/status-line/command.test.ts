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

	const write = async (content: string) => {
		await mkdir(join(home, ".harnessforce"), { recursive: true });
		await writeFile(join(home, ".harnessforce", "status-line.json"), content);
	};
	const record = (wrapped: object) =>
		write(JSON.stringify({ [join(home, ".claude/settings.json")]: wrapped }));
	const run = async (exitCode = 0, env: Record<string, string> = {}) => {
		const calls: { command: string; input: string }[] = [];
		const result = await runCli(["status-line"], {
			homeDir: home,
			env,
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
		await record({ original: { type: "command", command: "my-line" } });
		const r = await run(3);
		expect(r.calls).toEqual([{ command: "my-line", input: INPUT }]);
		expect(r.code).toBe(3);
		expect(r.out).toBe("");
		expect(await readClaudeRateLimits(home, "s-1", NOW)).toHaveLength(1);
	});

	it.each([
		["no record", async () => {}],
		["a broken record", () => write("{")],
		["a record without a command", () => record({ original: {} })],
		[
			"a record that names itself",
			() => record({ original: { command: "harnessforce status-line" } }),
		],
		[
			"a record of another config directory",
			() =>
				write(
					JSON.stringify({
						"/elsewhere/settings.json": { original: { command: "x" } },
					}),
				),
		],
	])("shows nothing with %s", async (_name, arrange) => {
		await arrange();
		const r = await run();
		expect(r.calls).toEqual([]);
		expect(r.code).toBe(0);
		expect(r.out + r.err).toBe("");
	});

	it("still runs the user's status line when the rate limits cannot be saved", async () => {
		await record({ original: { command: "my-line" } });
		await writeFile(join(home, ".harnessforce", "claude-rate-limits"), "");
		expect((await run()).calls).toHaveLength(1);
	});

	// 利用者の元のstatusLineを置き換えた道具が`status-line`を呼び直すと、包み直した後は入れ子になる。
	it("runs the earlier status line when its own command calls it again, and stops after that", async () => {
		await record({
			original: { command: "hud" },
			inner: { command: "my-line" },
		});
		const commandAt = async (depth?: string) =>
			(
				await run(
					0,
					depth === undefined ? {} : { HARNESSFORCE_STATUS_LINE_DEPTH: depth },
				)
			).calls.map((call) => call.command);
		expect(await commandAt()).toEqual(["hud"]);
		expect(await commandAt("1")).toEqual(["my-line"]);
		expect(await commandAt("2")).toEqual([]);
	});

	it("refuses arguments", async () => {
		const r = await runCli(["status-line", "x"]);
		expect(r.code).toBe(2);
		expect(r.err).toContain('unexpected argument "x"');
	});
});
