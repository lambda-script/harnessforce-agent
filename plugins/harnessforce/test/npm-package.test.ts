import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const npmDir = fileURLToPath(new URL("../dist/npm", import.meta.url));
const pluginDir = fileURLToPath(new URL("..", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const source = readJson(join(pluginDir, "package.json"));
const built = readJson(join(npmDir, "package.json"));

// environments.md「接続先」: `@harnessforce/claude-code-plugin`はbuildの出力を中身とし、CLIのtarballを同梱しない。
describe("@harnessforce/claude-code-plugin", () => {
	it("is published from the build output by the release workflow", () => {
		expect(source.name).toBe("@harnessforce/claude-code-plugin");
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
				directory: "plugins/harnessforce",
			},
			publishConfig: { access: "public", provenance: true },
			engines: { node: ">=18" },
		});
		expect(built.publishConfig).not.toHaveProperty("directory");
	});

	// 名前の衝突を避けるため、pluginはbinを持たない（hfの別名を含む。correlation.md「コマンド名」）。
	it("exposes no bin and no scripts, dependencies or dev dependencies", () => {
		for (const field of ["bin", "scripts", "dependencies", "devDependencies"])
			expect(built).not.toHaveProperty(field);
	});

	it("has the plugin at the package root, which the marketplace installs as the plugin", () => {
		// Windowsのpath区切りを揃える。
		const listed = readdirSync(npmDir, {
			recursive: true,
			encoding: "utf8",
		}).map((path) => path.replaceAll("\\", "/"));
		expect(listed).toEqual(
			expect.arrayContaining([
				".claude-plugin/plugin.json",
				"hooks/hooks.json",
				"scripts/harnessforce-hook.cjs",
				"scripts/harnessforce-hook-main.cjs",
				"skills/record-session/SKILL.md",
				"commands/setup.md",
				"commands/insights.md",
				"LICENSE",
				"README.md",
			]),
		);
	});

	// 配られるpluginのversionと、changesetsが上げるpackageのversionを食い違わせない。
	it("reports the package version as the plugin version", () =>
		expect(readJson(join(npmDir, ".claude-plugin/plugin.json")).version).toBe(
			source.version,
		));

	// correlation.md「Codexのplugin」: CodexはClaude Codeが読まない`.codex-plugin/plugin.json`を先に読む。
	// Codexにはskillだけを読ませ、Claude Code向けのhook、MCP server、commandを読ませない。
	describe("the manifest for Codex", () => {
		const codexManifest = () =>
			readJson(join(npmDir, ".codex-plugin/plugin.json"));
		const resolve = (path: string) => join(npmDir, path);

		// buildはsourceのmanifestに版を足すだけで、ほかの値を変えない。
		it("is the source manifest with the package version", () =>
			expect(codexManifest()).toEqual({
				...readJson(join(pluginDir, ".codex-plugin/plugin.json")),
				version: source.version,
			}));

		it("names the same plugin and version as the Claude Code manifest", () => {
			const claude = readJson(join(npmDir, ".claude-plugin/plugin.json"));
			expect(codexManifest()).toMatchObject({
				name: claude.name,
				version: source.version,
			});
		});

		// improvement-loop.md「Codexからの入口」: Codexでは`$harnessforce:propose-improvements`を入口とする。
		it("points Codex at every skill, and at no commands", () => {
			const manifest = codexManifest();
			expect(manifest.skills).toEqual([
				"./skills/diagram",
				"./skills/propose-improvements",
				"./skills/record-session",
				"./skills/using-harnessforce",
				"./codex/skills/help",
				"./codex/skills/import",
				"./codex/skills/setup",
				"./codex/skills/status",
			]);
			for (const skill of manifest.skills)
				expect(existsSync(join(resolve(skill), "SKILL.md"))).toBe(true);
			expect(manifest.commands).toEqual([]);
		});

		it("points Codex at a hook file without hooks and an MCP file without servers", () => {
			const manifest = codexManifest();
			expect(manifest.hooks).toBe("./codex/hooks.json");
			expect(readJson(resolve(manifest.hooks))).toEqual({ hooks: {} });
			expect(manifest.mcpServers).toBe("./codex/mcp.json");
			expect(readJson(resolve(manifest.mcpServers))).toEqual({
				mcpServers: {},
			});
		});
	});

	// Antigravityは`.antigravity-plugin/plugin.json`を、rootや他のagent向けのmanifestより先に読む。
	describe("the manifest for Antigravity", () => {
		const antigravityManifest = () =>
			readJson(join(npmDir, ".antigravity-plugin/plugin.json"));

		it("is the source manifest with the package version", () => {
			const manifest = readJson(
				join(pluginDir, ".antigravity-plugin/plugin.json"),
			);
			expect(manifest).not.toHaveProperty("version");
			expect(antigravityManifest()).toEqual({
				...manifest,
				version: source.version,
			});
		});

		it("has the fields the Antigravity Marketplace asks for", () => {
			const claude = readJson(join(npmDir, ".claude-plugin/plugin.json"));
			expect(antigravityManifest()).toMatchObject({
				name: claude.name,
				displayName: claude.displayName,
				description: expect.stringMatching(/Antigravity/),
				author: claude.author,
				logo: expect.any(String),
			});
		});

		// Marketplaceのlogoは128 px以上の正方形である。
		it("ships a square logo of at least 128 px inside the plugin", () => {
			const { logo } = antigravityManifest();
			expect(logo).not.toMatch(/^\/|\.\.|:/);
			const svg = readFileSync(join(npmDir, logo), "utf8");
			const [, width, height] =
				/<svg [^>]*width="(\d+)" height="(\d+)"/.exec(svg) ?? [];
			expect(Number(width)).toBeGreaterThanOrEqual(128);
			expect(height).toBe(width);
		});
	});

	// evalはmaintainerのためのsuiteであり、利用者へ配るpluginに含めない。
	it("does not ship the eval suite", () =>
		expect(existsSync(join(npmDir, "evals"))).toBe(false));

	it("does not ship the CLI tarballs, and setup installs the CLI from npm", () => {
		expect(existsSync(join(npmDir, "cli"))).toBe(false);
		for (const file of [
			"commands/setup.md",
			"codex/skills/setup/SKILL.md",
			"codex/skills/status/SKILL.md",
			"codex/skills/import/SKILL.md",
		])
			expect(readFileSync(join(npmDir, file), "utf8")).toBe(
				readFileSync(join(pluginDir, file), "utf8"),
			);
	});

	// correlation.md「Codexのplugin」: `status`、`import`、`help`をmodelが自分で選ぶ一覧から外す設定も配る。
	it("ships the agents/openai.yaml of the Codex skills", () => {
		for (const skill of ["status", "import", "help"])
			expect(
				existsSync(join(npmDir, `codex/skills/${skill}/agents/openai.yaml`)),
			).toBe(true);
		expect(existsSync(join(npmDir, "codex/skills/setup/agents"))).toBe(false);
	});

	// client-collection-control.md「MCP serverの切り替え」: MCP serverは`harnessforce-mcp`のpluginだけが持つ。
	it("ships no MCP server, which the harnessforce-mcp plugin has", () =>
		expect(existsSync(join(npmDir, ".mcp.json"))).toBe(false));

	it("packs the dot-directory and every file of the plugin", {
		timeout: 60_000,
	}, () => {
		const [{ files }] = JSON.parse(
			execFileSync("npm", ["pack", "--dry-run", "--json"], {
				cwd: npmDir,
				encoding: "utf8",
				shell: process.platform === "win32",
			}),
		);
		const packed = files.map((file: { path: string }) => file.path);
		expect(packed).toEqual(
			expect.arrayContaining([
				".claude-plugin/plugin.json",
				".antigravity-plugin/plugin.json",
				"assets/logo.svg",
				"hooks/hooks.json",
				"scripts/harnessforce-hook.cjs",
				"package.json",
			]),
		);
	});
});
