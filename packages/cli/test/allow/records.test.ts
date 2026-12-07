import { readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { Decision } from "../../src/allow/decide.js";
import {
	pruneRecords,
	readProcessDecision,
	readSessionDecision,
	writeProcessDecision,
	writeSessionDecision,
} from "../../src/allow/records.js";

// client-collection-control.md「hookの送信」「Claude Code」: 最初の判定の記録。

const NOW = Date.parse("2026-12-07T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const SEND: Decision = {
	result: "send",
	workspaceId: "ws1",
	project: { id: "p1", key: "ENG" },
	repository: "github.com/acme/web",
};
const NOT_ASSIGNED: Decision = {
	result: "not_assigned",
	workspaceId: undefined,
	project: undefined,
	repository: "github.com/acme/other",
};
const sessionsDir = (home: string) =>
	join(home, ".harnessforce", "allow", "sessions");

describe("the decision records", () => {
	it.each([
		["a sent session", SEND],
		["a session that is not sent", NOT_ASSIGNED],
	])("reads back %s", async (_name, decision) => {
		const home = tempDir("hf-records-");
		await writeSessionDecision(home, "claude_code", "s-1", decision, NOW);
		expect(await readSessionDecision(home, "claude_code", "s-1")).toEqual(
			decision,
		);
	});

	it("keeps the records of each agent and each session apart", async () => {
		const home = tempDir("hf-records-");
		await writeSessionDecision(home, "claude_code", "s-1", SEND, NOW);
		expect(await readSessionDecision(home, "codex", "s-1")).toBeUndefined();
		expect(
			await readSessionDecision(home, "claude_code", "s-2"),
		).toBeUndefined();
	});

	// session IDは外から来る値である。fileの名前にそのまま使わない。
	it("writes a session ID that is a path under a hashed name", async () => {
		const home = tempDir("hf-records-");
		await writeSessionDecision(home, "codex", "../../escape", SEND, NOW);
		expect(readdirSync(sessionsDir(home))).toEqual([
			expect.stringMatching(/^[0-9a-f]{64}\.json$/),
		]);
		expect(await readSessionDecision(home, "codex", "../../escape")).toEqual(
			SEND,
		);
	});

	it.each([
		["a newer format version", { format_version: 2, result: "send" }],
		["a result it does not know", { format_version: 1, result: "maybe" }],
		["a value that is not an object", ["send"]],
	])("reads a record with %s as no record", async (_name, value) => {
		const home = tempDir("hf-records-");
		await writeSessionDecision(home, "codex", "s-1", SEND, NOW);
		const [name] = readdirSync(sessionsDir(home));
		writeFileSync(
			join(sessionsDir(home), name as string),
			JSON.stringify(value),
		);
		expect(await readSessionDecision(home, "codex", "s-1")).toBeUndefined();
	});

	it("keys the process record by the process id and its start time", async () => {
		const home = tempDir("hf-records-");
		const agentProcess = { pid: 4242, startedAt: "1000" };
		await writeProcessDecision(home, agentProcess, NOT_ASSIGNED, NOW);
		expect(await readProcessDecision(home, agentProcess)).toEqual(NOT_ASSIGNED);
		// 同じ番号が別のprocessに使い回された場合は、記録が無いものとして読む。
		expect(
			await readProcessDecision(home, { pid: 4242, startedAt: "2000" }),
		).toBeUndefined();
	});

	it("removes records older than 30 days and keeps the rest", async () => {
		const home = tempDir("hf-records-");
		await writeSessionDecision(home, "codex", "old", SEND, NOW);
		const [old] = readdirSync(sessionsDir(home));
		const past = new Date(NOW - 31 * DAY_MS);
		utimesSync(join(sessionsDir(home), old as string), past, past);
		await writeSessionDecision(home, "codex", "recent", SEND, NOW);
		const [recent] = readdirSync(sessionsDir(home)).filter(
			(name) => name !== old,
		);
		const lately = new Date(NOW - 29 * DAY_MS);
		utimesSync(join(sessionsDir(home), recent as string), lately, lately);
		await pruneRecords(home, NOW);
		expect(await readSessionDecision(home, "codex", "old")).toBeUndefined();
		expect(await readSessionDecision(home, "codex", "recent")).toEqual(SEND);
		// 記録の無い端末でも失敗しない。
		await pruneRecords(tempDir("hf-records-"), NOW);
	});
});
