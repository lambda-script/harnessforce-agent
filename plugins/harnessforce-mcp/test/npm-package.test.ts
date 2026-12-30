import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const npmDir = fileURLToPath(new URL("../dist/npm", import.meta.url));
const pluginDir = fileURLToPath(new URL("..", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const source = readJson(join(pluginDir, "package.json"));
const built = readJson(join(npmDir, "package.json"));

// client-collection-control.md「MCP serverの切り替え」: MCP serverだけを持つplugin。
describe("@harnessforce/claude-code-mcp-plugin", () => {
	it("is published from the build output by the release workflow", () => {
		expect(source.name).toBe("@harnessforce/claude-code-mcp-plugin");
		expect(source.private).toBeUndefined();
		expect(source.publishConfig).toEqual({
			access: "public",
			provenance: true,
			directory: "dist/npm",
		});
	});

	it("declares the registry metadata that links the package to the repository", () => {
		expect(built).toMatchObject({
			name: source.name,
			version: source.version,
			license: "Apache-2.0",
			homepage: "https://harnessforce.dev",
			repository: {
				type: "git",
				url: "git+https://github.com/lambda-script/harnessforce-agent.git",
				directory: "plugins/harnessforce-mcp",
			},
			publishConfig: { access: "public", provenance: true },
			engines: { node: ">=18" },
		});
		expect(built.publishConfig).not.toHaveProperty("directory");
		for (const field of ["bin", "scripts", "dependencies", "devDependencies"])
			expect(built).not.toHaveProperty(field);
	});

	it("has only the MCP server, with no hooks, skills or commands", () => {
		const listed = readdirSync(npmDir, {
			recursive: true,
			encoding: "utf8",
		})
			.map((path) => path.replaceAll("\\", "/"))
			.sort();
		expect(listed).toEqual([
			".claude-plugin",
			".claude-plugin/icon.png",
			".claude-plugin/plugin.json",
			".codex-plugin",
			".codex-plugin/plugin.json",
			".mcp.json",
			"LICENSE",
			"README.md",
			"codex",
			"codex/hooks.json",
			"codex/mcp.json",
			"package.json",
		]);
	});

	// client-collection-control.md「Claude Codeのplugin」: Claude Codeは算出した版が同じなら入れ替えないため、manifestの版をnpmの版とそろえる。
	it("reports the package version as the plugin version for both agents", () => {
		for (const manifest of [".claude-plugin", ".codex-plugin"])
			expect(readJson(join(npmDir, manifest, "plugin.json"))).toEqual({
				...readJson(join(pluginDir, manifest, "plugin.json")),
				version: source.version,
			});
	});

	// claude.aiはpluginの`.mcp.json`の変数を展開しないため、CLIと同じbuildの既定の接続先をそのまま書く。
	it("points the MCP server at the CLI's default, with nothing left to expand", () => {
		const { url } = readJson(
			fileURLToPath(
				new URL(
					"../../../packages/cli/dist/build-config.json",
					import.meta.url,
				),
			),
		);
		expect(readJson(join(npmDir, ".mcp.json"))).toEqual({
			mcpServers: {
				harnessforce: {
					type: "http",
					url: `${url.replace(/\/+$/, "")}/mcp`,
				},
			},
		});
		expect(readFileSync(join(npmDir, ".mcp.json"), "utf8")).not.toContain("${");
	});

	// CodexのMCP serverは`harnessforce login`が`config.toml`へ書く。Codexに`.mcp.json`を読ませない。
	it("points Codex at an MCP file without servers", () => {
		const manifest = readJson(join(npmDir, ".codex-plugin/plugin.json"));
		expect(manifest).toMatchObject({
			name: "harnessforce-mcp",
			skills: [],
			commands: [],
			hooks: "./codex/hooks.json",
			mcpServers: "./codex/mcp.json",
		});
		expect(readJson(join(npmDir, manifest.mcpServers))).toEqual({
			mcpServers: {},
		});
		expect(readJson(join(npmDir, manifest.hooks))).toEqual({ hooks: {} });
	});

	it("packs the dot-directories and every file of the plugin", {
		timeout: 60_000,
	}, () => {
		const [{ files }] = JSON.parse(
			execFileSync("npm", ["pack", "--dry-run", "--json"], {
				cwd: npmDir,
				encoding: "utf8",
				shell: process.platform === "win32",
			}),
		);
		expect(files.map((file: { path: string }) => file.path)).toEqual(
			expect.arrayContaining([
				".claude-plugin/icon.png",
				".claude-plugin/plugin.json",
				".codex-plugin/plugin.json",
				".mcp.json",
				"package.json",
			]),
		);
	});
});
