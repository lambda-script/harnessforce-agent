import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const npmDir = fileURLToPath(new URL("../dist/npm", import.meta.url));
const pluginDir = fileURLToPath(new URL("..", import.meta.url));
const hooksPluginDir = fileURLToPath(
	new URL("../../harnessforce/dist/npm", import.meta.url),
);
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const source = readJson(join(pluginDir, "package.json"));
const built = readJson(join(npmDir, "package.json"));
const listed = (dir: string) =>
	readdirSync(dir, { recursive: true, encoding: "utf8" })
		.map((path) => path.replaceAll("\\", "/"))
		.sort();

// issue #241: テレメトリのhookだけを持つplugin。
describe("@harnessforce/claude-code-collector-plugin", () => {
	it("is published from the build output by the release workflow", () => {
		expect(source.name).toBe("@harnessforce/claude-code-collector-plugin");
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
				directory: "plugins/harnessforce-collector",
			},
			publishConfig: { access: "public", provenance: true },
			engines: { node: ">=18" },
		});
		expect(built.publishConfig).not.toHaveProperty("directory");
		for (const field of ["bin", "scripts", "dependencies", "devDependencies"])
			expect(built).not.toHaveProperty(field);
	});

	// skillはagentへ外部への問い合わせ（diagramのiconのsite）を持ち込み、MCP serverはwebへ接続する。どちらも持たない。
	it("has only the hooks and their scripts, with no skills, commands or MCP server", () => {
		const scripts = listed(join(npmDir, "scripts")).map(
			(name) => `scripts/${name}`,
		);
		expect(listed(npmDir)).toEqual(
			[
				".claude-plugin",
				".claude-plugin/plugin.json",
				"LICENSE",
				"README.md",
				"hooks",
				"hooks/hooks.json",
				"package.json",
				"scripts",
				...scripts,
			].sort(),
		);
		expect(scripts).toContain("scripts/harnessforce-hook.cjs");
	});

	// hookの振る舞いと送信先は`harnessforce`のpluginのものと同じである。送信先がingestだけであることは、
	// そのpluginのbundleのtest（test/bundle.test.ts）と送信の実物の回帰test（test/egress.test.ts）が確かめる。
	it("runs the same hooks with the same scripts as the harnessforce plugin", () => {
		expect(readJson(join(npmDir, "hooks/hooks.json"))).toEqual(
			readJson(join(hooksPluginDir, "hooks/hooks.json")),
		);
		const scripts = listed(join(npmDir, "scripts"));
		expect(scripts).toEqual(listed(join(hooksPluginDir, "scripts")));
		for (const name of scripts)
			expect(readFileSync(join(npmDir, "scripts", name))).toEqual(
				readFileSync(join(hooksPluginDir, "scripts", name)),
			);
	});

	it("starts only the scripts it ships from its hooks", () => {
		const { hooks } = readJson(join(npmDir, "hooks/hooks.json")) as {
			hooks: Record<string, { hooks: { command: string; args: string[] }[] }[]>;
		};
		const commands = Object.values(hooks)
			.flat()
			.flatMap((group) => group.hooks);
		expect(commands.length).toBeGreaterThan(0);
		for (const { command, args } of commands) {
			expect(command).toBe("node");
			// biome-ignore lint/suspicious/noTemplateCurlyInString: JSのtemplateではなくClaude Codeのplaceholderである。
			expect(args[0]).toBe(
				"${CLAUDE_PLUGIN_ROOT}/scripts/harnessforce-hook.cjs",
			);
		}
	});

	// client-collection-control.md「Claude Codeのplugin」: Claude Codeは算出した版が同じなら入れ替えないため、manifestの版をnpmの版とそろえる。
	it("reports the package version as the plugin version", () =>
		expect(readJson(join(npmDir, ".claude-plugin/plugin.json"))).toEqual({
			...readJson(join(pluginDir, ".claude-plugin/plugin.json")),
			version: source.version,
		}));
});
