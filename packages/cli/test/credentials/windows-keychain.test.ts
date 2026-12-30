import { spawn } from "node:child_process";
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

// issue #385の計測用。原因が分かったら消す。runCommandと同じ起動を、区間ごとの時刻を残しながら行う。
const stamp = (name: string) =>
	`[Console]::Error.WriteLine('@${name} ' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())`;
let diagCount = 0;
let diagLast = Date.now();
const diagRun: RunCommand = (file, args, options) =>
	new Promise((resolve, reject) => {
		const at = args.indexOf("-EncodedCommand") + 1;
		const script = encodedScript(args)
			.replace("$Dll = ", `${stamp("script")}\n$Dll = `)
			.replace("CreateType()\n", `CreateType()\n${stamp("types")}\n`)
			.replace(/exit 0\n$/, `${stamp("done")}\nexit 0\n`);
		const n = diagCount++;
		const spawned = Date.now();
		const marks = [`gap=${spawned - diagLast}`];
		const mark = (name: string) =>
			marks.push(`${name}=${Date.now() - spawned}`);
		// 親のevent loopが止まると上限の判定がずれるので、最大の遅れも残す。
		let tick = spawned;
		let lag = 0;
		const beat = setInterval(() => {
			lag = Math.max(lag, Date.now() - tick - 50);
			tick = Date.now();
		}, 50);
		const child = spawn(
			file,
			args.map((arg, i) =>
				i === at ? Buffer.from(script, "utf16le").toString("base64") : arg,
			),
			{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
		);
		mark("spawnReturned");
		const stdout: Buffer[] = [];
		let stderr = "";
		child.on("spawn", () => mark("spawnEvent"));
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("exit", () => mark("exit"));
		child.on("error", reject);
		const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
		child.on("close", (code) => {
			clearTimeout(timer);
			clearInterval(beat);
			mark("close");
			for (const m of stderr.matchAll(/@(\w+) (\d+)/g))
				marks.push(`ps.${m[1]}=${Number(m[2]) - spawned}`);
			diagLast = Date.now();
			console.log(`DIAG #${n} lag=${lag} code=${code} ${marks.join(" ")}`);
			if (code === null) return reject(new Error("diag timed out"));
			resolve({ code, stdout: Buffer.concat(stdout), stderr });
		});
		child.stdin.on("error", () => {});
		child.stdin.end(options.input ?? "");
	});

// この端末のCredential Managerで、前の版が書いた項目と往復する。Windowsでだけ動かす。
const legacy = loadLegacyKeyring();

describe.runIf(process.platform === "win32" && legacy !== undefined)(
	"Credential Manager shared with the previous version",
	() => {
		const store = createWindowsStore({
			powershell: async () => powershellPath(process.env),
			run: diagRun,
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
