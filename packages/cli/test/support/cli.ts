import {
	type Keychain,
	type KeychainItem,
	openSingleStore,
	openSingleStoreForLogout,
} from "../../src/credentials/keychain.js";
import { startLoopback } from "../../src/login/loopback.js";
import { type CliDeps, run } from "../../src/main.js";
import { fakeTty } from "../top/support.js";

type FakeKeychainOptions = {
	available?: boolean;
	// 使えるかの確認そのものを失敗させる。
	failAvailability?: boolean;
	items?: Record<string, string>;
	failRead?: boolean;
	failWrite?: boolean;
	// このaccountへの書き込みだけを失敗させる。
	failWriteOn?: string;
	// `harnessforce login`の保存先をkernelのkeyringにする（LinuxでSecret Serviceを使えない端末）。
	kernelKeyring?: boolean;
	// kernelのkeyringからSecret Serviceへ移す処理を失敗させる。
	failMigration?: boolean;
	unavailableHint?: string;
};

// 実際のkeychainの代わり。itemsは書き込みで更新される。
export function fakeKeychain(options: FakeKeychainOptions = {}) {
	const items = new Map(Object.entries(options.items ?? {}));
	// 書き込みの順序。deleteは"delete <account>"、もう一方の保存先の削除は"delete elsewhere <workspace_id>"とする。
	const writes: string[] = [];
	// withTimeoutで渡された上限時間。
	const timeouts: number[] = [];
	// openForLoginに渡された前回のWorkspace。
	const loginOpens: (string | undefined)[] = [];
	// migrateFromKernelに渡されたWorkspace。
	const migrations: string[] = [];
	const fail = (when: boolean | undefined) => {
		if (when) throw new Error("keychain failure");
	};
	const list = async (): Promise<KeychainItem[]> => {
		fail(options.failRead);
		return [...items].map(([account, secret]) => ({ account, secret }));
	};
	const keychain: Keychain = {
		isAvailable: async () => {
			fail(options.failAvailability);
			return options.available ?? true;
		},
		get: async (account) => {
			fail(options.failRead);
			return items.get(account);
		},
		set: async (account, secret) => {
			fail(options.failWrite || account === options.failWriteOn);
			items.set(account, secret);
			writes.push(account);
		},
		delete: async (account) => {
			fail(options.failWrite);
			items.delete(account);
			writes.push(`delete ${account}`);
		},
		migrateFromKernel: async (workspaceId) => {
			migrations.push(workspaceId);
			fail(options.failMigration);
		},
		withTimeout: (ms) => {
			timeouts.push(ms);
			return keychain;
		},
		openForLogin: async ({ previousWorkspaceId }) => {
			loginOpens.push(previousWorkspaceId);
			const store = await openSingleStore({ ...keychain, list });
			return (
				store && {
					...store,
					isKernelKeyring: options.kernelKeyring ?? false,
					deleteElsewhere: async (workspaceId) => {
						writes.push(`delete elsewhere ${workspaceId}`);
					},
				}
			);
		},
		openForLogout: () => openSingleStoreForLogout({ ...keychain, list }),
	};
	if (options.unavailableHint)
		keychain.unavailableHint = options.unavailableHint;
	return { keychain, items, writes, timeouts, loginOpens, migrations };
}

// keychainに触れてはいけないtestで使う。
export const untouchableKeychain: Keychain = {
	isAvailable: async () => {
		throw new Error("keychain must not be used");
	},
	get: async () => {
		throw new Error("keychain must not be used");
	},
	set: async () => {
		throw new Error("keychain must not be used");
	},
	delete: async () => {
		throw new Error("keychain must not be used");
	},
	withTimeout: () => {
		throw new Error("keychain must not be used");
	},
	openForLogin: async () => {
		throw new Error("keychain must not be used");
	},
	openForLogout: async () => {
		throw new Error("keychain must not be used");
	},
};

export async function runCli(argv: string[], deps: Partial<CliDeps> = {}) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(argv, {
		env: {},
		managedFile: undefined,
		keychain: untouchableKeychain,
		fetch: (url, init) => fetch(url, init),
		// 実際のブラウザは開かない。
		openBrowser: async () => false,
		startLoopback,
		homeDir: "/nonexistent/hf-home",
		managedDir: "/nonexistent/hf-managed",
		defaultUrl: "https://app.example.test",
		devBuild: false,
		callbackTimeoutMs: 5000,
		restoredEnv: {},
		cwd: "/nonexistent/hf-cwd",
		selfPath: "/nonexistent/hf-bin/harnessforce",
		git: async () => undefined,
		now: () => new Date(),
		platform: "linux",
		launch: async () => {
			throw new Error("the agent must not be launched");
		},
		importGit: async () => undefined,
		hookGit: async () => undefined,
		hookTmpDir: "/nonexistent/hf-tmp",
		codexManagedDir: "/nonexistent/hf-codex-managed",
		sleep: async () => {},
		readStdin: async () => Buffer.alloc(0),
		endStdout: async () => {},
		top: fakeTty({ isTty: false }).io,
		agentVersion: async () => undefined,
		agentRun: async () => undefined,
		isPortFree: async () => true,
		ask: undefined,
		forwardSelf: { execPath: "/nonexistent/node", args: [] },
		readProcess: async () => undefined,
		peerLookup: async () => undefined,
		spawnBackground: () => {},
		agentProcess: async () => undefined,
		hookCli: async () => ({
			path: "/usr/local/bin/harnessforce",
			version: "0.8.0",
		}),
		...deps,
		// 呼び出し側が渡したstdoutにも渡す。出力した時点の状態を確かめるためである。
		stdout: (text) => {
			out.push(text);
			deps.stdout?.(text);
		},
		stderr: (text) => err.push(text),
	});
	return { code, out: out.join(""), err: err.join("") };
}
