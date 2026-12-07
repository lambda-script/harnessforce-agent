import { describe, expect, it } from "vitest";
import {
	createProcessReader,
	findAgentProcess,
	parseProcStat,
	parsePsLine,
	parseWindowsLine,
	type ReadProcess,
} from "../../src/allow/agent-process.js";

// client-collection-control.md「Claude Code」: helperの祖先のagentのprocessを、識別子と開始の時刻の組で求める。

type Info = NonNullable<Awaited<ReturnType<ReadProcess>>>;
const SELF = "/usr/lib/node_modules/@harnessforce/cli/dist/bin.js";

const tree =
	(processes: Record<number, Partial<Info> & { parentPid: number }>) =>
	async (pid: number) => {
		const info = processes[pid];
		return info
			? { name: "node", startedAt: String(pid * 10), commandLine: "", ...info }
			: undefined;
	};

describe("findAgentProcess", () => {
	it("takes the parent when the agent started the helper directly", async () =>
		expect(
			await findAgentProcess(
				200,
				tree({ 200: { parentPid: 1, name: "claude" } }),
				SELF,
			),
		).toEqual({ pid: 200, startedAt: "2000" }));

	it("skips the shells between the agent and the helper", async () =>
		expect(
			await findAgentProcess(
				300,
				tree({
					300: { parentPid: 250, name: "sh" },
					250: { parentPid: 200, name: "Bash" },
					200: { parentPid: 1, name: "claude" },
				}),
				SELF,
			),
		).toEqual({ pid: 200, startedAt: "2000" }));

	// 実行時の変数を除いて起動し直した場合、親は同じscriptを実行するharnessforceである。
	it("skips its own relaunch, which runs the same script", async () =>
		expect(
			await findAgentProcess(
				300,
				tree({
					300: {
						parentPid: 200,
						name: "node",
						commandLine: `node ${SELF} otel-headers`,
					},
					200: {
						parentPid: 1,
						name: "node",
						commandLine: "node /opt/claude/cli.js",
					},
				}),
				SELF,
			),
		).toEqual({ pid: 200, startedAt: "2000" }));

	it.each([
		["the parent cannot be read", tree({}), 200],
		[
			"only shells lead to init",
			tree({ 200: { parentPid: 1, name: "bash" } }),
			200,
		],
		["the parent is init", tree({}), 1],
		["the parent id is not a process id", tree({}), Number.NaN],
		[
			"reading fails",
			async () => {
				throw new Error("EACCES");
			},
			200,
		],
	])("finds no agent process when %s", async (_name, read, parentPid) =>
		expect(await findAgentProcess(parentPid, read, SELF)).toBeUndefined(),
	);

	it("stops after 8 ancestors", async () => {
		const shells = Object.fromEntries(
			Array.from({ length: 20 }, (_, i) => [
				100 + i,
				{ parentPid: 101 + i, name: "sh" },
			]),
		);
		const seen: number[] = [];
		const read = tree(shells);
		expect(
			await findAgentProcess(
				100,
				async (pid) => {
					seen.push(pid);
					return read(pid);
				},
				SELF,
			),
		).toBeUndefined();
		expect(seen).toHaveLength(8);
	});
});

describe("reading a process", () => {
	it("reads /proc/<pid>/stat whose command name holds spaces and parentheses", () => {
		const fields = Array.from({ length: 50 }, (_, i) => String(i + 3));
		fields[0] = "S";
		fields[1] = "4242";
		fields[19] = "987654";
		expect(
			parseProcStat(
				`77 (my (odd) name) ${fields.join(" ")}`,
				"claude --resume",
			),
		).toEqual({
			parentPid: 4242,
			name: "my (odd) name",
			startedAt: "987654",
			commandLine: "claude --resume",
		});
	});

	it.each([
		["no command name", "77 S 1 2 3"],
		["too few fields", "77 (claude) S 4242 1 2"],
		["a parent that is not a number", "77 (claude) S x"],
	])("does not read a stat line with %s", (_name, stat) =>
		expect(parseProcStat(stat, "")).toBeUndefined(),
	);

	it("reads a ps line, taking the base name of the command", () => {
		expect(
			parsePsLine(
				"  501 Mon Dec  7 10:00:00 2026 /Applications/Claude Code.app/claude\n",
				"claude",
			),
		).toEqual({
			parentPid: 501,
			name: "claude",
			startedAt: "Mon Dec 7 10:00:00 2026",
			commandLine: "claude",
		});
		// login shellは名前の先頭に`-`を持つ。
		expect(parsePsLine("1 Mon Dec  7 10:00:00 2026 -zsh", "")?.name).toBe(
			"zsh",
		);
		expect(parsePsLine("", "")).toBeUndefined();
	});

	it("reads a PowerShell line whose command line holds the separator", () => {
		expect(
			parseWindowsLine("4242|639000000000000000|claude.exe|claude.exe a|b\r\n"),
		).toEqual({
			parentPid: 4242,
			name: "claude.exe",
			startedAt: "639000000000000000",
			commandLine: "claude.exe a|b",
		});
		expect(parseWindowsLine("")).toBeUndefined();
		expect(parseWindowsLine("x|1|a.exe|")).toBeUndefined();
	});

	// correlation.md「commandの解決」: PowerShellを名前で探させない。
	it("reads nothing on Windows when SystemRoot is not an absolute path", async () => {
		expect(await createProcessReader("win32", {})(4242)).toBeUndefined();
		expect(
			await createProcessReader("win32", { SystemRoot: "Windows" })(4242),
		).toBeUndefined();
	});

	it.runIf(process.platform === "linux")(
		"reads this process on Linux",
		async () => {
			const info = await createProcessReader("linux", {})(process.pid);
			expect(info?.parentPid).toBe(process.ppid);
			expect(info?.startedAt).toMatch(/^\d+$/);
			expect(info?.commandLine).toContain("vitest");
		},
	);
});
