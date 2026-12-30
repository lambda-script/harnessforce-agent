import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// GitHubのfolderから配るpluginは、buildが接続先によらず書く`dist/distribution`をcommitしたものである
// （scripts/write-distribution.mjs）。turboはtestの前にこのpackageと`harnessforce-mcp`のbuildを実行する。
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

function filesUnder(dir: string): string[] {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(dir, join(entry.parentPath, entry.name)))
		.sort();
}

// Windowsのcheckoutはcommitした改行をCRLFへ変え、bundleはそのmarkdownを`\r\n`のescapeで文字列に埋める。
// hookは埋めた文字列の改行を読む前にLFへ揃える（agent-coreのusing-harnessforce.ts）。
const readText = (path: string) =>
	readFileSync(path, "utf8")
		.replace(/\r\n/g, "\n")
		.replace(/\\r\\n/g, "\\n");

// PNGはUTF-8として読むと違うbyteが同じ置換文字になるため、byteのまま比べる。
const readContent = (path: string) =>
	path.endsWith(".png") ? readFileSync(path) : readText(path);

describe.each([
	["harnessforce", ".claude-plugin/icon.png"],
	["harnessforce-mcp", "assets/icon.png"],
])("the committed %s plugin", (name, iconPath) => {
	const committed = join(repoRoot, "distribution", name);
	const built = join(repoRoot, "plugins", name, "dist/distribution");

	it("is the build output; run pnpm build, then node scripts/write-distribution.mjs", () => {
		expect(filesUnder(committed)).toEqual(filesUnder(built));
		for (const file of filesUnder(built))
			expect(readContent(join(committed, file)), file).toEqual(
				readContent(join(built, file)),
			);
	});

	// docs/specs/claude-code-marketplace.md: 一覧のiconは、developer portalで最初に保存した後は変えられない。
	it("has a square PNG listing icon of 512 to 2048 px, under 2 MB", () => {
		const icon = readFileSync(join(committed, iconPath));
		expect(icon.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
		// PNGの先頭のchunk（IHDR）は、幅と高さを16 byte目と20 byte目に持つ。
		const width = icon.readUInt32BE(16);
		expect(icon.readUInt32BE(20)).toBe(width);
		expect(width).toBeGreaterThanOrEqual(512);
		expect(width).toBeLessThanOrEqual(2048);
		expect(icon.length).toBeLessThan(2 * 1000 * 1000);
	});

	// 公式の一覧は256 KiB以上のfileを人の審査へ回す。
	it("has no file of 256 KiB or more", () => {
		for (const file of filesUnder(committed))
			expect(readFileSync(join(committed, file)).length, file).toBeLessThan(
				256 * 1024,
			);
	});
});

// docs/specs/claude-code-marketplace.md: directoryの検査は、Claude Codeが読まないfileとfieldを申請の指摘にする。
describe("the committed harnessforce-mcp plugin, as submitted to the directory", () => {
	const committed = join(repoRoot, "distribution/harnessforce-mcp");
	const manifest = JSON.parse(
		readFileSync(join(committed, ".claude-plugin/plugin.json"), "utf8"),
	);

	it("holds only the files Claude Code or the directory reads", () => {
		expect(
			filesUnder(committed).map((file) => file.replaceAll("\\", "/")),
		).toEqual([
			".claude-plugin/plugin.json",
			".mcp.json",
			"LICENSE",
			"README.md",
			"assets/icon.png",
		]);
	});

	it("lists its MCP file and its icon in the manifest", () => {
		expect(manifest.mcpServers).toBe("./.mcp.json");
		expect(manifest.icon).toBe("./assets/icon.png");
	});

	// plugins referenceのmanifestの表にあるfield。`icon`と2つのURLは、directoryだけが読む掲載用のfieldである。
	it("has only manifest fields of the plugins reference", () => {
		expect(Object.keys(manifest).sort()).toEqual([
			"author",
			"description",
			"displayName",
			"homepage",
			"icon",
			"license",
			"mcpServers",
			"name",
			"privacyPolicyUrl",
			"repository",
			"termsOfServiceUrl",
			"version",
		]);
	});
});
