import { mkdirSync, writeFileSync } from "node:fs";
// buildのNode.js（.node-version）は型を除いてtsのsourceを読める。CLIが使う構成の中身そのものから表を作る。
import { defaultsJson, defaultsOf } from "../src/config/defaults-table.ts";
import { PRESETS } from "../src/config/presets.ts";

// npm packageに既定値の表を入れ、公開ページの文書がこのfileと照合できるようにする。
const dist = new URL("../dist/", import.meta.url);
mkdirSync(dist, { recursive: true });
writeFileSync(
	new URL("config-defaults.json", dist),
	defaultsJson(defaultsOf(PRESETS)),
);
