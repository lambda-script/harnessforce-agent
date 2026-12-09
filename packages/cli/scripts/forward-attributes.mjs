import { writeFileSync } from "node:fs";
// buildのNode.js（.node-version）は型を除いてtsのsourceを読める。転送口が使う一覧そのものを書き出す。
import { FORWARD_ATTRIBUTES } from "../src/forward/attributes.ts";

// client-collection-control.md「転送口が送る属性」: npm packageに一覧を入れ、本体の契約testがこのfileを読む。
writeFileSync(
	new URL("../dist/forward-attributes.json", import.meta.url),
	`${JSON.stringify(FORWARD_ATTRIBUTES, null, "\t")}\n`,
);
