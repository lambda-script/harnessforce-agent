import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "@harnessforce/test-support/temp-dir";

// docs/specs/release-checks.md「stagingでの動作確認」: npmへpublishするものと同じtarballを作り、一時のdirectoryへ導入する。

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));

function pack(directory: string): string {
	const destination = tempDir("hf-release-pack-");
	execFileSync("pnpm", ["pack", "--pack-destination", destination], {
		cwd: join(ROOT, directory),
		stdio: "ignore",
	});
	const [tarball] = readdirSync(destination);
	if (tarball === undefined) throw new Error(`no tarball for ${directory}`);
	return join(destination, tarball);
}

export type PackedRelease = { cliBin: string; pluginDir: string };

export function installPackedRelease(): PackedRelease {
	const prefix = tempDir("hf-release-cli-");
	execFileSync(
		"npm",
		[
			"install",
			"--prefix",
			prefix,
			"--no-audit",
			"--no-fund",
			"--ignore-scripts",
			pack("packages/semconv"),
			pack("packages/cli"),
		],
		{ stdio: "ignore" },
	);
	const plugin = tempDir("hf-release-plugin-");
	execFileSync("tar", ["-xzf", pack("plugins/harnessforce"), "-C", plugin]);
	return {
		cliBin: join(
			prefix,
			"node_modules",
			"@harnessforce",
			"cli",
			"dist",
			"bin.js",
		),
		pluginDir: join(plugin, "package"),
	};
}
