import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCodexDirectory } from "../scripts/build-codex-directory.mjs";

// OpenAIのplugin directoryの決まり。取得日と出典はdocs/references/openai-plugin-directory.mdが持つ。

const root = new URL("../", import.meta.url);
const outDir = mkdtempSync(join(tmpdir(), "codex-directory-"));
const entries = new Map<string, Buffer>();

/** 無圧縮のZIPをcentral directoryから読み、sizeとCRCが中身と合うことも確かめる。 */
function readZip(path: string) {
	const zip = readFileSync(path);
	const end = zip.length - 22;
	expect(zip.readUInt32LE(end)).toBe(0x06054b50);
	let offset = zip.readUInt32LE(end + 16);
	for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
		expect(zip.readUInt32LE(offset)).toBe(0x02014b50);
		const size = zip.readUInt32LE(offset + 24);
		const nameLength = zip.readUInt16LE(offset + 28);
		const local = zip.readUInt32LE(offset + 42);
		const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
		expect(zip.readUInt32LE(local)).toBe(0x04034b50);
		const start = local + 30 + nameLength;
		const body = zip.subarray(start, start + size);
		expect(crc32(body)).toBe(zip.readUInt32LE(offset + 16));
		entries.set(name, body);
		offset += 46 + nameLength;
	}
}

const json = (name: string) => JSON.parse(String(entries.get(name)));

beforeAll(() => readZip(buildCodexDirectory(outDir)));
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

describe("the Codex plugin directory package", () => {
	it("holds only the manifest, the MCP server, the icon and the license", () => {
		// hook、apps、skill、scriptのfileを持たない。
		expect([...entries.keys()].sort()).toEqual([
			"LICENSE",
			"assets/logo.png",
			"mcp.json",
			"plugin.json",
		]);
	});

	it("declares only the OAuth MCP server at harnessforce.dev", () => {
		expect(json("mcp.json")).toEqual({
			$schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
			mcpServers: {
				harnessforce: {
					type: "streamable-http",
					url: "https://harnessforce.dev/mcp",
					extensions: {
						"com.openai": {
							auth: {
								type: "oauth",
								authorizationUrl: "https://harnessforce.dev/oauth/authorize",
								tokenUrl: "https://harnessforce.dev/oauth/token",
								baseScopes: ["harnessforce"],
								client: { mode: "cimd" },
							},
						},
					},
				},
			},
		});
	});

	it("has no hooks, apps, skills, headers or credentials", () => {
		const text = `${entries.get("plugin.json")}${entries.get("mcp.json")}`;
		expect(text).not.toMatch(
			/"(hooks|apps|skills|headers|clientSecret|clientId)"|api_?key|bearer/i,
		);
	});

	it("names the plugin and carries the released version", () => {
		const manifest = json("plugin.json");
		const { version } = JSON.parse(
			readFileSync(
				new URL("plugins/harnessforce-mcp/package.json", root),
				"utf8",
			),
		);
		expect(manifest.$schema).toBe(
			"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
		);
		expect(manifest.name).toMatch(/^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/);
		expect(manifest.version).toBe(version);
		expect(manifest.description.length).toBeGreaterThan(0);
		expect(manifest.description.length).toBeLessThanOrEqual(1024);
		expect(manifest.author.name).toBeTruthy();
		expect(manifest.keywords.length).toBeLessThanOrEqual(25);
	});

	it("fills the listing fields within the final submission limits", () => {
		const listing = json("plugin.json").extensions["com.openai"].interface;
		for (const [field, max] of [
			["displayName", 30],
			["shortDescription", 30],
			["developerName", 80],
			["longDescription", 4000],
		] as const) {
			expect(listing[field].length, field).toBeGreaterThan(0);
			expect(listing[field].length, field).toBeLessThanOrEqual(max);
		}
		expect(listing.displayName).not.toContain("\n");
		expect(listing.shortDescription).not.toContain("\n");
		expect(listing.category).toBe("Developer Tools");
		expect(listing.capabilities).toEqual(["Read", "Write"]);
		expect(listing.defaultPrompt.length).toBeGreaterThan(0);
		expect(listing.defaultPrompt.length).toBeLessThanOrEqual(3);
		for (const prompt of listing.defaultPrompt) {
			expect(prompt.length).toBeLessThanOrEqual(128);
			expect(prompt).not.toContain("@");
		}
		for (const field of [
			"websiteURL",
			"supportURL",
			"privacyPolicyURL",
			"termsOfServiceURL",
		]) {
			const url = new URL(listing[field]);
			expect(url.protocol, field).toBe("https:");
			expect(url.username + url.password, field).toBe("");
			expect(listing[field].length, field).toBeLessThanOrEqual(1024);
		}
	});

	it("ships a square icon of an accepted size", () => {
		const listing = json("plugin.json").extensions["com.openai"].interface;
		for (const field of ["logo", "composerIcon"]) {
			expect(listing[field], field).toBe("./assets/logo.png");
		}
		const png = entries.get("assets/logo.png") as Buffer;
		expect(png.toString("latin1", 1, 4)).toBe("PNG");
		const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
		expect(width).toBe(height);
		expect(width).toBeGreaterThanOrEqual(48);
		expect(width).toBeLessThanOrEqual(4096);
		expect(png.length).toBeLessThanOrEqual(5 * 1024 * 1024);
	});
});
