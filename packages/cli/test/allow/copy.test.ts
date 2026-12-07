import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	COPY_EXPIRES_AFTER_MS,
	COPY_FORMAT_VERSION,
	COPY_REFRESH_AFTER_MS,
	deleteAllCopies,
	deleteCopy,
	isCopyDueForRefresh,
	isCopyExpired,
	listCopyWorkspaces,
	readCopy,
	writeCopy,
} from "../../src/allow/copy.js";

// client-collection-control.md「許可の正本と同意」「写しの鮮度」: Workspaceごとの許可の写し。

const NOW = Date.parse("2026-12-07T00:00:00Z");
const copiesDir = (home: string) =>
	join(home, ".harnessforce", "allow", "copies");

function writeRaw(home: string, name: string, value: unknown) {
	mkdirSync(copiesDir(home), { recursive: true });
	writeFileSync(join(copiesDir(home), name), JSON.stringify(value));
}

const raw = (overrides: Record<string, unknown> = {}) => ({
	format_version: COPY_FORMAT_VERSION,
	workspace_id: "ws1",
	fetched_at: new Date(NOW).toISOString(),
	repositories: [{ repository: "github.com/acme/web" }],
	...overrides,
});

describe("the allow copy", () => {
	it("reads back what it wrote, with and without the project fields", async () => {
		const home = tempDir("hf-copy-");
		await writeCopy(
			home,
			"ws1",
			[
				{
					repository: "github.com/acme/web",
					projectId: "p1",
					projectKey: "ENG",
				},
				{ repository: "github.com/acme/api" },
			],
			NOW,
		);
		const copy = await readCopy(home, "ws1");
		expect(copy?.workspaceId).toBe("ws1");
		expect(copy?.fetchedAtMs).toBe(NOW);
		expect([...(copy?.repositories ?? [])]).toEqual([
			[
				"github.com/acme/web",
				{
					repository: "github.com/acme/web",
					projectId: "p1",
					projectKey: "ENG",
				},
			],
			["github.com/acme/api", { repository: "github.com/acme/api" }],
		]);
	});

	// 使えない写しは、許可していないものとして扱う（fail-closed）。
	it.each([
		[
			"a newer format version",
			raw({ format_version: COPY_FORMAT_VERSION + 1 }),
		],
		["no format version", raw({ format_version: undefined })],
		["another Workspace's id", raw({ workspace_id: "ws2" })],
		["a fetch time that is not a date", raw({ fetched_at: "yesterday" })],
		["repositories that are not a list", raw({ repositories: {} })],
		[
			"a repository without a name",
			raw({ repositories: [{ project_id: "p" }] }),
		],
		["a value that is not an object", []],
	])("does not use a copy with %s", async (_name, value) => {
		const home = tempDir("hf-copy-");
		writeRaw(home, "ws1.json", value);
		expect(await readCopy(home, "ws1")).toBeUndefined();
	});

	it("does not use a file that is not JSON, or a missing one", async () => {
		const home = tempDir("hf-copy-");
		expect(await readCopy(home, "ws1")).toBeUndefined();
		mkdirSync(copiesDir(home), { recursive: true });
		writeFileSync(join(copiesDir(home), "ws1.json"), "{");
		expect(await readCopy(home, "ws1")).toBeUndefined();
	});

	// Workspaceのidは外から来る値である。fileの名前に使えない形は、directoryの外を指させない。
	it("keeps a Workspace id that is not file-safe inside the copies directory", async () => {
		const home = tempDir("hf-copy-");
		const id = "../../../escape";
		await writeCopy(home, id, [], NOW);
		expect(readdirSync(copiesDir(home))).toEqual([
			expect.stringMatching(/^h-[0-9a-f]{64}\.json$/),
		]);
		expect(existsSync(join(home, "escape.json"))).toBe(false);
		expect((await readCopy(home, id))?.workspaceId).toBe(id);
	});

	it("lists the Workspaces that have a copy, including one in a format it does not know", async () => {
		const home = tempDir("hf-copy-");
		await writeCopy(home, "ws2", [], NOW);
		writeRaw(home, "ws1.json", raw({ format_version: 99 }));
		writeRaw(home, "broken.json", []);
		expect(await listCopyWorkspaces(home)).toEqual(["ws1", "ws2"]);
		expect(await listCopyWorkspaces(tempDir("hf-copy-"))).toEqual([]);
	});

	it("deletes one copy, or all of them", async () => {
		const home = tempDir("hf-copy-");
		await writeCopy(home, "ws1", [], NOW);
		await writeCopy(home, "ws2", [], NOW);
		await deleteCopy(home, "ws1");
		expect(await listCopyWorkspaces(home)).toEqual(["ws2"]);
		await deleteAllCopies(home);
		expect(await listCopyWorkspaces(home)).toEqual([]);
		// 無い写しを消しても失敗しない。
		await deleteCopy(home, "ws1");
		await deleteAllCopies(home);
	});

	it("is due for a refresh after 1 hour and expires after 7 days", () => {
		const copy = {
			workspaceId: "ws1",
			fetchedAtMs: NOW,
			repositories: new Map(),
		};
		expect(COPY_REFRESH_AFTER_MS).toBe(60 * 60 * 1000);
		expect(COPY_EXPIRES_AFTER_MS).toBe(7 * 24 * 60 * 60 * 1000);
		expect(isCopyDueForRefresh(copy, NOW + COPY_REFRESH_AFTER_MS)).toBe(false);
		expect(isCopyDueForRefresh(copy, NOW + COPY_REFRESH_AFTER_MS + 1)).toBe(
			true,
		);
		expect(isCopyExpired(copy, NOW + COPY_EXPIRES_AFTER_MS)).toBe(false);
		expect(isCopyExpired(copy, NOW + COPY_EXPIRES_AFTER_MS + 1)).toBe(true);
		// 端末の時計が戻った場合。
		expect(isCopyExpired(copy, NOW - COPY_EXPIRES_AFTER_MS * 2)).toBe(false);
	});
});
