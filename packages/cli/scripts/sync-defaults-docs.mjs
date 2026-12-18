import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	DEFAULTS_DOCS,
	defaultsOf,
	embedDefaults,
	renderDefaultsTable,
} from "../src/config/defaults-table.ts";
import { PRESETS } from "../src/config/presets.ts";

// 文書の表を、構成の中身から作り直す（`pnpm --filter @harnessforce/cli docs:defaults`）。印の間だけを書き換える。
const root = new URL("../../../", import.meta.url);
const table = renderDefaultsTable(defaultsOf(PRESETS));
for (const doc of DEFAULTS_DOCS) {
	const url = new URL(doc, root);
	const next = embedDefaults(readFileSync(url, "utf8"), table);
	if (next === undefined) throw new Error(`${doc} has no defaults-table marks`);
	writeFileSync(url, next);
	console.log(`updated ${fileURLToPath(url)}`);
}
