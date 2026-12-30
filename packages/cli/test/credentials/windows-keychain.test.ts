import { describe, expect, it } from "vitest";
import { powershellPath } from "../../src/allow/agent-process.js";
import {
	type RunCommand,
	runCommand,
} from "../../src/credentials/os-command.js";
import {
	createWindowsStore,
	powershellArgs,
	windowsTarget,
} from "../../src/credentials/windows-keychain.js";
import { loadLegacyKeyring, testWorkspace } from "./legacy-keyring.js";

const encodedScript = (args: readonly string[]) =>
	Buffer.from(
		args[args.indexOf("-EncodedCommand") + 1] ?? "",
		"base64",
	).toString("utf16le");

describe("Windows Credential Manager through PowerShell", () => {
	it("uses the target name the previous version wrote", () => {
		expect(windowsTarget("ws1:ingest-key")).toBe("ws1:ingest-key.harnessforce");
	});

	it("passes the script as an argument and only the secret on stdin", async () => {
		const calls: { args: readonly string[]; input: string }[] = [];
		const run: RunCommand = async (_file, args, options) => {
			calls.push({ args, input: String(options.input) });
			return { code: 0, stdout: Buffer.alloc(0), stderr: "" };
		};
		const store = createWindowsStore({
			powershell: async () =>
				"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
			run,
		});
		await store.set("ws1:ingest-key", "hf_ik_secret", 1_000);
		const args = calls[0]?.args ?? [];
		// `-Command -`で標準入力からscriptを読ませると、CIのWindows PowerShell 5.1で操作が終わらなかった。
		expect(args.slice(0, 3)).toEqual([
			"-NoProfile",
			"-NonInteractive",
			"-EncodedCommand",
		]);
		expect(args).not.toContain("-");
		expect(encodedScript(args)).toContain("CredWriteW");
		expect(encodedScript(args)).not.toContain("hf_ik_secret");
		expect(encodedScript(args)).not.toContain(
			Buffer.from("hf_ik_secret").toString("base64"),
		);
		expect(Buffer.from(calls[0]?.input ?? "", "base64").toString("utf8")).toBe(
			"hf_ik_secret",
		);
	});

	it("reads a missing item as no key, and other failures as a failure", async () => {
		const exitWith =
			(code: number): RunCommand =>
			async () => ({ code, stdout: Buffer.alloc(0), stderr: "" });
		const storeExiting = (code: number) =>
			createWindowsStore({
				powershell: async () => "ps.exe",
				run: exitWith(code),
			});
		expect(await storeExiting(3).get("ws1:ingest-key", 1_000)).toBeUndefined();
		await expect(
			storeExiting(1).get("ws1:ingest-key", 1_000),
		).rejects.toThrow();
	});

	it("is unavailable without a usable PowerShell", async () => {
		const store = createWindowsStore({
			powershell: async () => undefined,
			run: runCommand,
		});
		await expect(store.get("ws1:ingest-key", 1_000)).rejects.toThrow(
			"PowerShell is unavailable",
		);
	});

	it("does not compile C# on each start", () => {
		// `Add-Type`はPowerShellの起動ごとにcompileし、CIのWindowsで1回の操作が30秒を超えた。
		const script = encodedScript(powershellArgs("get", "ws1:ingest-key"));
		expect(script).toContain("CredReadW");
		expect(script).not.toContain("Add-Type");
	});

	it("reads values after host output on the same line, including empty ones", async () => {
		const line = (text: string) =>
			`>${Buffer.from(text, "utf8").toString("base64")}`;
		const run: RunCommand = async () => ({
			code: 0,
			stdout: Buffer.from(
				`\u001b[?1h\u001b[?1l${line("ws1:api-token.harnessforce")}\r\n${line("")}\r\n${line("ws1:ingest-key.harnessforce")}\r\n${line("hf_ik_é")}\r\n`,
			),
			stderr: "",
		});
		const store = createWindowsStore({ powershell: async () => "ps.exe", run });
		expect(await store.list(1_000)).toEqual([
			{ account: "ws1:api-token", secret: "" },
			{ account: "ws1:ingest-key", secret: "hf_ik_é" },
		]);
		expect(await store.get("ws1:api-token", 1_000)).toBe(
			"ws1:api-token.harnessforce",
		);
	});

	it("calls no cmdlet and turns module autoloading off", () => {
		// 最初のcmdletはmoduleの自動読み込みを起こし、CIのWindowsでは1回の操作ごとに約17秒かかった。
		const script = encodedScript(powershellArgs("set", "ws1:ingest-key"));
		const functions = new Set(
			[...script.matchAll(/function ([A-Za-z]+-[A-Za-z]+)/g)].map(
				(match) => match[1],
			),
		);
		const commands = [
			...script.matchAll(/(?<![\w.$'-])[A-Z][a-z]+-[A-Z][A-Za-z]+\b/g),
		].map((match) => match[0]);
		expect(commands.filter((name) => !functions.has(name))).toEqual([]);
		expect(script).toContain("$PSModuleAutoLoadingPreference = 'None'");
	});

	it("embeds every value as base64", () => {
		const script = encodedScript(powershellArgs("get", "ws1:ingest-key"));
		expect(script).not.toContain("ws1:ingest-key");
	});
});

// 1回の操作を数秒以内に収める。上限を超えたらrunCommandが失敗にする。
const OPERATION_LIMIT_MS = 5_000;

// 起動した直後のWindowsでは、最初のpowershell.exeがscriptの実行と終了に数秒以上かかる。CIの新しいrunner 40台で
// 測ると、最初の操作は最大16秒で2台が5秒を超え、2回目からは1.1秒以内だった（issue #385）。
// 最初の1回は呼び出し側の上限のままにし、2回目からを数秒の上限にする。
const limitAfterFirstStart = (run: RunCommand): RunCommand => {
	let isStarted = false;
	return (file, args, options) => {
		const timeoutMs = isStarted ? OPERATION_LIMIT_MS : options.timeoutMs;
		isStarted = true;
		return run(file, args, { ...options, timeoutMs });
	};
};

describe("the time limit on the real Credential Manager operations", () => {
	it("waits for a cold first start, and keeps the limit for every later one", async () => {
		// 測った中で最も遅い最初の操作。上限がこれより短ければ、runCommandと同じく失敗にする。
		const coldStartMs = 15_936;
		const limits: number[] = [];
		const run = limitAfterFirstStart(async (file, _args, { timeoutMs }) => {
			if (limits.push(timeoutMs) === 1 && timeoutMs < coldStartMs)
				throw new Error(`${file} timed out`);
			return { code: 0, stdout: Buffer.alloc(0), stderr: "" };
		});
		for (let i = 0; i < 3; i++)
			await run("powershell.exe", [], { timeoutMs: 30_000 });
		expect(limits).toEqual([30_000, OPERATION_LIMIT_MS, OPERATION_LIMIT_MS]);
	});
});

// この端末のCredential Managerで、前の版が書いた項目と往復する。Windowsでだけ動かす。
const legacy = loadLegacyKeyring();

describe.runIf(process.platform === "win32" && legacy !== undefined)(
	"Credential Manager shared with the previous version",
	() => {
		const store = createWindowsStore({
			powershell: async () => powershellPath(process.env),
			run: limitAfterFirstStart(runCommand),
		});
		const legacyEntry = (account: string) =>
			new (legacy as NonNullable<typeof legacy>).Entry("harnessforce", account);

		it("reads, lists, replaces and deletes a key the previous version saved", async () => {
			const account = `${testWorkspace()}:ingest-key`;
			legacyEntry(account).setPassword("hf_ik_from_previous_é");
			try {
				expect(await store.get(account, 30_000)).toBe("hf_ik_from_previous_é");
				expect(await store.list(30_000)).toContainEqual({
					account,
					secret: "hf_ik_from_previous_é",
				});
				await store.set(account, "hf_ik_replaced", 30_000);
				expect(legacyEntry(account).getPassword()).toBe("hf_ik_replaced");
				await store.delete(account, 30_000);
				await store.delete(account, 30_000);
				expect(await store.get(account, 30_000)).toBeUndefined();
				expect(legacyEntry(account).getPassword()).toBeNull();
			} finally {
				await store.delete(account, 30_000).catch(() => undefined);
			}
		}, 90_000);

		it("saves a key the previous version can read", async () => {
			const account = `${testWorkspace()}:api-token`;
			try {
				await store.set(account, "hf_at_new", 30_000);
				expect(legacyEntry(account).getPassword()).toBe("hf_at_new");
			} finally {
				await store.delete(account, 30_000).catch(() => undefined);
			}
		}, 30_000);
	},
);
