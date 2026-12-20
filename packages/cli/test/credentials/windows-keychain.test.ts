import { describe, expect, it } from "vitest";
import { powershellPath } from "../../src/allow/agent-process.js";
import {
	type RunCommand,
	runCommand,
} from "../../src/credentials/os-command.js";
import {
	createWindowsStore,
	POWERSHELL_ARGS,
	powershellInput,
	windowsTarget,
} from "../../src/credentials/windows-keychain.js";
import { loadLegacyKeyring, testWorkspace } from "./legacy-keyring.js";

describe("Windows Credential Manager through PowerShell", () => {
	it("uses the target name the previous version wrote", () => {
		expect(windowsTarget("ws1:ingest-key")).toBe("ws1:ingest-key.harnessforce");
	});

	it("passes the script and the secret on stdin, not as arguments", async () => {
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
		expect(calls[0]?.args).toEqual(POWERSHELL_ARGS);
		expect(calls[0]?.args.join(" ")).not.toContain("hf_ik_secret");
		// 1行で評価させる。PowerShellは`-Command -`の標準入力を行ごとに実行する。
		expect(calls[0]?.input.trimEnd().split("\n")).toHaveLength(1);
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

	it("embeds every value as base64", () => {
		const input = powershellInput("set", "ws1:ingest-key", "hf_ik_secret");
		expect(input).not.toContain("hf_ik_secret");
		expect(input).not.toContain("ws1:ingest-key");
	});
});

// この端末のCredential Managerで、前の版が書いた項目と往復する。Windowsでだけ動かす。
const legacy = loadLegacyKeyring();

describe.runIf(process.platform === "win32" && legacy !== undefined)(
	"Credential Manager shared with the previous version",
	() => {
		const store = createWindowsStore({
			powershell: async () => powershellPath(process.env),
			run: runCommand,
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
		}, 120_000);

		it("saves a key the previous version can read", async () => {
			const account = `${testWorkspace()}:api-token`;
			try {
				await store.set(account, "hf_at_new", 30_000);
				expect(legacyEntry(account).getPassword()).toBe("hf_at_new");
			} finally {
				await store.delete(account, 30_000).catch(() => undefined);
			}
		}, 60_000);
	},
);
