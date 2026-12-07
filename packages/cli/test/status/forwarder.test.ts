import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareMaterial } from "../../src/forward/store.js";
import { forwarderLine } from "../../src/status/forwarder.js";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function makeHome(config: Record<string, unknown>): string {
	const home = mkdtempSync(
		join(process.env.TMPDIR ?? process.cwd(), "hf-status-fwd-"),
	);
	roots.push(home);
	mkdirSync(join(home, ".harnessforce"));
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		JSON.stringify(config),
	);
	return home;
}

const codexOn = {
	ingest_endpoint: "https://ingest.example.test",
	agents: ["codex"],
	forward_port: 14999,
};

describe("the forwarder line of harnessforce status", () => {
	it("shows nothing on a device that does not use Codex", async () => {
		const home = makeHome({ ...codexOn, agents: ["claude-code"] });
		expect(await forwarderLine(home)).toBeUndefined();
	});

	it("tells to log in again when the CA and the token are missing", async () => {
		const home = makeHome(codexOn);
		expect(await forwarderLine(home)).toContain("harnessforce login");
	});

	it("says the forwarder is not running when nothing listens on the port", async () => {
		const home = makeHome(codexOn);
		await prepareMaterial(
			home,
			{ platform: process.platform, env: process.env },
			Date.now(),
		);
		expect(await forwarderLine(home)).toMatch(/not running/);
	});
});
