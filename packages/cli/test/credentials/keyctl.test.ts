import { findCommand } from "@harnessforce/agent-core/process/lookup";
import { describe, expect, it } from "vitest";
import {
	createKeyctlKeyring,
	kernelKeyDescription,
} from "../../src/credentials/keyctl.js";
import {
	type CommandResult,
	type RunCommand,
	runCommand,
} from "../../src/credentials/os-command.js";
import { loadLegacyKeyring, testWorkspace } from "./legacy-keyring.js";

const ok = (stdout = ""): CommandResult => ({
	code: 0,
	stdout: Buffer.from(stdout),
	stderr: "",
});
const noKey: CommandResult = {
	code: 1,
	stdout: Buffer.alloc(0),
	stderr: "keyctl_search: Required key not available\n",
};

type Call = { args: readonly string[]; input?: string | Buffer };

// keyctlの代わり。説明ごとに値を持ち、呼ばれた引数を残す。
function fakeKeyctl() {
	const keys = new Map<string, string>();
	const calls: Call[] = [];
	const run: RunCommand = async (_file, args, options) => {
		calls.push({ args, ...(options.input ? { input: options.input } : {}) });
		const [op, ...rest] = args;
		if (op === "get_persistent") return ok("100\n");
		if (op === "search") {
			const id = [...keys.keys()].indexOf(rest[2] ?? "");
			return id < 0 ? noKey : ok(`${id + 1}\n`);
		}
		const descriptionOf = (id: string | undefined) =>
			[...keys.keys()][Number(id) - 1] ?? "";
		if (op === "pipe") return ok(keys.get(descriptionOf(rest[0])));
		if (op === "padd") {
			keys.set(rest[1] ?? "", String(options.input));
			return ok(`${[...keys.keys()].indexOf(rest[1] ?? "") + 1}\n`);
		}
		if (op === "invalidate") {
			keys.delete(descriptionOf(rest[0]));
			return ok();
		}
		return ok();
	};
	return { keys, calls, run };
}

describe("kernel keyring through keyctl", () => {
	it("uses the description the previous version wrote", () => {
		expect(kernelKeyDescription("ws1:ingest-key")).toBe(
			"keyring:ws1:ingest-key@harnessforce",
		);
	});

	it("passes the secret on stdin and links it to the persistent keyring", async () => {
		const keyctl = fakeKeyctl();
		const store = createKeyctlKeyring({
			findKeyctl: async () => "/usr/bin/keyctl",
			run: keyctl.run,
		});
		await store.set("ws1:ingest-key", "hf_ik_secret", 1_000);
		expect(await store.get("ws1:ingest-key", 1_000)).toBe("hf_ik_secret");
		expect(await store.get("ws2:ingest-key", 1_000)).toBeUndefined();
		for (const call of keyctl.calls)
			expect(call.args.join(" ")).not.toContain("hf_ik_secret");
		expect(keyctl.calls).toContainEqual({
			args: ["padd", "user", "keyring:ws1:ingest-key@harnessforce", "@s"],
			input: "hf_ik_secret",
		});
		expect(keyctl.calls).toContainEqual({ args: ["link", "1", "100"] });
		await store.delete("ws1:ingest-key", 1_000);
		await store.delete("ws1:ingest-key", 1_000);
		expect(await store.get("ws1:ingest-key", 1_000)).toBeUndefined();
	});

	it("fails every operation when keyctl is not installed", async () => {
		const store = createKeyctlKeyring({
			findKeyctl: async () => undefined,
			run: fakeKeyctl().run,
		});
		expect(await store.isCommandMissing()).toBe(true);
		await expect(store.get("ws1:ingest-key", 1_000)).rejects.toThrow(
			"keyctl is not installed",
		);
	});

	it("fails a read that keyctl cannot perform, instead of reporting no key", async () => {
		const store = createKeyctlKeyring({
			findKeyctl: async () => "/usr/bin/keyctl",
			run: async () => ({
				code: 1,
				stdout: Buffer.alloc(0),
				stderr: "keyctl_search: Operation not permitted\n",
			}),
		});
		await expect(store.get("ws1:ingest-key", 1_000)).rejects.toThrow(
			"Operation not permitted",
		);
	});
});

// 前の版が書いた項目を、この端末の実際のkernelのkeyringで読み書きする。keyctlと前の版の`@napi-rs/keyring`がある
// Linuxでだけ動かす。
const keyctlPath =
	process.platform === "linux"
		? await findCommand("keyctl", {
				platform: "linux",
				env: process.env,
				bases: [process.cwd()],
			})
		: undefined;
const legacy = loadLegacyKeyring();
// 前の版のlibrary自身がkernelのkeyringへ書けない環境（sessionのkeyringに書く権限が無いcontainer）では比べられない。
const canLegacyWrite = (() => {
	if (keyctlPath === undefined || legacy === undefined) return false;
	const entry = new legacy.Entry("harnessforce", `${testWorkspace()}:probe`, {
		linux: { store: "keyutils" },
	});
	try {
		entry.setPassword("probe");
		entry.deleteCredential();
		return true;
	} catch {
		return false;
	}
})();

describe.runIf(canLegacyWrite)(
	"kernel keyring shared with the previous version",
	() => {
		const store = createKeyctlKeyring({
			findKeyctl: async () => keyctlPath,
			run: runCommand,
		});
		const legacyEntry = (account: string) =>
			new (legacy as NonNullable<typeof legacy>).Entry(
				"harnessforce",
				account,
				{
					linux: { store: "keyutils" },
				},
			);

		it("reads, replaces and deletes a key the previous version saved", async () => {
			const account = `${testWorkspace()}:ingest-key`;
			legacyEntry(account).setPassword("hf_ik_from_previous_é");
			try {
				expect(await store.get(account, 5_000)).toBe("hf_ik_from_previous_é");
				await store.set(account, "hf_ik_replaced", 5_000);
				expect(legacyEntry(account).getPassword()).toBe("hf_ik_replaced");
				await store.delete(account, 5_000);
				expect(await store.get(account, 5_000)).toBeUndefined();
				expect(legacyEntry(account).getPassword()).toBeNull();
			} finally {
				await store.delete(account, 5_000).catch(() => undefined);
			}
		});

		it("saves a key the previous version can read", async () => {
			const account = `${testWorkspace()}:api-token`;
			try {
				await store.set(account, "hf_at_new", 5_000);
				expect(legacyEntry(account).getPassword()).toBe("hf_at_new");
			} finally {
				await store.delete(account, 5_000).catch(() => undefined);
			}
		});
	},
);
