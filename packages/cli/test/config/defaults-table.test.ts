import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	DEFAULTS_BEGIN,
	DEFAULTS_DOCS,
	DEFAULTS_END,
	defaultsOf,
	embedDefaults,
	renderDefaultsTable,
} from "../../src/config/defaults-table.js";
import { PRESETS } from "../../src/config/presets.js";
import { runCli } from "../support/cli.js";

// 既定値の表は構成の中身（presets.ts）から作る。文書の表と、文書の言い切りが、それと食い違えばここで落ちる。
// 食い違いを直すには`pnpm --filter @harnessforce/cli docs:defaults`で表を作り直す。

const table = defaultsOf(PRESETS);
const rendered = renderDefaultsTable(table);
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
// Windows の checkout は文書を CRLF にするので、表と同じ LF へ揃えて比べる。
const read = (path: string) =>
	readFileSync(join(repositoryRoot, path), "utf8").replaceAll("\r\n", "\n");

const markdownIn = (dir: string): string[] =>
	readdirSync(join(repositoryRoot, dir), {
		recursive: true,
		withFileTypes: true,
	})
		.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
		.map((entry) =>
			join(entry.parentPath, entry.name).slice(repositoryRoot.length),
		);

const docs = [...new Set([...DEFAULTS_DOCS, ...markdownIn("docs")])];

const noFetch = async () => {
	throw new Error("must not fetch");
};
const config = (home: string, ...args: string[]) =>
	runCli(["config", ...args], { homeDir: home, fetch: noFetch });
// `get`は値の後に、注意の行を足すことがある。
const firstLine = (out: string) => out.split("\n")[0];
const shown = (value: boolean | string) =>
	typeof value === "boolean" ? (value ? "on" : "off") : value;

describe("defaults table in the documents", () => {
	it.each(DEFAULTS_DOCS)("%s embeds the generated table", (path) => {
		expect(embedDefaults(read(path), rendered)).toBe(read(path));
	});

	it.each(docs.filter((path) => read(path).includes(DEFAULTS_BEGIN)))(
		"%s keeps a paired mark",
		(path) => {
			expect(read(path).split(DEFAULTS_BEGIN)).toHaveLength(2);
			expect(read(path).split(DEFAULTS_END)).toHaveLength(2);
			expect(embedDefaults(read(path), rendered)).toBe(read(path));
		},
	);

	// 表の外の文で「preset が送る / 送らない」と言い切る箇所が、表の`send-content`と同じ向きであること。
	it.each(docs)(
		"%s says what each preset sends in the direction of the table",
		(path) => {
			const text = read(path).replace(/\s+/g, " ");
			const sendContent = table.rows.find(
				(row) => row.setting === "send-content",
			);
			for (const match of text.matchAll(
				/\b(metadata|team) preset (does not|does)\b(?! \w*(?:turn|ship|keep))/gi,
			)) {
				const name = match[1]?.toLowerCase() as "metadata" | "team";
				const doesSend = match[2]?.toLowerCase() === "does";
				expect(
					doesSend,
					`${path}: "${match[0]}" must match send-content ${name}`,
				).toBe(sendContent?.[name] === true);
			}
		},
	);
});

describe("defaults table against the CLI", () => {
	it("shows the values of a machine with no preset", async () => {
		const home = tempDir("defaults-no-preset");
		for (const row of table.rows) {
			const result = await config(home, "get", row.setting);
			expect(firstLine(result.out), row.setting).toBe(shown(row.noPreset));
		}
	});

	it.each(["metadata", "team"] as const)(
		"shows the values the %s preset writes",
		async (name) => {
			const home = tempDir(`defaults-${name}`);
			expect((await config(home, "preset", name)).code).toBe(0);
			for (const row of table.rows) {
				const result = await config(home, "get", row.setting);
				expect(firstLine(result.out), row.setting).toBe(shown(row[name]));
			}
		},
	);
});
