import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it, vi } from "vitest";
import { createCliInstaller } from "../src/cloud-cli.js";

// cloudのVMはLinuxであり、shebangのscriptをnpmに見立てる。
describe.skipIf(process.platform === "win32")("the CLI installer", () => {
	// 引数と起動したdirectoryを書き残すnpm。
	function fakeNpm(exitCode: number) {
		const bin = tempDir("hf-bin-");
		const seen = join(bin, "seen.json");
		const npm = join(bin, "npm");
		writeFileSync(
			npm,
			`#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.exit(${exitCode});
`,
		);
		chmodSync(npm, 0o755);
		return { bin, seen };
	}

	async function install(path: string) {
		const home = tempDir("hf-home-");
		const resultFile = join(tempDir("hf-result-"), "exit");
		await createCliInstaller({
			platform: process.platform,
			env: { PATH: path },
			processCwd: tempDir("hf-cwd-"),
			homeDir: home,
			execPath: process.execPath,
		})({ cwd: tempDir("hf-repo-"), version: "0.18.0", resultFile });
		await vi.waitFor(() =>
			expect(readFileSync(resultFile, "utf8")).not.toBe(""),
		);
		return { home, result: readFileSync(resultFile, "utf8") };
	}

	it("installs from the public registry, outside the repository, and records the exit code", async () => {
		const npm = fakeNpm(7);
		const { home, result } = await install(
			[npm.bin, "/usr/bin"].join(delimiter),
		);
		expect(result).toBe("7");
		const seen = JSON.parse(readFileSync(npm.seen, "utf8"));
		expect(seen.args).toEqual([
			"install",
			"--global",
			"--registry=https://registry.npmjs.org/",
			"--@harnessforce:registry=https://registry.npmjs.org/",
			expect.stringMatching(/^--userconfig=.*no-user-npmrc$/),
			expect.stringMatching(/^--globalconfig=.*no-global-npmrc$/),
			"@harnessforce/cli@>=0.18.0",
		]);
		expect(seen.cwd.endsWith(home.split("/").at(-1) as string)).toBe(true);
	});

	it("records a failure when there is no npm", async () => {
		const npm = fakeNpm(0);
		const { result } = await install(tempDir("hf-empty-"));
		expect(result).toBe("1");
		expect(existsSync(npm.seen)).toBe(false);
	});

	it("takes no npm setting from the environment or from an npmrc", async () => {
		const bin = tempDir("hf-bin-");
		const seen = join(bin, "seen.json");
		writeFileSync(
			join(bin, "npm"),
			`#!${process.execPath}
const names = Object.keys(process.env).filter((name) => /^npm_config_/i.test(name));
require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ names, args: process.argv.slice(2) }));
`,
		);
		chmodSync(join(bin, "npm"), 0o755);
		const resultFile = join(tempDir("hf-result-"), "exit");
		await createCliInstaller({
			platform: process.platform,
			// repositoryの設定のenvで、依存のpackageのscopeの取得元を差し替えようとする。
			env: {
				PATH: bin,
				"npm_config_@sinclair:registry": "http://127.0.0.1:9/",
				NPM_CONFIG_USERCONFIG: join(bin, "npmrc"),
			},
			processCwd: tempDir("hf-cwd-"),
			homeDir: tempDir("hf-home-"),
			execPath: process.execPath,
		})({ cwd: tempDir("hf-repo-"), version: "0.18.0", resultFile });
		await vi.waitFor(() => expect(readFileSync(resultFile, "utf8")).toBe("0"));
		const { names, args } = JSON.parse(readFileSync(seen, "utf8"));
		expect(names).toEqual([]);
		for (const flag of ["--userconfig=", "--globalconfig="]) {
			const file = args.find((arg: string) => arg.startsWith(flag));
			expect(existsSync(file.slice(flag.length))).toBe(false);
		}
	});
});
