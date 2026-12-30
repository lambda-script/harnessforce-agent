import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "./object.js";

// catch-layers.md「Weekly limit」: 利用枠の消費率は、選んでいない端末は送る。CLIとpluginのhookが同じ`config.json`を読む。
// 送らない指示を読み損ねて送らないよう、読めないfileと真偽値でない値は送らない。
export async function readSendUsageLimits(homeDir: string): Promise<boolean> {
	let settings: unknown;
	try {
		settings = JSON.parse(
			await readFile(join(homeDir, ".harnessforce", "config.json"), "utf8"),
		);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
	if (!isObject(settings)) return false;
	if (!("send_usage_limits" in settings)) return true;
	return settings.send_usage_limits === true;
}
