import { describe, expect, it } from "vitest";
import {
	apiTokenAccount,
	ingestKeyAccount,
	KEYCHAIN_SERVICE,
} from "../../src/credentials/keychain.js";
import type { KernelKeyring } from "../../src/credentials/keyctl.js";
import type { SecretServiceStore } from "../../src/credentials/linux-keychain.js";
import type { MacosStore } from "../../src/credentials/macos-keychain.js";
import { createOsKeychain } from "../../src/credentials/os-keychain.js";

// OSのkeychainの代わり。実際のkeychainには触れない。
function fakeStore(
	options: {
		failRead?: boolean;
		// 読み出しを終わらせない（許可の確認に答えない状態）。
		hangs?: boolean;
	} = {},
) {
	const items = new Map<string, string>();
	const trusted: string[] = [];
	const timeouts: number[] = [];
	const store: MacosStore = {
		async get(account, timeoutMs) {
			timeouts.push(timeoutMs);
			if (options.hangs)
				return new Promise<never>((_, reject) =>
					setTimeout(() => reject(new Error("timed out")), timeoutMs),
				);
			if (options.failRead) throw new Error("locked");
			return items.get(account);
		},
		async set(account, secret) {
			items.set(account, secret);
		},
		async delete(account) {
			items.delete(account);
		},
		async list() {
			return [...items].map(([account, secret]) => ({ account, secret }));
		},
		async getAndTrust(account, timeoutMs) {
			trusted.push(account);
			return store.get(account, timeoutMs);
		},
	};
	return { store, items, trusted, timeouts };
}

// Secret Serviceが使えない端末（SSHだけで入る端末など）。
const missingSecretService: SecretServiceStore = {
	get: async () => {
		throw new Error("The name is not activatable");
	},
	set: async () => {
		throw new Error("The name is not activatable");
	},
	delete: async () => {
		throw new Error("The name is not activatable");
	},
	list: async () => {
		throw new Error("The name is not activatable");
	},
	withoutUnlockPrompt: () => missingSecretService,
	provider: async () => {
		throw new Error("The name is not activatable");
	},
};

function kernelKeyring(options: { isMissing?: boolean } = {}): KernelKeyring {
	const items = new Map<string, string>();
	const fail = async (): Promise<never> => {
		throw new Error("keyctl is not installed");
	};
	if (options.isMissing)
		return {
			get: fail,
			set: fail,
			delete: fail,
			isCommandMissing: async () => true,
		};
	return {
		get: async (account) => items.get(account),
		set: async (account, secret) => {
			items.set(account, secret);
		},
		delete: async (account) => {
			items.delete(account);
		},
		isCommandMissing: async () => false,
	};
}

const LINUX_HINT =
	"Neither the Secret Service (GNOME Keyring or KWallet) nor the kernel keyring is available. In containers and CI, ask an Owner or Admin to distribute a Workspace ingest key through managed settings";

