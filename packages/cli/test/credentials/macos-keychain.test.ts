import { describe, expect, it } from "vitest";
import {
	createMacosStore,
	SECURITY,
	TRUSTED_COMMENT,
} from "../../src/credentials/macos-keychain.js";
import {
	type CommandResult,
	type RunCommand,
	runCommand,
} from "../../src/credentials/os-command.js";
import { testWorkspace } from "./legacy-keyring.js";

const result = (code: number, stdout = "", stderr = ""): CommandResult => ({
	code,
	stdout: Buffer.from(stdout),
	stderr,
});
const NOT_FOUND = result(
	44,
	"",
	"security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n",
);

type Item = { secret: string; comment?: string };
type Call = { file: string; args: readonly string[]; input?: string };

// `/usr/bin/security`の代わり。`-i`の標準入力の行を解釈する。
function fakeSecurity(items: Map<string, Item>) {
	const calls: Call[] = [];
	const attributes = (account: string, item: Item) =>
		[
			'keychain: "/Users/me/Library/Keychains/login.keychain-db"',
			'class: "genp"',
			"attributes:",
			`    "acct"<blob>="${account}"`,
			`    "icmt"<blob>=${item.comment ? `"${item.comment}"` : "<NULL>"}`,
			'    "svce"<blob>="harnessforce"',
			"",
		].join("\n");
	const run: RunCommand = async (file, args, options) => {
		const input = options.input?.toString();
		calls.push({ file, args, ...(input ? { input } : {}) });
		const [op] = args;
		const account = args[args.indexOf("-a") + 1] ?? "";
		if (op === "find-generic-password") {
			const item = items.get(account);
			if (!item) return NOT_FOUND;
			return args.includes("-w")
				? result(0, `${item.secret}\n`)
				: result(0, attributes(account, item));
		}
		if (op === "delete-generic-password")
			return items.delete(account) ? result(0) : NOT_FOUND;
		if (op === "dump-keychain")
			return result(
				0,
				[...items].map(([name, item]) => attributes(name, item)).join(""),
			);
		if (op === "-i") {
			for (const line of (input ?? "").split("\n")) {
				const words = [...line.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(
					(m) => (m[1] ?? m[2] ?? "").replace(/\\(.)/g, "$1"),
				);
				const at = (flag: string) => words[words.indexOf(flag) + 1] ?? "";
				if (words[0] === "delete-generic-password") items.delete(at("-a"));
				if (words[0] === "add-generic-password")
					items.set(at("-a"), { secret: at("-w"), comment: at("-j") });
			}
			return result(0);
		}
		return result(1, "", "unknown command");
	};
	return { run, calls };
}

describe("macOS keychain through /usr/bin/security", () => {
	it("keeps the secret out of the arguments and trusts /usr/bin/security", async () => {
		const items = new Map<string, Item>();
		const security = fakeSecurity(items);
		const store = createMacosStore(security.run);
		await store.set("ws1:ingest-key", 'hf ik "quoted" \\ secret', 1_000);
		expect(await store.get("ws1:ingest-key", 1_000)).toBe(
			'hf ik "quoted" \\ secret',
		);
		for (const call of security.calls) {
			expect(call.file).toBe(SECURITY);
			expect(call.args.join(" ")).not.toContain("secret");
		}
		const write = security.calls.find((call) => call.args[0] === "-i");
		expect(write?.input).toContain(`-T ${SECURITY}`);
		expect(items.get("ws1:ingest-key")?.comment).toBe(TRUSTED_COMMENT);
		await store.delete("ws1:ingest-key", 1_000);
		await store.delete("ws1:ingest-key", 1_000);
		expect(await store.get("ws1:ingest-key", 1_000)).toBeUndefined();
	});

	it("rewrites an item the previous version saved, once, with the same value", async () => {
		const items = new Map<string, Item>([
			["ws1:ingest-key", { secret: "hf_ik_legacy" }],
		]);
		const security = fakeSecurity(items);
		const store = createMacosStore(security.run);
		expect(await store.getAndTrust("ws1:ingest-key", 1_000)).toBe(
			"hf_ik_legacy",
		);
		expect(items.get("ws1:ingest-key")).toEqual({
			secret: "hf_ik_legacy",
			comment: TRUSTED_COMMENT,
		});
		const writes = () =>
			security.calls.filter((call) => call.args[0] === "-i").length;
		expect(writes()).toBe(1);
		await store.getAndTrust("ws1:ingest-key", 1_000);
		expect(writes()).toBe(1);
		expect(await store.getAndTrust("ws2:ingest-key", 1_000)).toBeUndefined();
	});

	it("lists only the harnessforce items", async () => {
		const items = new Map<string, Item>([
			["ws1:ingest-key", { secret: "hf_ik_1", comment: TRUSTED_COMMENT }],
			["ws1:api-token", { secret: "hf_at_1", comment: TRUSTED_COMMENT }],
		]);
		const store = createMacosStore(fakeSecurity(items).run);
		expect(await store.list(1_000)).toEqual([
			{ account: "ws1:ingest-key", secret: "hf_ik_1" },
			{ account: "ws1:api-token", secret: "hf_at_1" },
		]);
	});

	it("fails a read that security cannot perform, instead of reporting no key", async () => {
		const store = createMacosStore(async () =>
			result(51, "", "User interaction is not allowed."),
		);
		await expect(store.get("ws1:ingest-key", 1_000)).rejects.toThrow();
	});
});

// この端末のlogin keychainで読み書きする。macOSでだけ動かす。前の版の項目はNode.jsの実行fileだけを信頼し、
// `/usr/bin/security`から読むと確認の窓を出すため、画面の無いCIでは前の版との往復を確かめず、保存形式だけを確かめる。
describe.runIf(process.platform === "darwin")(
	"macOS keychain on this machine",
	() => {
		const store = createMacosStore(runCommand);

		it("saves, reads and deletes an item under the harnessforce service", async () => {
			const account = `${testWorkspace()}:ingest-key`;
			try {
				await store.set(account, 'hf ik "with" spaces', 10_000);
				expect(await store.get(account, 10_000)).toBe('hf ik "with" spaces');
				expect(await store.getAndTrust(account, 10_000)).toBe(
					'hf ik "with" spaces',
				);
				expect(await store.list(10_000)).toContainEqual({
					account,
					secret: 'hf ik "with" spaces',
				});
				const found = await runCommand(
					SECURITY,
					["find-generic-password", "-s", "harnessforce", "-a", account],
					{ timeoutMs: 10_000 },
				);
				expect(found.stdout.toString()).toContain(`"acct"<blob>="${account}"`);
				await store.delete(account, 10_000);
				expect(await store.get(account, 10_000)).toBeUndefined();
			} finally {
				await store.delete(account, 10_000).catch(() => undefined);
			}
		});
	},
);
