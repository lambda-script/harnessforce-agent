import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	parseClientUpdateHeader,
	updateLine,
} from "@harnessforce/agent-core/client-update";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	MINIMUM_PLUGIN_VERSION,
	stalePluginLine,
} from "../../src/shared/plugin-minimum.js";
import { isOlder } from "../../src/status/agent-versions.js";

// client-collection-control.md「版の組み合わせ」の表のうち、pluginとCLIとserverの行を、このrepositoryの値で確かめる。

const root = join(import.meta.dirname, "../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const versionOf = (path: string) =>
	(JSON.parse(read(path)) as { version: string }).version;

const BUMPS = ["patch", "minor", "major"] as const;

// 次のreleaseの版。未適用のchangesetが上げる分を、package.jsonの版へ足す。
function nextVersion(packageName: string, path: string): string {
	const level = readdirSync(join(root, ".changeset"))
		.filter((name) => name.endsWith(".md"))
		.flatMap((name) => {
			const front = read(`.changeset/${name}`).split("---")[1] ?? "";
			const bump = new RegExp(`"${packageName}":\\s*(patch|minor|major)`).exec(
				front,
			)?.[1];
			return bump === undefined ? [] : [BUMPS.indexOf(bump as never)];
		})
		.reduce((max, bump) => Math.max(max, bump), -1);
	const [major = 0, minor = 0, patch = 0] = versionOf(path)
		.split(".")
		.map(Number);
	if (level === 2) return `${major + 1}.0.0`;
	if (level === 1)
		return major === 0 ? `0.${minor + 1}.0` : `${major}.${minor + 1}.0`;
	if (level === 0) return `${major}.${minor}.${patch + 1}`;
	return `${major}.${minor}.${patch}`;
}

const REQUIRED_CLI_VERSION = /REQUIRED_CLI_VERSION = "([^"]+)"/.exec(
	read("plugins/harnessforce/src/required-cli-version.ts"),
)?.[1] as string;
const NEXT_CLI = nextVersion("@harnessforce/cli", "packages/cli/package.json");
const NEXT_PLUGIN = nextVersion(
	"@harnessforce/claude-code-plugin",
	"plugins/harnessforce/package.json",
);
// hookが自身の版をCLIへ渡さない、最後に公開したpluginの版。
const LAST_PLUGIN_WITHOUT_VERSION = "0.9.0";

describe("new plugin × old CLI", () => {
	// pluginが求めるCLIは、同じreleaseまでに公開される。求める版が存在しなければ、setupが全端末で止まる。
	it("needs a CLI that this release publishes or that is already out", () =>
		expect(isOlder(NEXT_CLI, REQUIRED_CLI_VERSION)).toBe(false));

	// 判定を得られないCLIでは送らない。pluginはCLIの判定（`allow`）を呼び、自身の版を渡す。
	it("asks the CLI before sending and passes its own version", () => {
		const hook = read("plugins/harnessforce/src/user-key.ts");
		expect(hook).toContain('"allow"');
		expect(hook).toContain("HARNESSFORCE_PLUGIN_VERSION: pluginVersion");
	});
});

describe("old plugin × new CLI", () => {
	// CLIが受け付けるpluginは、同じreleaseまでに公開される。
	it("accepts the plugin this release publishes", () =>
		expect(isOlder(NEXT_PLUGIN, MINIMUM_PLUGIN_VERSION)).toBe(false));

	it("names the plugin update for the last plugin that passes no version", async () => {
		const homeDir = tempDir("hf-combination-");
		mkdirSync(join(homeDir, ".harnessforce", "allow"), { recursive: true });
		writeFileSync(
			join(homeDir, ".harnessforce", "allow", "plugin-version.json"),
			JSON.stringify({ version: LAST_PLUGIN_WITHOUT_VERSION }),
		);
		expect(await stalePluginLine({ env: {}, homeDir })).toContain(
			"Update it: `claude plugin update harnessforce@harnessforce-agent`",
		);
	});

	// 古いhookはkeyを`harnessforce otel-headers`から得る。新しいCLIもこのcommandを持ち続ける。
	it("keeps otel-headers for the old hook", () =>
		expect(read("packages/cli/src/main.ts")).toContain(
			'command === "otel-headers"',
		));
});

describe("new client × server before the deploy", () => {
	// serverが持たない欄、知らない欄は、無いものとして扱う。
	it("reads an update status with a member it does not know", () =>
		expect(
			parseClientUpdateHeader('status=outdated, latest="1.2.3", channel=beta'),
		).toEqual({ status: "outdated", latest: "1.2.3" }));
});

describe("a machine that turned automatic updates off", () => {
	// 固定した版のまま受け付け、終えるときは先にdeprecatedを出す。固定した端末へは、固定し直すcommandを示す。
	it("names harnessforce login --plugin-version for the deadline", () =>
		expect(
			updateLine(
				"claude-code-plugin",
				{
					status: "deprecated",
					reason: "compatibility",
					deadline: "2027-01-01T00:00:00.000Z",
					latest: "1.2.3",
				},
				true,
			),
		).toBe(
			"This Harnessforce plugin version stops sending on 2027-01-01 (00:00 UTC). Update it: `harnessforce login --plugin-version 1.2.3`",
		));
});
