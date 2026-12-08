import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import {
	isLoginCommandHead,
	pointFixedCliAt,
} from "@harnessforce/agent-core/cli-location";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it, vi } from "vitest";
import { unknownCommand } from "../../src/help.js";
import { INSIGHTS_MESSAGES } from "../../src/insights/messages.js";
import { CONFIG_MESSAGES } from "../../src/shared/messages.js";
import {
	fakeBrowser,
	makeHome,
	runLogin,
	startCredentialsServer,
} from "../login/harness.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import {
	isSettingsLocation,
	type LedgerRow,
	readLedger,
	rowKey,
	type WrittenCommand,
	writtenCommands,
} from "./ledger.js";

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

// correlation.md「端末に残るcommand」: CLIのtestが台帳について検査すること。今のpluginが起動するcommandの照合は
// tests/command-ledger.test.ts、mainの行が残ることの照合はscripts/check-command-ledger.mjsが行う。
const ledger = readLedger();
const active = ledger.filter((row) => row.status === "active");
const retired = ledger.filter(
	(row): row is Extract<LedgerRow, { status: "retired" }> =>
		row.status === "retired",
);
const activeKeys = new Set(active.map(rowKey));

const SETTINGS_FILE = "claude-code-user-settings";
const CODEX_FILE = "codex-config";
const LINUX = { platform: "linux" as const, env: {} };

// `harnessforce login`を実際に動かし、端末の設定へ書いたcommandを読む。
async function loginAndRead(home: ReturnType<typeof makeHome>) {
	const server = await startCredentialsServer();
	const result = await runLogin([], {
		homeDir: home.home,
		defaultUrl: server.base,
		openBrowser: fakeBrowser().open,
	});
	return { result, written: readWritten(home.home) };
}

function readWritten(homeDir: string): WrittenCommand[] {
	const isOurHead = (head: string) =>
		isLoginCommandHead(head, { ...LINUX, homeDir });
	const settingsPath = join(homeDir, ".claude/settings.json");
	const codexPath = join(homeDir, ".codex/config.toml");
	return [
		...(existsSync(settingsPath)
			? writtenCommands(
					SETTINGS_FILE,
					JSON.parse(readFileSync(settingsPath, "utf8")),
					isOurHead,
				)
			: []),
		...(existsSync(codexPath)
			? writtenCommands(
					CODEX_FILE,
					parse(readFileSync(codexPath, "utf8")),
					isOurHead,
				)
			: []),
	];
}

// Claude Codeのuser settingsとCodexの`config.toml`の両方から読めたか。片方を読めなければ、その側の照合が空のまま通る。
function expectBothFiles(written: readonly WrittenCommand[]) {
	const files = new Set(written.map(({ location }) => location.split(":")[0]));
	expect(files).toEqual(new Set([SETTINGS_FILE, CODEX_FILE]));
}

// 端末の設定もkeychainもHarnessforceも空の状態で台帳のcommandを起動する。送信はすべて失敗させる。
function runOffline(command: string) {
	const home = tempDir("hf-ledger-home-");
	return runCli(command.split(" ").slice(1), {
		homeDir: home,
		managedDir: join(home, "managed"),
		hookTmpDir: join(home, "tmp"),
		cwd: home,
		keychain: fakeKeychain().keychain,
		fetch: async () => {
			throw new Error("offline");
		},
	});
}

// 未知のsubcommandやoption、余分な引数として拒否したときの表示。
const REJECTIONS = [
	/unknown (command|option|hook event) "/,
	/unexpected argument "/,
	CONFIG_MESSAGES.usage,
	INSIGHTS_MESSAGES.usage,
];
const isRejected = (err: string) =>
	REJECTIONS.some((rejection) =>
		typeof rejection === "string"
			? err.includes(rejection)
			: rejection.test(err),
	);

