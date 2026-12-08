import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { updateDeviceSettings } from "../../src/config/device-settings.js";

// 端末の設定は、loginとhookが別のprocessから書く。読んでから書くまでの間に他が書いた値を、古い内容で戻さない。

describe("updating config.json", () => {
	it("computes again from the current content when another process wrote it meanwhile", async () => {
		const home = tempDir("hf-device-");
		const path = join(home, ".harnessforce", "config.json");
		mkdirSync(join(home, ".harnessforce"));
		writeFileSync(path, JSON.stringify({ format_version: 1 }));
		let calls = 0;
		const result = await updateDeviceSettings(home, (current) => {
			calls += 1;
			// 1回目に求めている間に、loginが送信先を書いた。
			if (calls === 1)
				writeFileSync(
					path,
					JSON.stringify({ format_version: 1, workspace_id: "ws-new" }),
				);
			return { ...current, legacy_notices_shown: ["session_start"] };
		});
		expect(result).toBe("ok");
		expect(calls).toBe(2);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			format_version: 1,
			workspace_id: "ws-new",
			legacy_notices_shown: ["session_start"],
		});
	});
});