describe("OS keychain", () => {
	it("names accounts per workspace under the harnessforce service", () => {
		expect(KEYCHAIN_SERVICE).toBe("harnessforce");
		expect(ingestKeyAccount("ws1")).toBe("ws1:ingest-key");
		expect(apiTokenAccount("ws1")).toBe("ws1:api-token");
	});

	it.each(["darwin", "win32"] as const)(
		"stores, reads and lists secrets on %s",
		async (platform) => {
			const { store } = fakeStore();
			const keychain = createOsKeychain({ platform, store });
			const login = await keychain.openForLogin({
				previousWorkspaceId: undefined,
				onWaiting: () => {},
			});
			expect(login?.isKernelKeyring).toBe(false);
			await login?.set("ws1:ingest-key", "hf_ik_ws1_secret");
			expect(await keychain.get("ws1:ingest-key")).toBe("hf_ik_ws1_secret");
			expect(await keychain.withTimeout(1_000).get("ws2:ingest-key")).toBe(
				undefined,
			);
			expect(
				(
					await keychain.openForLogin({
						previousWorkspaceId: undefined,
						onWaiting: () => {},
					})
				)?.items,
			).toEqual([{ account: "ws1:ingest-key", secret: "hf_ik_ws1_secret" }]);
			await keychain.delete("ws1:ingest-key");
			expect(await keychain.get("ws1:ingest-key")).toBeUndefined();
			expect(keychain.unavailableHint).toBeUndefined();
		},
	);

	it("makes /usr/bin/security trusted only in reads that can wait for a prompt on macOS", async () => {
		const { store, items, trusted, timeouts } = fakeStore();
		items.set("ws1:ingest-key", "hf_ik_legacy");
		const keychain = createOsKeychain({ platform: "darwin", store });
		expect(await keychain.withTimeout(1_000).get("ws1:ingest-key")).toBe(
			"hf_ik_legacy",
		);
		expect(trusted).toEqual([]);
		expect(await keychain.get("ws1:ingest-key")).toBe("hf_ik_legacy");
		expect(trusted).toEqual(["ws1:ingest-key"]);
		expect(timeouts).toEqual([1_000, 60_000]);
	});

	it("stores to the kernel keyring on Linux without the Secret Service", async () => {
		const keychain = createOsKeychain({
			platform: "linux",
			kernel: kernelKeyring(),
			secretService: missingSecretService,
		});
		const login = await keychain.openForLogin({
			previousWorkspaceId: undefined,
			onWaiting: () => {},
		});
		expect(login?.isKernelKeyring).toBe(true);
		await login?.set("ws1:ingest-key", "hf_ik_ws1_secret");
		expect(await keychain.isAvailable()).toBe(true);
		expect(await keychain.get("ws1:ingest-key")).toBe("hf_ik_ws1_secret");
	});

	it("asks for keyutils when Linux has neither store and keyctl is missing", async () => {
		const keychain = createOsKeychain({
			platform: "linux",
			kernel: kernelKeyring({ isMissing: true }),
			secretService: missingSecretService,
		});
		expect(await keychain.isAvailable()).toBe(false);
		expect(keychain.unavailableHint).toBe(
			`${LINUX_HINT}. Install keyutils (keyctl) or start a Secret Service provider such as GNOME Keyring`,
		);
	});

	it("does not ask for keyutils when keyctl is installed but the kernel keyring is forbidden", async () => {
		const forbidden: KernelKeyring = {
			get: async () => {
				throw new Error("Operation not permitted");
			},
			set: async () => {
				throw new Error("Operation not permitted");
			},
			delete: async () => {
				throw new Error("Operation not permitted");
			},
			isCommandMissing: async () => false,
		};
		const keychain = createOsKeychain({
			platform: "linux",
			kernel: forbidden,
			secretService: missingSecretService,
		});
		expect(await keychain.isAvailable()).toBe(false);
		expect(
			await keychain.openForLogin({
				previousWorkspaceId: undefined,
				onWaiting: () => {},
			}),
		).toBeUndefined();
		expect(keychain.unavailableHint).toBe(LINUX_HINT);
	});

	it.each(["darwin", "win32"] as const)(
		"gives up an operation on %s that exceeds the timeout",
		async (platform) => {
			const { store } = fakeStore({ hangs: true });
			const keychain = createOsKeychain({ platform, store });
			await expect(
				keychain.withTimeout(50).get("ws1:api-token"),
			).rejects.toThrow();
		},
	);

	it.each(["darwin", "win32"] as const)(
		"is unavailable on %s when the store cannot be read",
		async (platform) => {
			const { store } = fakeStore({ failRead: true });
			expect(await createOsKeychain({ platform, store }).isAvailable()).toBe(
				false,
			);
		},
	);

	it.each(["freebsd", "openbsd", "aix", "sunos"] as const)(
		"is unavailable on %s",
		async (platform) => {
			const keychain = createOsKeychain({ platform });
			expect(await keychain.isAvailable()).toBe(false);
			expect(
				await keychain.openForLogin({
					previousWorkspaceId: undefined,
					onWaiting: () => {},
				}),
			).toBeUndefined();
		},
	);
});
