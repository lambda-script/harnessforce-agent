import {
	copyFileSync,
	cpSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAllowedUrl, withoutExtras } from "@harnessforce/agent-core/url";
import { buildConfigFrom } from "@harnessforce/cli/scripts/build-config.mjs";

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

// correlation.md「接続先」: buildし直さずに、環境変数HARNESSFORCE_URL（user settingsのenvを含む）で宛先を上書きできる形にする。
const MCP_URL_OVERRIDE = "${HARNESSFORCE_URL:-";

const mcpJson = (connection) => ({
	mcpServers: {
		harnessforce: {
			type: "http",
			url: `${MCP_URL_OVERRIDE}${withoutExtras(connection)}}/mcp`,
		},
	},
});

const writeJson = (path, value, indent = 2) =>
	writeFileSync(path, `${JSON.stringify(value, null, indent)}\n`);

/**
 * pluginの本体を`plugin`に書く。changesetsが上げるのはpackage.jsonのversionだけであるため、manifestの版をそれに合わせる
 * （client-collection-control.md「Claude Codeのplugin」: Claude Codeは算出した版が同じなら入れ替えない）。
 * Codexは`.codex-plugin/plugin.json`を先に読み、指定が無いと`.mcp.json`を既定で読むため、空のMCP serverのfileを指させる。
 * CodexのMCP serverは`harnessforce login`が`config.toml`へ書く。
 */
function writePlugin(plugin, connection, version) {
	rmSync(plugin, { recursive: true, force: true });
	for (const manifest of [".claude-plugin", ".codex-plugin"]) {
		mkdirSync(join(plugin, manifest), { recursive: true });
		writeJson(join(plugin, manifest, "plugin.json"), {
			...readJson(join(pluginDir, manifest, "plugin.json")),
			version,
		});
	}
	cpSync(join(pluginDir, "codex"), join(plugin, "codex"), { recursive: true });
	writeJson(join(plugin, ".mcp.json"), mcpJson(connection));
	copyFileSync(join(repoRoot, "LICENSE"), join(plugin, "LICENSE"));
}

const manifest = readJson(join(pluginDir, "package.json"));
// GitHubのfolderから配る形（repositoryの`distribution/harnessforce-mcp`）。接続先を与えたbuildでも、既定の接続先で書く。
const distributionDir = join(pluginDir, "dist/distribution");
writePlugin(
	distributionDir,
	parseAllowedUrl(buildConfigFrom({}).url),
	manifest.version,
);
copyFileSync(join(pluginDir, "README.md"), join(distributionDir, "README.md"));
const outDir = join(pluginDir, "dist/npm");
writePlugin(outDir, connectionUrl(), manifest.version);
copyFileSync(join(pluginDir, "README.md"), join(outDir, "README.md"));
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
