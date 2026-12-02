import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keyOf } from "../scripts/check-command-ledger.mjs";
import {
	type Invocation,
	pluginInvocationsByAsset,
} from "../scripts/check-required-cli.mjs";

// correlation.md「端末に残るcommand」: 今のpluginが起動するcommandが、すべて台帳の現役の行にある。
// 逆に、範囲の終わりを持たない現役のpluginの行は、今のpluginが起動するcommandである。台帳の他の検査はpackages/cli/test/command-ledger/にある。
type Row = {
	command: string;
	location: string;
	status: string;
	versions: { last?: string };
};
const rows = (
	JSON.parse(
		readFileSync(
			new URL("../packages/cli/command-ledger.json", import.meta.url),
			"utf8",
		),
	) as { rows: Row[] }
).rows;
// 台帳の行は起動できる形でoptionの値を持つ（`--agent claude_code`）。pluginの起動の一覧はoptionの名前だけを持つため、
// 値を除いて比べる。
const withoutValues = (command: string): string => {
	const tokens = command.split(" ");
	return tokens
		.filter(
			(token, i) =>
				token.startsWith("--") ||
				!tokens.slice(0, i).some((t) => t.startsWith("--")),
		)
		.join(" ");
};
const keyWithoutValues = (row: Row): string =>
	keyOf({ ...row, command: withoutValues(row.command) });
const activeKeys = new Set(
	rows.filter((row) => row.status === "active").map(keyWithoutValues),
);

// 台帳のcommandの書き方。optionだけの起動（`harnessforce --version`）はoptionごとに1行とする。
const ledgerCommands = ({ command, options }: Invocation): string[] =>
	command.length === 0
		? options.map((option) => `harnessforce ${option}`)
		: [`harnessforce ${[...command, ...options].join(" ")}`];

const invocations = Object.entries(pluginInvocationsByAsset()).flatMap(
	([asset, list]) =>
		list
			.flatMap(ledgerCommands)
			.map((command) => keyOf({ command, location: `plugin:${asset}` })),
);

describe("the command ledger", () => {
	it("reads the commands of every plugin asset", () =>
		expect(new Set(invocations.map((key) => key.split(" @ ")[1]))).toEqual(
			new Set(["plugin:hooks", "plugin:commands", "plugin:skills"]),
		));

	it.each(invocations)("has an active row for %s", (key) =>
		expect(activeKeys).toContain(key),
	);

	// 今のpluginが起動をやめた行は、版の範囲の終わりを記して残す。
	it.each(
		rows
			.filter(
				(row) =>
					row.status === "active" &&
					row.location.startsWith("plugin:") &&
					row.versions.last === undefined,
			)
			.map(keyWithoutValues),
	)("closes the range of %s unless the plugin still runs it", (key) =>
		expect(invocations).toContain(key),
	);
});
