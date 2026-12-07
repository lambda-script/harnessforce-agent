import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
	type Keychain,
	type KeychainItem,
	openSingleStore,
	openSingleStoreForLogout,
} from "../../../src/credentials/keychain.js";

// 送信の実物の回帰testだけが使う保存先。一時のhomeのfileに、手元の受け口が発行した合成のkeyを置く。
// 利用者のOSのkeychainに触れずに、実物のagentからCLIを動かすためである。公開するCLIには含めない。
export function fileKeychain(path: string): Keychain {
	const read = (): Record<string, string> =>
		existsSync(path)
			? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>)
			: {};
	const write = (items: Record<string, string>) =>
		writeFileSync(path, JSON.stringify(items), { mode: 0o600 });
	const store = {
		isAvailable: async () => true,
		list: async (): Promise<KeychainItem[]> =>
			Object.entries(read()).map(([account, secret]) => ({ account, secret })),
		set: async (account: string, secret: string) =>
			write({ ...read(), [account]: secret }),
		delete: async (account: string) => {
			const { [account]: _removed, ...rest } = read();
			write(rest);
		},
	};
	const keychain: Keychain = {
		isAvailable: store.isAvailable,
		get: async (account) => read()[account],
		set: store.set,
		delete: store.delete,
		withTimeout: () => keychain,
		openForLogin: () => openSingleStore(store),
		openForLogout: () => openSingleStoreForLogout(store),
	};
	return keychain;
}
