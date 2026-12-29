import {
	copyFileSync,
	cpSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import { buildConfigFrom } from "@harnessforce/cli/scripts/build-config.mjs";
import { mcpJson } from "./mcp-server.mjs";

// client-collection-control.md「MCP serverの切り替え」: Claude Codeのpluginの`.mcp.json`は条件付きにできないため、
// MCP serverだけを持つpluginに分け、利用者がplugin単位で切れるようにする。

const pluginDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(pluginDir, "../..");
const cliDir = join(repoRoot, "packages/cli");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/**
 * correlation.md「接続先」: MCP serverのURLの既定値とCLIの既定の接続先は、同じbuildの入力から作る。
 * CLIが別の値でbuildされていれば、2つが食い違うため失敗させる。
 */
function connectionUrl() {
	const { url } = buildConfigFrom(process.env);
	const cliConfig = readJson(join(cliDir, "dist/build-config.json"));
	if (cliConfig.url !== url)
		throw new Error(
			"packages/cli was built with a different HARNESSFORCE_BUILD_URL; build it again with the same value",
		);
	return parseAllowedUrl(url);
}

const writeJson = (path, value, indent = 2) =>
	writeFileSync(path, `${JSON.stringify(value, null, indent)}\n`);

/**
 * 両方の配る形に共通のfile。changesetsが上げるのはpackage.jsonのversionだけであるため、manifestの版をそれに合わせる
 * （client-collection-control.md「Claude Codeのplugin」: Claude Codeは算出した版が同じなら入れ替えない）。
 */
function writeClaudePlugin(
	plugin,
	connection,
	version,
	{ iconPath, ...fields },
) {
	rmSync(plugin, { recursive: true, force: true });
	writeManifest(plugin, ".claude-plugin", version, fields);
	mkdirSync(dirname(join(plugin, iconPath)), { recursive: true });
	copyFileSync(
		join(pluginDir, ".claude-plugin/icon.png"),
		join(plugin, iconPath),
	);
	writeJson(join(plugin, ".mcp.json"), mcpJson(connection));
	copyFileSync(join(repoRoot, "LICENSE"), join(plugin, "LICENSE"));
	copyFileSync(join(pluginDir, "README.md"), join(plugin, "README.md"));
}

function writeManifest(plugin, dir, version, fields = {}) {
	mkdirSync(join(plugin, dir), { recursive: true });
	writeJson(join(plugin, dir, "plugin.json"), {
		...readJson(join(pluginDir, dir, "plugin.json")),
		version,
		...fields,
	});
}

const manifest = readJson(join(pluginDir, "package.json"));
// GitHubのfolderから配る形（repositoryの`distribution/harnessforce-mcp`）。接続先を与えたbuildでも、既定の接続先で書く。
const distributionDir = join(pluginDir, "dist/distribution");
// docs/specs/claude-code-marketplace.md: directoryへ申請するfolderは、Claude Codeとdirectoryが読むfileだけを持つ。
// `.claude-plugin/`にはmanifestだけを置き、`.mcp.json`とiconはmanifestから指す。
const listed = {
	iconPath: "assets/icon.png",
	icon: "./assets/icon.png",
	mcpServers: "./.mcp.json",
};
writeClaudePlugin(
	distributionDir,
	parseAllowedUrl(buildConfigFrom({}).url),
	manifest.version,
	listed,
);
// npmのpackageはCodexも読む。Codexは`.codex-plugin/plugin.json`を先に読み、指定が無いと`.mcp.json`を既定で読むため、
// 空のMCP serverのfileを指させる。CodexのMCP serverは`harnessforce login`が`config.toml`へ書く。
const outDir = join(pluginDir, "dist/npm");
writeClaudePlugin(outDir, connectionUrl(), manifest.version, {
	iconPath: ".claude-plugin/icon.png",
});
writeManifest(outDir, ".codex-plugin", manifest.version);
cpSync(join(pluginDir, "codex"), join(outDir, "codex"), { recursive: true });
// directoryはsource側がpublishするdirectoryを指す設定であり、publishされるpackageには含めない。
const { directory: _directory, ...publishConfig } = manifest.publishConfig;
writeJson(
	join(outDir, "package.json"),
	{
		name: manifest.name,
		version: manifest.version,
		description: manifest.description,
		keywords: manifest.keywords,
		license: manifest.license,
		homepage: manifest.homepage,
		bugs: manifest.bugs,
		repository: manifest.repository,
		publishConfig,
		engines: manifest.engines,
	},
	"\t",
);
