import { isDeepStrictEqual } from "node:util";
import { isObject } from "@harnessforce/agent-core/object";

// client-collection-control.md「loginが聞くこと、書くもの」: 書くfileと鍵と値の差分。`--dry-run`と、書く前の表示に使う。

type Table = Readonly<Record<string, unknown>>;

export type Change =
	| { kind: "added"; path: string; after: unknown }
	| { kind: "changed"; path: string; before: unknown; after: unknown }
	| { kind: "removed"; path: string; before: unknown };

// objectは鍵ごとに辿り、配列と値はまとめて比べる。
function leaves(value: Table, prefix: string, into: Map<string, unknown>) {
	for (const [key, entry] of Object.entries(value)) {
		const path = prefix === "" ? key : `${prefix}.${key}`;
		if (
			isObject(entry) &&
			!(entry instanceof Date) &&
			Object.keys(entry).length > 0
		)
			leaves(entry, path, into);
		else into.set(path, entry);
	}
	return into;
}

export function changesOf(before: Table, after: Table): Change[] {
	const old = leaves(before, "", new Map());
	const next = leaves(after, "", new Map());
	const changes: Change[] = [];
	for (const [path, value] of next) {
		if (!old.has(path)) changes.push({ kind: "added", path, after: value });
		else if (!isDeepStrictEqual(plain(old.get(path)), plain(value)))
			changes.push({
				kind: "changed",
				path,
				before: old.get(path),
				after: value,
			});
	}
	for (const [path, value] of old)
		if (!next.has(path)) changes.push({ kind: "removed", path, before: value });
	return changes.sort((a, b) =>
		a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
	);
}

// parserが返すtableはprototypeを持たない。形だけを比べるため、通常のobjectに揃える。
export function plain(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(plain);
	if (isObject(value) && !(value instanceof Date))
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [key, plain(entry)]),
		);
	return value;
}

const shown = (value: unknown) => JSON.stringify(plain(value));

export function formatChanges(
	label: string,
	changes: readonly Change[],
): string[] {
	if (changes.length === 0) return [];
	return [
		label,
		...changes.map((change) => {
			switch (change.kind) {
				case "added":
					return `  + ${change.path} = ${shown(change.after)}`;
				case "changed":
					return `  ~ ${change.path}: ${shown(change.before)} -> ${shown(change.after)}`;
				case "removed":
					return `  - ${change.path}`;
				default: {
					const unexpected: never = change;
					return unexpected;
				}
			}
		}),
	];
}
