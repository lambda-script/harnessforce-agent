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

// issue #241: テレメトリの収集を核にし、それ以外を個別のopt-inにする。hookだけを持つpluginに分け、skill（diagramは外部の
// iconのsiteへ問い合わせる）、command、MCP serverを入れずに、送信先をHarnessforceのingestだけにする。
// hookは`harnessforce`のpluginのbuildの出力をそのまま写し、2つのpluginのhookの振る舞いを同じにする。

const pluginDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(pluginDir, "../..");
// `harnessforce`のpluginのbuildの出力。turboの`^build`で先にbuildされる（package.jsonのdevDependencies）。
const hooksPluginDir = join(repoRoot, "plugins/harnessforce/dist/npm");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value, indent = 2) =>
	writeFileSync(path, `${JSON.stringify(value, null, indent)}\n`);

/**
 * pluginの本体を`plugin`に書く。changesetsが上げるのはpackage.jsonのversionだけであるため、manifestの版をそれに合わせる
 * （client-collection-control.md「Claude Codeのplugin」: Claude Codeは算出した版が同じなら入れ替えない）。
 * hookが起動するscriptは、`harnessforce`のpluginと同じ版で埋め込まれたものである。
 */
function writePlugin(plugin, version) {
	rmSync(plugin, { recursive: true, force: true });
	mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
	writeJson(join(plugin, ".claude-plugin/plugin.json"), {
		...readJson(join(pluginDir, ".claude-plugin/plugin.json")),
		version,
	});
	const hooksVersion = readJson(join(hooksPluginDir, "package.json")).version;
	if (hooksVersion !== version)
		throw new Error(
			`plugins/harnessforce was built at ${hooksVersion}, not ${version}; build it again`,
		);
	for (const dir of ["hooks", "scripts"])
		cpSync(join(hooksPluginDir, dir), join(plugin, dir), { recursive: true });
	copyFileSync(join(repoRoot, "LICENSE"), join(plugin, "LICENSE"));
}

const manifest = readJson(join(pluginDir, "package.json"));
const outDir = join(pluginDir, "dist/npm");
writePlugin(outDir, manifest.version);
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
