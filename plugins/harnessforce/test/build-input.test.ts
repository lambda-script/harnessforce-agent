import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const buildScript = fileURLToPath(new URL("../build.mjs", import.meta.url));
function buildWith(input: Record<string, string>) {
	return spawnSync(process.execPath, [buildScript], {
		env: { PATH: process.env.PATH ?? "", ...input },
		encoding: "utf8",
	});
}

describe("plugin build input", () => {
	// 与えた値が許可されない形なら、既定値へ黙って戻さず失敗する。
	it.each([[{ HARNESSFORCE_BUILD_URL: "http://app.example.test" }]])(
		"fails with a disallowed HARNESSFORCE_BUILD_URL: %j",
		(input) => {
			const result = buildWith(input);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain("HARNESSFORCE_BUILD_URL");
		},
	);
});
