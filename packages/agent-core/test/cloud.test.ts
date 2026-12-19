import { describe, expect, it } from "vitest";
import {
	cloudIngestBase,
	cloudIngestBaseFor,
	isClaudeCodeCloud,
} from "../src/cloud.js";

describe("the Claude Code cloud session", () => {
	// agent-coverage.md「cloudの動作」: `CLAUDE_CODE_REMOTE`が`true`のときだけcloudの動作に入る。
	it("is a cloud session only when CLAUDE_CODE_REMOTE is true", () => {
		expect(isClaudeCodeCloud({ CLAUDE_CODE_REMOTE: "true" })).toBe(true);
		for (const value of [undefined, "", "1", "TRUE", "false"])
			expect(isClaudeCodeCloud({ CLAUDE_CODE_REMOTE: value })).toBe(false);
	});
});

describe("the ingest of a build for cloud sessions", () => {
	// environments.md「接続先」: productionはapexとingest、stagingは`stg`と`stg-ingest`の1階層のsubdomainである。
	it.each([
		["https://harnessforce.dev", "https://ingest.harnessforce.dev/"],
		["https://stg.harnessforce.dev", "https://stg-ingest.harnessforce.dev/"],
		["https://stg.harnessforce.dev/", "https://stg-ingest.harnessforce.dev/"],
	])("sends a build for %s to %s", (web, ingest) =>
		expect(cloudIngestBaseFor(web)?.href).toBe(ingest),
	);

	// cloudのVMから届かない接続先と、ingestを導けない接続先のbuildは、cloudでは何も送らない。
	it.each([
		"http://localhost:3000",
		"https://app.example.test",
		"https://a.b.harnessforce.dev",
		"not a url",
	])("has no cloud ingest for %s", (web) =>
		expect(cloudIngestBaseFor(web)).toBeUndefined(),
	);
});

describe("the ingest a cloud session sends to", () => {
	const BUILD = new URL("https://ingest.harnessforce.dev");

	it("is the build's ingest when HARNESSFORCE_URL is not set", () => {
		expect(cloudIngestBase({}, BUILD)?.href).toBe(BUILD.href);
		expect(cloudIngestBase({ HARNESSFORCE_URL: "" }, BUILD)?.href).toBe(
			BUILD.href,
		);
	});

	it("is the ingest of the Harnessforce environment HARNESSFORCE_URL names", () =>
		expect(
			cloudIngestBase(
				{ HARNESSFORCE_URL: "https://stg.harnessforce.dev" },
				BUILD,
			)?.href,
		).toBe("https://stg-ingest.harnessforce.dev/"));

	it("is none when HARNESSFORCE_URL names no Harnessforce environment", () =>
		expect(
			cloudIngestBase({ HARNESSFORCE_URL: "https://app.example.test" }, BUILD),
		).toBeUndefined());
});
