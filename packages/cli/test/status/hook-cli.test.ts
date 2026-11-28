import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pointFixedCliAt } from "@harnessforce/agent-core/cli-location";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createHookCliReader } from "../../src/status/hook-cli.js";

// onboarding.md「harnessforce status」の「hookが使うCLI」: pluginのhookと同じ規則でCLIを探す。
describe.skipIf(process.platform === "win32")("createHookCliReader", () => {
	type Call = { file: string; args: readonly string[] };

	function setup(options: { onPath?: string; fixed?: boolean }) {
		const home = tempDir("hf-hook-cli-");
		const bin = join(home, "bin");
		mkdirSync(bin);
		if (options.onPath !== undefined) {
			writeFileSync(join(bin, "harnessforce"), options.onPath);
			chmodSync(join(bin, "harnessforce"), 0o755);
		}
		const entry = join(home, "node-22.21.1", "bin.js");
		mkdirSync(join(home, "node-22.21.1"));
		writeFileSync(entry, "");
		const context = {
			platform: "linux" as const,
			env: { PATH: bin },
			homeDir: home,
		};
		const calls: Call[] = [];
		const read = createHookCliReader({
			context,
			cwd: home,
			execPath: "/hook/node",
			run: async (file, args) => {
				calls.push({ file, args });
				return "0.8.0\n";
			},
		});
		return { home, bin, entry, context, calls, read };
	}

	it("runs the npm-installed harnessforce on PATH with this process's Node.js", async () => {
		const { bin, calls, read } = setup({ onPath: "#!/usr/bin/env node\n" });

		expect(await read()).toEqual({
			path: join(bin, "harnessforce"),
			version: "0.8.0",
		});
		expect(calls).toEqual([
			{ file: "/hook/node", args: [join(bin, "harnessforce"), "--version"] },
		]);
	});

	it("falls back to the CLI that cli.json points at when PATH has none", async () => {
		const { entry, context, calls, read } = setup({});
		await pointFixedCliAt(entry, context);

		expect(await read()).toEqual({ path: entry, version: "0.8.0" });
		expect(calls).toEqual([{ file: "/hook/node", args: [entry, "--version"] }]);
	});

	it("finds nothing without harnessforce on PATH or in the fixed location", async () => {
		const { calls, read } = setup({});

		expect(await read()).toBeUndefined();
		expect(calls).toEqual([]);
	});

	it("reports an unreadable version as null", async () => {
		const { entry, context } = setup({});
		await pointFixedCliAt(entry, context);
		const read = createHookCliReader({
			context,
			cwd: context.homeDir,
			execPath: "/hook/node",
			run: async () => "",
		});

		expect(await read()).toEqual({ path: entry, version: null });
	});
});