describe("the command ledger", () => {
	it("holds each command and location once, with the fields its status needs", () => {
		expect(new Set(ledger.map(rowKey)).size).toBe(ledger.length);
		for (const row of ledger)
			expect(row.versions.package, rowKey(row)).toBe(
				isSettingsLocation(row.location)
					? "@harnessforce/cli"
					: "@harnessforce/claude-code-plugin",
			);
		for (const row of retired) {
			expect(row.versions.last, rowKey(row)).toMatch(/^\d+\.\d+\.\d+$/);
			expect(row.retiredIn, rowKey(row)).toMatch(/^\d+\.\d+\.\d+$/);
			expect(row.afterRetirement.behavior, rowKey(row)).not.toBe("");
			if (isSettingsLocation(row.location))
				expect(row.migration, rowKey(row)).toEqual(expect.any(String));
			else expect(row.migration, rowKey(row)).toBeNull();
		}
	});

	describe("has an active row for", () => {
		it("each command harnessforce login writes by name", async () => {
			const { result, written } = await loginAndRead(makeHome());
			expect(result.code).toBe(0);
			expectBothFiles(written);
			for (const command of written)
				expect(activeKeys, rowKey(command)).toContain(rowKey(command));
		});

		it.skipIf(process.platform === "win32")(
			"each command harnessforce login writes with the fixed location of the CLI",
			async () => {
				const home = makeHome();
				const entry = join(home.home, "node-22.23.5", "bin.js");
				mkdirSync(dirname(entry));
				writeFileSync(entry, "");
				await pointFixedCliAt(entry, { ...LINUX, homeDir: home.home });
				const { result, written } = await loginAndRead(home);
				expect(result.code).toBe(0);
				expectBothFiles(written);
				for (const command of written)
					expect(activeKeys, rowKey(command)).toContain(rowKey(command));
			},
		);
	});

	it.each(active)(
		"does not reject $command ($location) as unknown",
		async ({ command }) => {
			const { err } = await runOffline(command);
			expect(isRejected(err), err).toBe(false);
		},
	);

	it.each(retired)(
		"runs the retired $command ($location) as the ledger says",
		async (row) => {
			const { code, out, err } = await runOffline(row.command);
			const after = row.afterRetirement;
			if (after.cli === "kept") {
				expect({ code, out }).toEqual({
					code: after.exitCode,
					out: after.stdout,
				});
				return;
			}
			const word = row.command.split(" ")[1] as string;
			expect(code).not.toBe(0);
			expect(err).toBe(unknownCommand(word));
		},
	);

	// 設定に置いた退役のcommandは、`harnessforce login`の移行で設定から無くなる。
	it.each(retired.filter((row) => isSettingsLocation(row.location)))(
		"removes the retired $command from $location on harnessforce login",
		async (row) => {
			const home = makeHome();
			placeAsWritten(row, home.home);
			const { result, written } = await loginAndRead(home);
			expect(result.code).toBe(0);
			expect(written.map(rowKey)).not.toContain(rowKey(row));
		},
	);
});

// 退役の行のcommandを、それを書いたCLIの版と同じ形で端末に置く。設定の行を退役させたら、ここに置き方を加える。
const PLACERS: Record<string, (command: string, homeDir: string) => void> = {
	// CLIの0.1系の`harnessforce usage-limits on`は、元のstatusLineの`command`だけを置き換え、元の値を同意の印に記録した。
	[`${SETTINGS_FILE}:statusLine.command`]: (command, homeDir) => {
		const original = { type: "command", command: "node ~/hud.js", padding: 0 };
		mkdirSync(join(homeDir, ".claude"));
		writeFileSync(
			join(homeDir, ".claude/settings.json"),
			JSON.stringify({ statusLine: { ...original, command } }),
		);
		mkdirSync(join(homeDir, ".harnessforce"));
		writeFileSync(
			join(homeDir, ".harnessforce/usage-limits.json"),
			JSON.stringify({ consented: true, text_version: 1, original }),
		);
	},
	// CLIの0.9.0から0.10.0の`harnessforce login`は、keyを直接Codexへ渡すcommandを`headers_helper`に書いた。
	"codex-config:otel.headers_helper": (command, homeDir) => {
		mkdirSync(join(homeDir, ".codex"));
		writeFileSync(
			join(homeDir, ".codex/config.toml"),
			`[otel]\nheaders_helper = "${command}"\n`,
		);
	},
};

function placeAsWritten(row: LedgerRow, homeDir: string) {
	const place = PLACERS[row.location];
	if (!place) throw new Error(`no fixture places a command at ${row.location}`);
	place(row.command, homeDir);
}
