import { readFileSync } from "node:fs";
import { nodeEnginesRange } from "@harnessforce/agent-core/node-security";
import { describe, expect, it } from "vitest";

describe("engines", () => {
	// correlation.md「実行環境」: hookは18以上で動いて警告を出すが、CLIが許すのは修正済みの系統だけで、範囲は一覧から導く。
	it("allows only the patched Node.js lines listed in agent-core", () => {
		const { engines } = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		);
		expect(engines).toEqual({ node: nodeEnginesRange() });
	});
});
