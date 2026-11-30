import { describe, expect, it } from "vitest";
import {
	keptRowProblems,
	keyOf,
	readMainLedger,
} from "../scripts/check-command-ledger.mjs";

// correlation.md「端末に残るcommand」: `main`の台帳の行が、commandと置き場所の組で照合して、pull requestの台帳にすべて残る。
const row = (overrides: Record<string, unknown> = {}) => ({
	command: "harnessforce otel-headers",
	location: "claude-code-user-settings:otelHeadersHelper",
	versions: { package: "@harnessforce/cli", first: "0.1.0" },
	status: "active",
	...overrides,
});

describe("keptRowProblems", () => {
	it("passes when every row of main is still there", () =>
		expect(keptRowProblems([row()], [row(), row({ command: "x" })])).toEqual(
			[],
		));

	it("names a row of main that the pull request deleted", () =>
		expect(keptRowProblems([row()], [])).toEqual([
			`the row ${keyOf(row())} on main is missing`,
		]));

	it("treats a changed command or location as a deleted row", () =>
		expect(
			keptRowProblems(
				[row()],
				[row({ location: "claude-code-user-settings:apiKeyHelper" })],
			),
		).toHaveLength(1));

	it("allows the status, the retirement and the end of the range to change", () =>
		expect(
			keptRowProblems(
				[row()],
				[
					row({
						status: "retired",
						versions: {
							package: "@harnessforce/cli",
							first: "0.1.0",
							last: "0.9.0",
						},
						retiredIn: "0.10.0",
						afterRetirement: { cli: "kept", exitCode: 0, stdout: "" },
						migration: "restore",
					}),
				],
			),
		).toEqual([]));

	it("names a row whose package or first version changed", () =>
		expect(
			keptRowProblems(
				[row()],
				[
					row({
						versions: { package: "@harnessforce/cli", first: "0.2.0" },
					}),
				],
			),
		).toEqual([
			`the row ${keyOf(row())} changed its versions.first from 0.1.0 to 0.2.0`,
		]));
});

describe("readMainLedger", () => {
	const ledger = JSON.stringify({ rows: [row()] });
	const git =
		(answers: Record<string, string | Error>) =>
		async (args: readonly string[]) => {
			const answer = answers[args.join(" ")];
			if (answer === undefined || answer instanceof Error)
				throw answer ?? new Error(`unexpected git ${args.join(" ")}`);
			return answer;
		};
	const hasMain = { "rev-parse --verify --quiet origin/main^{commit}": "abc" };

	it("reads the rows of the ledger on origin/main", async () =>
		expect(
			await readMainLedger({
				isCi: true,
				git: git({
					...hasMain,
					"ls-tree --name-only origin/main -- packages/cli/command-ledger.json":
						"packages/cli/command-ledger.json\n",
					"show origin/main:packages/cli/command-ledger.json": ledger,
				}),
			}),
		).toEqual({ rows: [row()] }));

	it("fails in CI when origin/main cannot be read", async () =>
		await expect(readMainLedger({ isCi: true, git: git({}) })).rejects.toThrow(
			/origin\/main/,
		));

	it("skips outside CI when origin/main is not fetched", async () =>
		expect(await readMainLedger({ isCi: false, git: git({}) })).toEqual({
			skipped: expect.stringContaining("origin/main"),
		}));

	it("reads no rows before main has a ledger", async () =>
		expect(
			await readMainLedger({
				isCi: true,
				git: git({
					...hasMain,
					"ls-tree --name-only origin/main -- packages/cli/command-ledger.json":
						"",
				}),
			}),
		).toEqual({ rows: [] }));

	it("fails when git cannot tell whether main has a ledger", async () =>
		await expect(
			readMainLedger({
				isCi: true,
				git: git({
					...hasMain,
					"ls-tree --name-only origin/main -- packages/cli/command-ledger.json":
						new Error("fatal: not a tree object"),
				}),
			}),
		).rejects.toThrow("not a tree object"));
});
