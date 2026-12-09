import { describe, expect, it } from "vitest";
import { releasePrProblems } from "../scripts/check-release-pr.mjs";

const pkg = (extra: Record<string, unknown> = {}, version = "0.9.0") =>
	JSON.stringify({ name: "@harnessforce/cli", version, ...extra });
const marketplace = (version: string, description = "d") =>
	JSON.stringify({
		plugins: [
			{
				name: "x",
				description,
				source: { source: "npm", package: "p", version },
			},
		],
	});

describe("releasePrProblems", () => {
	it("passes version bumps, changelogs and deleted changesets", () =>
		expect(
			releasePrProblems([
				{
					status: "M",
					path: "packages/cli/package.json",
					before: pkg(),
					after: pkg({}, "0.10.0"),
				},
				{ status: "M", path: "packages/cli/CHANGELOG.md" },
				{ status: "D", path: ".changeset/some-change.md" },
				{
					status: "M",
					path: ".claude-plugin/marketplace.json",
					before: marketplace("0.9.0"),
					after: marketplace("0.10.0"),
				},
			]),
		).toEqual([]));

	it("rejects a field other than version in a package.json", () =>
		expect(
			releasePrProblems([
				{
					status: "M",
					path: "packages/cli/package.json",
					before: pkg(),
					after: pkg({ scripts: { test: "x" } }, "0.10.0"),
				},
			]),
		).toHaveLength(1));

	it("rejects a marketplace change other than the npm source version", () =>
		expect(
			releasePrProblems([
				{
					status: "M",
					path: ".agents/plugins/marketplace.json",
					before: marketplace("0.9.0"),
					after: marketplace("0.10.0", "changed"),
				},
			]),
		).toHaveLength(1));

	it("rejects source code, the changeset config and an added changeset", () =>
		expect(
			releasePrProblems([
				{ status: "M", path: "packages/cli/src/main.ts" },
				{ status: "M", path: ".changeset/config.json" },
				{ status: "A", path: ".changeset/new.md" },
				{ status: "M", path: ".github/workflows/ci.yml" },
			]),
		).toHaveLength(4));
});
