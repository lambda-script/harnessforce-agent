import { describe, expect, it } from "vitest";
import { openBus } from "../../src/credentials/dbus.js";
import { createSecretServiceDBus } from "../../src/credentials/secret-service-dbus.js";
import {
	createSecretServiceLock,
	type SecretServiceLock,
	sessionBusAddress,
} from "../../src/credentials/secret-service-lock.js";
import { loadLegacyKeyring, testWorkspace } from "./legacy-keyring.js";

const uid = process.getuid?.() ?? 0;

describe("Secret Service without a session bus", () => {
	it("fails every operation", async () => {
		const lock: SecretServiceLock = {
			needsUnlock: async () => false,
			provider: async () => ({ isKWallet: false, walletLabel: undefined }),
		};
		const store = createSecretServiceDBus({ address: undefined, uid, lock });
		await expect(store.get("ws1:ingest-key", 1_000)).rejects.toThrow();
		await expect(store.list(1_000)).rejects.toThrow();
		await expect(
			store.withoutUnlockPrompt().set("ws1:ingest-key", "x", 1_000),
		).rejects.toThrow();
	});

	it("does not start an operation that would show an unlock prompt", async () => {
		const checked: string[] = [];
		const lock: SecretServiceLock = {
			needsUnlock: async (operation, account) => {
				checked.push(`${operation} ${account}`);
				return true;
			},
			provider: async () => ({ isKWallet: false, walletLabel: undefined }),
		};
		const store = createSecretServiceDBus({
			address: "unix:path=/nonexistent/bus",
			uid,
			lock,
		});
		await expect(
			store.withoutUnlockPrompt().get("ws1:ingest-key", 1_000),
		).rejects.toThrow("the Secret Service is locked");
		expect(checked).toEqual(["get ws1:ingest-key"]);
	});
});

// 前の版が書いた項目を、この端末で実際に動いているSecret Serviceの提供者（GNOME Keyringなど）で読み書きする。
// 解錠済みの提供者と、前の版の`@napi-rs/keyring`がある端末でだけ動かす。
// 手元では`dbus-run-session -- sh -c 'echo pw | gnome-keyring-daemon --unlock --components=secrets; pnpm exec vitest run ...'`。
const address = sessionBusAddress(process.env);
const legacy = loadLegacyKeyring();
const hasProvider = await (async () => {
	if (process.platform !== "linux" || !address || !legacy) return false;
	try {
		const bus = await openBus(address, uid, 1_000);
		try {
			await bus.call({
				destination: "org.freedesktop.DBus",
				path: "/org/freedesktop/DBus",
				interface: "org.freedesktop.DBus",
				member: "GetNameOwner",
				signature: "s",
				body: ["org.freedesktop.secrets"],
			});
			return true;
		} finally {
			bus.close();
		}
	} catch {
		return false;
	}
})();

describe.runIf(hasProvider)(
	"Secret Service shared with the previous version",
	() => {
		const store = createSecretServiceDBus({
			address,
			uid,
			lock: createSecretServiceLock({
				address,
				uid,
				readComm: async () => "",
			}),
		});
		const legacyEntry = (account: string) =>
			new (legacy as NonNullable<typeof legacy>).Entry(
				"harnessforce",
				account,
				{
					linux: { store: "secret-service" },
				},
			);

		it("reads, lists, replaces and deletes a key the previous version saved", async () => {
			const account = `${testWorkspace()}:ingest-key`;
			legacyEntry(account).setPassword("hf_ik_from_previous_é");
			try {
				expect(await store.get(account, 5_000)).toBe("hf_ik_from_previous_é");
				expect(await store.withoutUnlockPrompt().get(account, 5_000)).toBe(
					"hf_ik_from_previous_é",
				);
				expect(await store.list(5_000)).toContainEqual({
					account,
					secret: "hf_ik_from_previous_é",
				});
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
				await store.withoutUnlockPrompt().set(account, "hf_at_new", 5_000);
				expect(legacyEntry(account).getPassword()).toBe("hf_at_new");
			} finally {
				await store.delete(account, 5_000).catch(() => undefined);
			}
		});
	},
);
