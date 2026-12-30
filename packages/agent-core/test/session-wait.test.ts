import { existsSync } from "node:fs";
import { join } from "node:path";
import { SessionWaitSchema } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { recordWaits } from "../src/session-wait.js";

const isWait = compileSchema(SessionWaitSchema);
const AT = new Date("2026-09-26T00:00:00Z");
const common = {
	agent: "codex",
	agent_session_id: "s-1",
	occurred_at: "2026-09-26T00:00:00.000Z",
};
const start = (kind: string, extra: object = {}) => ({
	...common,
	kind,
	edge: "start",
	...extra,
});
const end = (kind: string) => ({ ...common, kind, edge: "end" });

function session(root = tempDir("hf-waits-")) {
	const markOf = (kind: string) => join(root, "marks", `s-1.wait-${kind}`);
	const record = (event: string, toolName?: unknown) =>
		recordWaits(event, {
			agent: "codex",
			sessionId: "s-1",
			toolName,
			markOf,
			now: AT,
		});
	return { markOf, record };
}

// correlation.md「agentの待ち」の表。
describe("recordWaits", () => {
	it("starts a permission wait with the tool name and ends it at the next tool result only once", async () => {
		const { record } = session();
		expect(await record("PermissionRequest", "Bash")).toEqual([
			start("permission", { tool_name: "Bash" }),
		]);
		expect(await record("PostToolUse", "Bash")).toEqual([end("permission")]);
		expect(await record("PostToolUse", "Bash")).toEqual([]);
	});

	it.each([
		"PostToolUse",
		"PostToolUseFailure",
		"UserPromptSubmit",
		"SessionEnd",
	])("ends a permission wait at %s", async (event) => {
		const { record } = session();
		await record("PermissionRequest");
		expect(await record(event)).toEqual([end("permission")]);
	});

	it("ends a permission wait and starts a turn wait at Stop", async () => {
		const { record } = session();
		await record("PermissionRequest", "Edit");
		expect(await record("Stop")).toEqual([end("permission"), start("turn")]);
	});

	it.each(["UserPromptSubmit", "SessionEnd"])(
		"ends a turn wait at %s",
		async (event) => {
			const { record } = session();
			await record("Stop");
			expect(await record(event)).toEqual([end("turn")]);
		},
	);

	it("keeps a turn wait through a tool result", async () => {
		const { record } = session();
		await record("Stop");
		expect(await record("PostToolUse")).toEqual([]);
		expect(await record("UserPromptSubmit")).toEqual([end("turn")]);
	});

	it.each([
		"PostToolUse",
		"UserPromptSubmit",
		"SessionEnd",
		"PreToolUse",
		"toString",
		undefined,
	])("sends nothing at %s without an open wait", async (event) => {
		const { record } = session();
		expect(await record(event as string)).toEqual([]);
	});

	it.each([undefined, "", "two words", 1, "x".repeat(257)])(
		"omits a tool name that is not a token (%#)",
		async (toolName) => {
			const { record } = session();
			expect(await record("PermissionRequest", toolName)).toEqual([
				start("permission"),
			]);
		},
	);

	it("builds items the published schema accepts", async () => {
		const { record } = session();
		const items = [
			...(await record("PermissionRequest", "Bash")),
			...(await record("Stop")),
			...(await record("SessionEnd")),
		];
		expect(items).toHaveLength(4);
		expect(items.filter((item) => !isWait(item))).toEqual([]);
	});

	it("starts no wait it cannot mark, because the end would never be sent", async () => {
		const root = tempDir("hf-waits-");
		const { record, markOf } = session(root);
		await record("Stop");
		// markのdirectoryをfileにできない場所（既にあるfileの下）にする。
		const broken = session(markOf("turn"));
		expect(existsSync(markOf("turn"))).toBe(true);
		expect(await broken.record("PermissionRequest", "Bash")).toEqual([]);
		expect(await record("UserPromptSubmit")).toEqual([end("turn")]);
	});
});
