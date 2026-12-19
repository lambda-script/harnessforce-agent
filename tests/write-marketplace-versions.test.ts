import { describe, expect, it } from "vitest";
import {
	distributedPackages,
	withVersions,
} from "../scripts/write-marketplace-versions.mjs";

// client-collection-control.md「Claude Codeのplugin」: npmのsourceにpackageの版を書き、他の値を変えない。
describe("withVersions", () => {
	const versions = new Map([
		["@harnessforce/claude-code-plugin", "0.10.0"],
		["@harnessforce/claude-code-mcp-plugin", "0.10.0"],
	]);
	const marketplace = {
		name: "harnessforce-agent",
		plugins: [
			{
				name: "harnessforce",
				source: {
					source: "npm",
					package: "@harnessforce/claude-code-plugin",
					version: "0.9.0",
				},
				description: "hooks and skills",
			},
			{
				name: "harnessforce-mcp",
				source: {
					source: "npm",
					package: "@harnessforce/claude-code-mcp-plugin",
				},
			},
		],
	};

	it("writes the package version into each npm source", () =>
		expect(withVersions(marketplace, versions)).toEqual({
			name: "harnessforce-agent",
			plugins: [
				{
					...marketplace.plugins[0],
					source: { ...marketplace.plugins[0]?.source, version: "0.10.0" },
				},
				{
					...marketplace.plugins[1],
					source: { ...marketplace.plugins[1]?.source, version: "0.10.0" },
				},
			],
		}));

	it("fails for a package this repository does not publish", () =>
		expect(() =>
			withVersions(
				{
					plugins: [
						{ name: "other", source: { source: "npm", package: "@other/x" } },
					],
				},
				versions,
			),
		).toThrow("@other/x is not a plugin package of this repository"));

	it("leaves a source that is not npm", () => {
		const local = { plugins: [{ name: "local", source: "./plugins/x" }] };
		expect(withVersions(local as never, versions)).toEqual(local);
	});

	// GitHubのfolderのsourceは、changesetsがpublishで付ける版のtagを`ref`に持つ。
	it("points each GitHub folder source at the release tag of its package", () => {
		const source = {
			source: "git-subdir",
			url: "https://github.com/lambda-script/harnessforce-agent.git",
			path: "distribution/harnessforce",
		};
		expect(
			withVersions(
				{ plugins: [{ name: "harnessforce", source }] },
				versions,
				new Map([
					["distribution/harnessforce", "@harnessforce/claude-code-plugin"],
				]),
			),
		).toEqual({
			plugins: [
				{
					name: "harnessforce",
					source: { ...source, ref: "@harnessforce/claude-code-plugin@0.10.0" },
				},
			],
		});
	});

	it("fails for a GitHub folder that is not a plugin of this repository", () =>
		expect(() =>
			withVersions(
				{
					plugins: [
						{
							name: "other",
							source: { source: "git-subdir", path: "distribution/other" },
						},
					],
				},
				versions,
				new Map(),
			),
		).toThrow("distribution/other is not a plugin package of this repository"));
});

describe("distributedPackages", () => {
	it("names the package of each distributed plugin folder", () =>
		expect(distributedPackages()).toEqual(
			new Map([
				["distribution/harnessforce", "@harnessforce/claude-code-plugin"],
				[
					"distribution/harnessforce-mcp",
					"@harnessforce/claude-code-mcp-plugin",
				],
			]),
		));
});
