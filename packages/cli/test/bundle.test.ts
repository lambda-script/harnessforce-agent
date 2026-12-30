import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	linkingGuide,
	usingHarnessforceBody,
} from "@harnessforce/agent-core/using-harnessforce";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { defaultsJson, defaultsOf } from "../src/config/defaults-table.js";
import { PRESETS } from "../src/config/presets.js";
import { FORWARD_ATTRIBUTES } from "../src/forward/attributes.js";

// turboはtestの前にこのpackageのbuildを実行する。直接vitestを実行する場合は先に`pnpm build`する。
const packageDir = fileURLToPath(new URL("..", import.meta.url));
const dist = join(packageDir, "dist");
const binSource = () => readFileSync(join(dist, "bin.js"), "utf8");
// 実行時に解決させる依存。利用者が型と共に読む公開packageである。native moduleは持たない
// （correlation.md「CLIの固定の場所」）。
// typeboxはsemconvの依存であり、`harnessforce rules build`がagentの応答をsemconvのschemaで検査する。
const EXTERNALS = ["@harnessforce/semconv", "@sinclair/typebox"];

const importedSpecifiers = (source: string) =>
	[...source.matchAll(/(?:\bfrom|\bimport\s*\()\s*["']([^"']+)["']/g)].map(
		([, specifier]) => specifier as string,
	);

// 利用者のhome directoryとXDG_DATA_HOMEを使わない環境。
const isolatedEnv = (home: string, path: string) => ({
	PATH: path,
	HOME: home,
	USERPROFILE: home,
	LOCALAPPDATA: join(home, "AppData", "Local"),
});

describe("built harnessforce", () => {
	it("ships only the bin bundle, the build input, the defaults table and the forward attributes, without declarations", () =>
		expect(readdirSync(dist, { recursive: true }).sort()).toEqual([
			"bin.js",
			"build-config.json",
			"config-defaults.json",
			"forward-attributes.json",
		]));

	// client-collection-control.md「転送口が送る属性」: 本体の契約testはnpm packageのこのfileを読み、serverが読む属性と照らす。
	it("ships the forward attributes the forwarder uses", () =>
		expect(
			JSON.parse(readFileSync(join(dist, "forward-attributes.json"), "utf8")),
		).toEqual(FORWARD_ATTRIBUTES));

	// 公開ページの文書は、npm packageのこのfileと既定値を照合する。
	it("ships the defaults table the documents embed", () =>
		expect(readFileSync(join(dist, "config-defaults.json"), "utf8")).toBe(
			defaultsJson(defaultsOf(PRESETS)),
		));

	it("runs as an executable with node", () =>
		expect(binSource().startsWith("#!/usr/bin/env node\n")).toBe(true));

	// correlation.md「コマンド名」: `bin`を指定しない`npm exec`は先頭の`bin`を選ぶため、`harnessforce`を先頭に置く。
	it("exposes only harnessforce, because the Hugging Face CLI uses hf", () => {
		const manifest = JSON.parse(
			readFileSync(join(packageDir, "package.json"), "utf8"),
		);
		expect(Object.entries(manifest.bin)).toEqual([
			["harnessforce", "./dist/bin.js"],
		]);
	});

	it("imports only node builtins and the declared externals", () => {
		const packages = importedSpecifiers(binSource()).filter(
			(specifier) => !specifier.startsWith("node:"),
		);
		const names = packages.map((s) => s.split("/").slice(0, 2).join("/"));
		expect(new Set(names)).toEqual(new Set(EXTERNALS));
	});

	// agent-coreはnpmへ公開しないため、公開するtarball（package.jsonとdist）から参照させない。
	it("keeps the private agent-core out of the published package", () => {
		const manifest = JSON.parse(
			readFileSync(join(packageDir, "package.json"), "utf8"),
		);
		for (const field of [
			"dependencies",
			"optionalDependencies",
			"peerDependencies",
		])
			expect(manifest[field] ?? {}).not.toHaveProperty(
				"@harnessforce/agent-core",
			);
		for (const file of readdirSync(dist, { recursive: true }))
			expect(readFileSync(join(dist, String(file)), "utf8")).not.toContain(
				"@harnessforce/agent-core",
			);
	});

	// 依存packageのうち外部に残したものだけを置いた場所で起動し、それ以外をbundleに取り込んだことを確かめる。
	it("prints its version with only the externals installed", () => {
		const installed = join(tempDir("hf-cli-bundle-"), "cli");
		cpSync(dist, join(installed, "dist"), { recursive: true });
		cpSync(join(packageDir, "package.json"), join(installed, "package.json"));
		for (const name of EXTERNALS) {
			const link = join(installed, "node_modules", name);
			mkdirSync(dirname(link), { recursive: true });
			symlinkSync(realpathSync(join(packageDir, "node_modules", name)), link);
		}
		const { version } = JSON.parse(
			readFileSync(join(packageDir, "package.json"), "utf8"),
		);
		// 起動のたびにCLIの固定の場所を書くため、利用者のhome directoryへ書かせない。
		const home = tempDir("hf-cli-bundle-home-");
		expect(
			execFileSync(
				process.execPath,
				[join(installed, "dist/bin.js"), "--version"],
				{ cwd: home, env: isolatedEnv(home, "") },
			).toString(),
		).toBe(`${version}\n`);
		// correlation.md「CLIの固定の場所」: PATHにCLIが無ければ、起動したCLI自身を指す。
		expect(
			JSON.parse(
				readFileSync(
					process.platform === "win32"
						? join(home, "AppData", "Local", "harnessforce", "bin", "cli.json")
						: join(home, ".local", "share", "harnessforce", "bin", "cli.json"),
					"utf8",
				),
			),
			// CLIはfs/promisesのrealpath（OSの解決）を使う。WindowsではrealpathSyncと違い8.3形式の短い名前を長い名前に戻す。
		).toEqual({ entry: realpathSync.native(join(installed, "dist/bin.js")) });
	});

	// correlation.md「using-harnessforce」: buildしたbundleが、実行時にfileを読まずに本文を注入する。
	it("injects the using-harnessforce body from the bundle alone", () => {
		const home = tempDir("hf-cli-hook-home-");
		const out = execFileSync(
			process.execPath,
			[join(dist, "bin.js"), "hook", "session-start"],
			{
				input: JSON.stringify({
					session_id: "s-1",
					cwd: home,
					source: "resume",
				}),
				env: isolatedEnv(home, process.env.PATH ?? ""),
			},
		).toString();
		expect(JSON.parse(out).hookSpecificOutput.additionalContext).toBe(
			`harnessforce agent_session_id: s-1\n\n${usingHarnessforceBody}`,
		);
	});

	// client-collection-control.md「session contextの量」: bundleが埋め込んだ道案内がlinking.mdと同じである。
	it("injects the linking guide of linking.md from the bundle alone for minimal", () => {
		const home = tempDir("hf-cli-hook-home-");
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify({ session_context: "minimal" }),
		);
		const out = execFileSync(
			process.execPath,
			[join(dist, "bin.js"), "hook", "session-start"],
			{
				input: JSON.stringify({
					session_id: "s-1",
					cwd: home,
					source: "resume",
				}),
				env: isolatedEnv(home, process.env.PATH ?? ""),
			},
		).toString();
		expect(JSON.parse(out).hookSpecificOutput.additionalContext).toBe(
			`harnessforce agent_session_id: s-1\n\n${linkingGuide}`,
		);
	});
});
