import { LOGIN_MESSAGES } from "../shared/messages.js";
import {
	type Keychain,
	type KeychainItem,
	openSingleStore,
	openSingleStoreForLogout,
} from "./keychain.js";
import type { KernelKeyring } from "./keyctl.js";
import {
	createLinuxKeychain,
	type SecretServiceStore,
} from "./linux-keychain.js";
import type { MacosStore } from "./macos-keychain.js";
import type { WindowsStore } from "./windows-keychain.js";

// correlation.md「keychainの読み書きの手段」: native moduleを使わず、OSが持つ手段でkeychainを読み書きする。
type Options =
	| { platform: "darwin"; store: MacosStore }
	| { platform: "win32"; store: WindowsStore }
	| {
			platform: "linux";
			kernel: KernelKeyring;
			secretService: SecretServiceStore;
	  }
	| { platform: Exclude<NodeJS.Platform, "darwin" | "win32" | "linux"> };

// 利用者が確認に答えられる操作の上限時間（correlation.md「実行環境」の60秒）。
const INTERACTIVE_TIMEOUT_MS = 60_000;
// 存在しない項目を読んで、storeに届くかだけを確かめる。
const PROBE_ACCOUNT = "availability-probe";

type SingleStore = {
	get(account: string, timeoutMs: number): Promise<string | undefined>;
	set(account: string, secret: string, timeoutMs: number): Promise<void>;
	delete(account: string, timeoutMs: number): Promise<void>;
	list(timeoutMs: number): Promise<readonly KeychainItem[]>;
};

export function createOsKeychain(options: Options): Keychain {
	switch (options.platform) {
		case "linux":
			return createLinuxKeychain({
				kernel: options.kernel,
				secretService: options.secretService,
				unavailableHint: LOGIN_MESSAGES.linuxKeychainUnavailable,
				keyctlHint: LOGIN_MESSAGES.installKeyutils,
			});
		case "darwin":
			// macOSでは、確認を待てる読み出しで前の版の項目を書き直し、以後のhookの読み出しで確認を出させない。
			return singleStore(
				{ ...options.store, get: options.store.getAndTrust },
				options.store,
				INTERACTIVE_TIMEOUT_MS,
			);
		case "win32":
			return singleStore(options.store, options.store, INTERACTIVE_TIMEOUT_MS);
		default:
			return unsupported;
	}
}

// macOS KeychainとWindows Credential Manager。limitedは上限時間を短くした読み出しに使う。
function singleStore(
	store: SingleStore,
	limited: SingleStore,
	timeoutMs: number,
): Keychain {
	const keychain: Keychain = {
		async isAvailable() {
			try {
				await limited.get(PROBE_ACCOUNT, timeoutMs);
				return true;
			} catch {
				return false;
			}
		},
		get: (account) => store.get(account, timeoutMs),
		set: (account, secret) => store.set(account, secret, timeoutMs),
		delete: (account) => store.delete(account, timeoutMs),
		withTimeout: (ms) => singleStore(limited, limited, ms),
		openForLogin: () =>
			openSingleStore({ ...keychain, list: () => store.list(timeoutMs) }),
		openForLogout: () =>
			openSingleStoreForLogout({
				...keychain,
				list: () => store.list(timeoutMs),
			}),
	};
	return keychain;
}

const unsupportedError = async (): Promise<never> => {
	throw new Error("no keychain on this platform");
};

const unsupported: Keychain = {
	isAvailable: async () => false,
	get: unsupportedError,
	set: unsupportedError,
	delete: unsupportedError,
	withTimeout: () => unsupported,
	openForLogin: async () => undefined,
	openForLogout: async () => undefined,
};
