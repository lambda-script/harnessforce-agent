import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// `pnpm egress:real`の前準備。保存先だけを差し替えたCLIをbuildし、動かすagentの版を出力する（結果と併せて記録するため）。
const CLI_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PLUGIN_HOOKS = fileURLToPath(
	new URL(
		"../../../../../plugins/harnessforce/dist/marketplace/plugins/harnessforce/hooks/hooks.json",
		import.meta.url,
	),
);

const versionOf = (agent: string) =>
	execFileSync(agent, ["--version"], { encoding: "utf8" }).trim();

export default function setup(): void {
	if (!existsSync(PLUGIN_HOOKS))
		throw new Error("The plugin is not built. Run `pnpm build` first");
	execFileSync(
		"pnpm",
		[
			"exec",
			"tsdown",
			"--config",
			"tsdown.egress.config.ts",
			"--log-level",
			"warn",
		],
		{ cwd: CLI_ROOT, stdio: "inherit" },
	);
	// 既定の接続先は使わない（loginは`--url`で手元の受け口を指す）。到達しないURLにして、productionへ向かない形にする。
	writeFileSync(
		`${CLI_ROOT}egress-dist/build-config.json`,
		`${JSON.stringify({ url: "http://127.0.0.1:9", isDefault: false })}\n`,
	);
	process.stdout.write(
		`agents: ${versionOf("claude")}, ${versionOf("codex")}\n`,
	);
}
