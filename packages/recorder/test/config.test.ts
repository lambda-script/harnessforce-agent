import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_RECORDING_CONFIG,
	loadRecordingConfig,
	parseRecordingConfig,
} from "../src/config.js";

describe("parseRecordingConfig", () => {
	it("records with the defaults when the contract has no recording", () => {
		expect(parseRecordingConfig(undefined)).toEqual({
			mask: [],
			block: [],
			canvas: false,
			crossOriginFrames: [],
			frameScreenshots: true,
		});
	});

	it("keeps what the repository sets and defaults the rest", () => {
		expect(
			parseRecordingConfig({
				mask: [".email"],
				canvas: true,
				crossOriginFrames: ["https://pay.example.com"],
			}),
		).toEqual({
			...DEFAULT_RECORDING_CONFIG,
			mask: [".email"],
			canvas: true,
			crossOriginFrames: ["https://pay.example.com"],
		});
	});

	it.each([
		["a key that is not a setting", { canvass: true }, /unknown keys: canvass/],
		["a non-boolean canvas", { canvas: "yes" }, /canvas must be a boolean/],
		["a selector that is not a string", { mask: [1] }, /mask must be an array/],
		["an empty selector", { block: [" "] }, /block must be an array/],
		["a wildcard origin", { crossOriginFrames: ["*"] }, /exact origins/],
		[
			"an origin with a path",
			{ crossOriginFrames: ["https://a.example.com/x"] },
			/exact origins/,
		],
		[
			"a non-http origin",
			{ crossOriginFrames: ["ftp://a.example.com"] },
			/exact origins/,
		],
		["a recording that is not an object", [], /must be an object/],
	])(
		"rejects %s instead of falling back to the defaults",
		(_, input, message) => {
			expect(() => parseRecordingConfig(input)).toThrow(message);
		},
	);
});

describe("loadRecordingConfig", () => {
	const roots: string[] = [];
	const repository = async (contract?: string) => {
		const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "rec-"));
		roots.push(root);
		if (contract !== undefined) {
			await mkdir(join(root, ".claude"));
			await writeFile(join(root, ".claude", "verification.json"), contract);
		}
		return root;
	};
	afterEach(() =>
		Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true }))),
	);

	it("reads recording from .claude/verification.json", async () => {
		const root = await repository(
			JSON.stringify({ start: "x", recording: { block: ["#card"] } }),
		);
		expect((await loadRecordingConfig(root)).block).toEqual(["#card"]);
	});

	it("uses the defaults when the repository has no verification contract", async () => {
		expect(await loadRecordingConfig(await repository())).toEqual(
			DEFAULT_RECORDING_CONFIG,
		);
	});

	it("fails on a contract that is not valid JSON", async () => {
		await expect(loadRecordingConfig(await repository("{"))).rejects.toThrow();
	});
});
