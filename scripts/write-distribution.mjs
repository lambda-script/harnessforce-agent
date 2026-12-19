import { cpSync, existsSync, rmSync } from "node:fs";

// GitHubのfolderから配るplugin（`.claude-plugin/marketplace.json`の`git-subdir`のsource）は、buildの出力をcommitしたものである。
// 各pluginのbuildが接続先によらず書く`dist/distribution`を、repositoryの`distribution/<plugin>`へ写す。
// sourceを変えたら`pnpm build`の後にこのscriptを実行し、結果をcommitする。pluginのtestが食い違いを落とす。

const root = new URL("../", import.meta.url);
const DISTRIBUTED_PLUGINS = ["harnessforce", "harnessforce-mcp"];

function writeDistribution() {
	for (const name of DISTRIBUTED_PLUGINS) {
		const from = new URL(`plugins/${name}/dist/distribution/`, root);
		if (!existsSync(from))
			throw new Error(
				`plugins/${name}/dist/distribution is missing; run pnpm build first`,
			);
		const to = new URL(`distribution/${name}/`, root);
		rmSync(to, { recursive: true, force: true });
		cpSync(from, to, { recursive: true });
	}
}

writeDistribution();
