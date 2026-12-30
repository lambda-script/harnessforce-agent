import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	parseClientUpdateHeader,
	pluginUpdateStep,
	updateLine,
} from "@harnessforce/agent-core/client-update";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { EXIT_KEY_MISSING } from "../../src/allow/command.js";
import { MINIMUM_PLUGIN_VERSION } from "../../src/shared/plugin-minimum.js";
import { isOlder } from "../../src/status/agent-versions.js";
import { runCli } from "../support/cli.js";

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

	// 版を渡さないplugin（0.9.0まで）のhookは、keyを`HARNESSFORCE_NO_MIGRATE`付きの`harnessforce otel-headers`で得る。
	// その後に利用者が打つCLIのcommandが、pluginの更新を名指しする。
	it("names the plugin update after a hook that passes no version asked for the key", async () => {
		const homeDir = tempDir("hf-combination-");
		await runCli(["otel-headers"], {
			homeDir,
			env: { HARNESSFORCE_NO_MIGRATE: "1" },
		});
		const result = await runCli(["config", "get", "plugin-auto-update"], {
			homeDir,
		});
		expect(result.err).toContain(
			`The Harnessforce plugin is older than ${MINIMUM_PLUGIN_VERSION}, the oldest version this CLI supports. Update it: \`claude plugin update harnessforce@harnessforce-agent\``,
		);
	});

	// Claude Codeの`otelHeadersHelper`（`HARNESSFORCE_NO_MIGRATE`を付けない）と、版を渡す新しいhookは名指ししない。
	it("does not name it for Claude Code's helper or a hook that passes its version", async () => {
		const homeDir = tempDir("hf-combination-");
		await runCli(["otel-headers"], { homeDir, env: {} });
		await runCli(["otel-headers"], {
			homeDir,
			env: {
				HARNESSFORCE_NO_MIGRATE: "1",
				HARNESSFORCE_PLUGIN_VERSION: NEXT_PLUGIN,
			},
		});
		const result = await runCli(["config", "get", "plugin-auto-update"], {
			homeDir,
		});
		expect(result.err).not.toContain("Harnessforce plugin");
	});

	// 古いhookはkeyを`harnessforce otel-headers`から得る。新しいCLIもこのcommandを持ち続ける。
	it("keeps otel-headers for the old hook, and gives no key without a login", async () => {
		const result = await runCli(["otel-headers"], {
			homeDir: tempDir("hf-combination-"),
			env: { HARNESSFORCE_NO_MIGRATE: "1" },
		});
		expect(result.code).toBe(EXIT_KEY_MISSING);
		expect(result.out).toBe("");
	});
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
				pluginUpdateStep("1.2.3", true),
			),
		).toBe(
			"This Harnessforce plugin version stops sending on 2027-01-01 (00:00 UTC). Update it: `harnessforce login --plugin-version 1.2.3`",
		));
});
