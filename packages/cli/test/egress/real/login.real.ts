import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import { describe, expect, it } from "vitest";
import { CONTEXT } from "../fixture.js";
import { realDevice } from "./real-device.js";

// client-collection-control.md「loginが聞くこと、書くもの」: 実物のCLIで、loginを繰り返しても、利用者が変えた後にloginしても、
// fileが変わらないこと。

const METADATA = EGRESS_SCENARIOS.find(({ name }) => name === "metadata");
if (!METADATA) throw new Error("the metadata scenario is missing");

const FILES = [
	[".claude", "settings.json"],
	[".codex", "config.toml"],
	[".harnessforce", "config.json"],
] as const;

describe("real harnessforce login", () => {
	it("changes no file on a second login, nor after the user changed the plugin, autoUpdate and the destination", async () => {
		// 新しいhomeで1回目のloginを済ませた端末。
		const device = await realDevice(METADATA);
		const read = () =>
			FILES.map((segments) =>
				readFileSync(join(device.home, ...segments), "utf8"),
			);

		const afterFirst = read();
		await device.login(CONTEXT.workspaceId);
		expect(read()).toEqual(afterFirst);

		const settingsPath = join(device.home, ".claude", "settings.json");
		const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
		settings.enabledPlugins["harnessforce@harnessforce-agent"] = false;
		settings.extraKnownMarketplaces["harnessforce-agent"].autoUpdate = false;
		settings.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
		writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
		const changedByUser = read();

		await device.login(CONTEXT.workspaceId);
		expect(read()).toEqual(changedByUser);
	});
});
