import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	ChangedMeanwhile,
	readContent,
	writeAllOrNothing,
} from "../../src/shared/staged-write.js";

// client-collection-control.md「loginが聞くこと、書くもの」: 1つでも書けなければ、どれも書かない。

describe("writeAllOrNothing", () => {
	it("writes every file", async () => {
		const dir = tempDir("hf-staged-");
		const a = join(dir, "a.json");
		const b = join(dir, "sub", "b.toml");
		await writeAllOrNothing([
			{ path: a, content: "a\n", mode: 0o600 },
			{ path: b, content: "b\n", mode: 0o600 },
		]);
		expect(readFileSync(a, "utf8")).toBe("a\n");
		expect(readFileSync(b, "utf8")).toBe("b\n");
	});

	it("restores the files it replaced when a later replacement fails, and leaves no temporary file", async () => {
		const dir = tempDir("hf-staged-");
		const a = join(dir, "a.json");
		writeFileSync(a, "before\n");
		// 中身のあるdirectoryへは置き換えられない。
		const b = join(dir, "b");
		mkdirSync(b);
		writeFileSync(join(b, "keep"), "");
		await expect(
			writeAllOrNothing([
				{ path: a, content: "after\n", mode: 0o600 },
				{ path: b, content: "b\n", mode: 0o600 },
			]),
		).rejects.toThrow();
		expect(readFileSync(a, "utf8")).toBe("before\n");
		expect(readdirSync(dir).sort()).toEqual(["a.json", "b"]);
	});

	it("writes nothing when a file changed after its content was read", async () => {
		const dir = tempDir("hf-staged-");
		const a = join(dir, "a.json");
		const b = join(dir, "b.json");
		writeFileSync(a, "read\n");
		const readA = await readContent(a);
		const readB = await readContent(b);
		expect(readB).toBeNull();
		// 他のprocessが書き換えた。
		writeFileSync(a, "changed by another process\n");
		await expect(
			writeAllOrNothing([
				{ path: b, content: "b\n", mode: 0o600, readContent: readB },
				{ path: a, content: "a\n", mode: 0o600, readContent: readA },
			]),
		).rejects.toBeInstanceOf(ChangedMeanwhile);
		expect(readFileSync(a, "utf8")).toBe("changed by another process\n");
		expect(existsSync(b)).toBe(false);
	});
});
