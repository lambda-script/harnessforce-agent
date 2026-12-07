import { describe, expect, it } from "vitest";
import { runCli } from "./support/cli.js";

// correlation.md「Codexのheaders helper」: 前の版の`config.toml`が書いた`--agent codex`は、keychainを読まず常に終了コード3で終わる。
describe("harnessforce otel-headers --agent codex", () => {
	it("exits 3 without printing a key or reading the keychain", async () => {
		const r = await runCli(["otel-headers", "--agent", "codex"], {
			env: { HARNESSFORCE_WORKSPACE_ID: "ws1" },
		});
		expect(r.code).toBe(3);
		expect(r.out).toBe("");
		// 前の版が書いた設定で動くCodexの利用者へ、再実行を促す。
		expect(r.err).toContain("harnessforce login");
	});

	it("still rejects an unknown agent", async () => {
		const r = await runCli(["otel-headers", "--agent", "other"]);
		expect(r.code).toBe(1);
		expect(r.out).toBe("");
	});
});
