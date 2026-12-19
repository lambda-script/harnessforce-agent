import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// GitHubのfolderから配るpluginは、buildが接続先によらず書く`dist/distribution`をcommitしたものである
// （scripts/write-distribution.mjs）。turboはtestの前にこのpackageと`harnessforce-mcp`のbuildを実行する。
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

function filesUnder(dir: string): string[] {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(dir, join(entry.parentPath, entry.name)))
		.sort();
}

// Windowsのcheckoutはcommitした改行をCRLFへ変え、bundleはそのmarkdownを`\r\n`のescapeで文字列に埋める。
// hookは埋めた文字列の改行を読む前にLFへ揃える（agent-coreのusing-harnessforce.ts）。
const readText = (path: string) =>
	readFileSync(path, "utf8")
		.replace(/\r\n/g, "\n")
		.replace(/\\r\\n/g, "\\n");

describe.each(["harnessforce", "harnessforce-mcp"])(
	"the committed %s plugin",
	(name) => {
		const committed = join(repoRoot, "distribution", name);
		const built = join(repoRoot, "plugins", name, "dist/distribution");

		it("is the build output; run pnpm build, then node scripts/write-distribution.mjs", () => {
			expect(filesUnder(committed)).toEqual(filesUnder(built));
			for (const file of filesUnder(built))
				expect(readText(join(committed, file)), file).toBe(
					readText(join(built, file)),
				);
		});

		// 公式の一覧は256 KiB以上のfileを人の審査へ回す。
		it("has no file of 256 KiB or more", () => {
			for (const file of filesUnder(committed))
				expect(readFileSync(join(committed, file)).length, file).toBeLessThan(
					256 * 1024,
				);
		});
	},
);
