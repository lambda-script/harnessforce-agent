import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const pluginDir = fileURLToPath(new URL("..", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const MANIFEST = ".antigravity-plugin/plugin.json";
const { version } = readJson(join(pluginDir, "package.json"));

// https://antigravity.google/docs/build-plugins.md（2026-12-22取得）。
// schemaは`additionalProperties: false`であり、ここに無い欄を持つmanifestは通らない。
const ALLOWED_FIELDS = [
	"$schema",
	"name",
	"displayName",
	"description",
	"version",
	"disabled",
	"logo",
	"suggestedPrompts",
	"skills",
	"author",
	"homepage",
	"repository",
	"license",
	"keywords",
	"extensions",
];
// Marketplaceへの申請に要る欄。
const REQUIRED_FIELDS = [
	"name",
	"displayName",
	"description",
	"version",
	"logo",
	"author",
];

/** Marketplaceの条件に反する点。空なら満たす。 */
function manifestProblems(manifest: Record<string, unknown>, root: string) {
	const problems = [
		...REQUIRED_FIELDS.filter((field) => !manifest[field]).map(
			(field) => `missing ${field}`,
		),
		...Object.keys(manifest)
			.filter((field) => !ALLOWED_FIELDS.includes(field))
			.map((field) => `unknown ${field}`),
	];
	const { name, displayName, logo } = manifest;
	if (typeof name === "string" && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))
		problems.push("name is not kebab-case");
	if (
		typeof displayName === "string" &&
		/^(Antigravity|Gemini|Claude|Cursor)\b|\b(Plugin|MCP)$/i.test(displayName)
	)
		problems.push("displayName has a reserved prefix or suffix");
	if (typeof logo !== "string") return problems;
	// logoはpluginの根からの相対pathで、pluginに同梱したfileを指す。
	if (/^\/|\.\.|:/.test(logo) || !existsSync(join(root, logo)))
		return [...problems, "logo is not a file of the plugin"];
	// 同梱するlogoはSVGである。128 px以上の正方形とする。
	const [, width, height] =
		/<svg [^>]*width="(\d+)" height="(\d+)"/.exec(
			readFileSync(join(root, logo), "utf8"),
		) ?? [];
	if (width !== height || !(Number(width) >= 128))
		problems.push("logo is not a square of 128 px or more");
	return problems;
}

describe.each([
	["the build output", join(pluginDir, "dist/npm")],
	["the distributed copy", join(pluginDir, "../../distribution/harnessforce")],
])("the Antigravity manifest in %s", (_, root) => {
	const manifest = () => readJson(join(root, MANIFEST));

	it("meets the Marketplace conditions", () =>
		expect(manifestProblems(manifest(), root)).toEqual([]));

	// sourceに版を置かず、buildがpackage.jsonの版を足す。
	it("is the source manifest with the package version", () => {
		const source = readJson(join(pluginDir, MANIFEST));
		expect(source).not.toHaveProperty("version");
		expect(manifest()).toEqual({ ...source, version });
	});

	// AntigravityはこのpluginのhookもCLIの`session start`も使えないため、Issueへの紐付けは約束しない（#317）。
	it("does not promise to link work to Issues", () =>
		expect(manifest().description).not.toMatch(/\bIssues?\b/));

	it("names the same plugin and author as the Claude Code manifest", () => {
		const { name, displayName, author } = readJson(
			join(root, ".claude-plugin/plugin.json"),
		);
		expect(manifest()).toMatchObject({ name, displayName, author });
	});
});

// 条件の検査が、壊れたmanifestを通さないこと。
describe("the check of the Antigravity manifest", () => {
	const root = join(pluginDir, "dist/npm");
	const problemsWith = (change: Record<string, unknown>) =>
		manifestProblems({ ...readJson(join(root, MANIFEST)), ...change }, root);

	it.each(REQUIRED_FIELDS)("rejects a manifest without %s", (field) =>
		expect(problemsWith({ [field]: undefined })).toContain(`missing ${field}`),
	);

	it.each([
		[{ network: { hosts: [] } }, "unknown network"],
		[{ name: "Harness_Force" }, "name is not kebab-case"],
		[
			{ displayName: "Harnessforce Plugin" },
			"displayName has a reserved prefix or suffix",
		],
		[{ logo: "assets/none.svg" }, "logo is not a file of the plugin"],
		[{ logo: "../npm/assets/logo.svg" }, "logo is not a file of the plugin"],
	])("rejects %o", (change, problem) =>
		expect(problemsWith(change)).toEqual([problem]),
	);
});
