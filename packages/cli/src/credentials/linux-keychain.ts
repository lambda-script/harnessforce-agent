import {
	apiTokenAccount,
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
	type KeychainItem,
	type LoginKeychain,
	type LoginOpenOptions,
	type LogoutKeychain,
	urlOriginAccount,
	workspaceAccounts,
	workspaceIdOf,
} from "./keychain.js";
import type { SecretServiceProvider } from "./secret-service-lock.js";

// 1つの保存先。timeoutMsを超えた操作は失敗する（kernelのkeyringは待たないため使わない）。
export type CredentialStore = {
	get(account: string, timeoutMs: number): Promise<string | undefined>;
	set(account: string, secret: string, timeoutMs: number): Promise<void>;
	delete(account: string, timeoutMs: number): Promise<void>;
};

export type SecretServiceStore = CredentialStore & {
	list(timeoutMs: number): Promise<readonly KeychainItem[]>;
	// 解錠の確認が要る操作を、確認を出さずに失敗させるstore。
	withoutUnlockPrompt(): CredentialStore;
	provider(timeoutMs: number): Promise<SecretServiceProvider>;
};

type Options = {
	kernel: CredentialStore & { isCommandMissing?(): Promise<boolean> };
	secretService: SecretServiceStore;
	unavailableHint: string;
	// 両方の保存先を使えない理由に`keyctl`の欠如を含むときに、unavailableHintへ続ける案内
	// （correlation.md「keychainの読み書きの手段」）。
	keyctlHint?: string;
};

// correlation.md「実行環境」: ロックされたSecret Serviceは解錠の確認を待ち、画面の無いsessionでは終わらない。
// 60秒は、画面のある端末で利用者が解錠の確認に答えられる時間。
const SECRET_SERVICE_TIMEOUT_MS = 60_000;
const WAITING_NOTICE_DELAY_MS = 2_000;
// 待っている表示に添える提供者の判定の上限。表示を遅らせない。
const PROVIDER_TIMEOUT_MS = 500;
// Harnessforceはこのaccountを読まないため、放棄した書き込みが後で残っても害は無い。
const PROBE_ACCOUNT = "availability-probe";
const PROBE_VALUE = "harnessforce";

// correlation.md「CLI」の`harnessforce otel-headers`: ロックされたSecret Serviceで解錠の確認を出さず待たないための確認の上限と、
// 移す処理の全体の上限。
const MIGRATION_PROBE_TIMEOUT_MS = 200;
const MIGRATION_BUDGET_MS = 1_000;
// 上限時間を過ぎた後の片付けを並列に行う時間。processの終了を長く延ばさない。
const CLEANUP_TIMEOUT_MS = 200;

type Location = "kernel" | "secret-service";

const succeeds = (operation: () => Promise<unknown>) =>
	operation().then(
		() => true,
		() => false,
	);

// `<workspace_id>:<kind>`のWorkspaceのid。
const workspaceOf = (account: string) =>
	account.slice(0, account.lastIndexOf(":"));

// correlation.md「実行環境」のLinuxの規則。kernelのkeyringを先に読み、Secret Serviceの各操作に上限時間を置く。
export function createLinuxKeychain(options: Options): Keychain {
	return build(options, SECRET_SERVICE_TIMEOUT_MS, true);
}

// 上限時間を短くしたkeychain（hookの読み出し、ApiTokenの失効のlockの中）は、解錠の確認を出さない。
// 確認を出した子processを上限時間で止めても提供者に確認が残り、KWalletでは後のloginの確認がその後ろで待ち続けるためである。
function build(
	options: Options,
	timeoutMs: number,
	allowsUnlockPrompt: boolean,
): Keychain {
	const { kernel } = options;
	const secretService = allowsUnlockPrompt
		? options.secretService
		: options.secretService.withoutUnlockPrompt();
	// Workspaceごとの保存先。keyと送信先のoriginの組を、別の保存先の項目と混ぜない。
	const locations = new Map<
		string,
		Promise<{ location: Location; isKernelBroken: boolean }>
	>();
	const locate = (workspaceId: string) => {
		let located = locations.get(workspaceId);
		if (!located) {
			located = kernel.get(ingestKeyAccount(workspaceId), timeoutMs).then(
				(key) => ({
					location: key ? "kernel" : "secret-service",
					isKernelBroken: false,
				}),
				() => ({ location: "secret-service", isKernelBroken: true }),
			);
			locations.set(workspaceId, located);
		}
		return located;
	};
	const storeAt = (location: Location) =>
		location === "kernel" ? kernel : secretService;

	let unavailableHint = options.unavailableHint;
	return {
		get unavailableHint() {
			return unavailableHint;
		},
		async isAvailable() {
			const isAvailable =
				(await succeeds(() => kernel.get(PROBE_ACCOUNT, timeoutMs))) ||
				(await succeeds(() => secretService.get(PROBE_ACCOUNT, timeoutMs)));
			if (
				!isAvailable &&
				options.keyctlHint &&
				(await kernel.isCommandMissing?.())
			)
				unavailableHint = `${options.unavailableHint}. ${options.keyctlHint}`;
			return isAvailable;
		},
		async get(account) {
			const { location, isKernelBroken } = await locate(workspaceOf(account));
			if (location === "kernel") return kernel.get(account, timeoutMs);
			try {
				return await secretService.get(account, timeoutMs);
			} catch (error) {
				// 両方の保存先の操作が失敗した場合だけを読み出しの失敗とする。
				if (isKernelBroken) throw error;
				return undefined;
			}
		},
		async set(account, secret) {
			const { location } = await locate(workspaceOf(account));
			await storeAt(location).set(account, secret, timeoutMs);
		},
		async delete(account) {
			const { location } = await locate(workspaceOf(account));
			await storeAt(location).delete(account, timeoutMs);
		},
		async migrateFromKernel(workspaceId) {
			const { location } = await locate(workspaceId);
			if (location !== "kernel") return;
			await migrate(options, workspaceId).catch(() => {});
		},
		withTimeout: (ms) => build(options, ms, false),
		openForLogin: (init) => openForLogin(options, timeoutMs, init),
		openForLogout: (workspaceId) =>
			openForLogout(options, timeoutMs, workspaceId),
	};
}

// correlation.md「harnessforce logout」の手順2と4。読む範囲は`harnessforce login`の手順1と同じとし、
// 列挙できないkernelのkeyringからはuser settingsのWorkspaceの4つだけを読む。
async function openForLogout(
	{ kernel, secretService }: Options,
	timeoutMs: number,
	workspaceId: string | undefined,
): Promise<LogoutKeychain | undefined> {
	const readsProbe = (store: CredentialStore) =>
		succeeds(() => store.get(PROBE_ACCOUNT, timeoutMs));
	const stores = [
		...((await readsProbe(kernel)) ? [kernel] : []),
		...((await readsProbe(secretService)) ? [secretService] : []),
	];
	if (stores.length === 0) return undefined;
	const kernelItems: KeychainItem[] = [];
	if (workspaceId && stores.includes(kernel))
		for (const account of workspaceAccounts(workspaceId)) {
			const secret = await kernel.get(account, timeoutMs);
			if (secret !== undefined) kernelItems.push({ account, secret });
		}
	const secretServiceItems = stores.includes(secretService)
		? (await secretService.list(timeoutMs)).filter(
				(item) => workspaceIdOf(item.account) !== undefined,
			)
		: [];
	// 読み出しの順と同じく、kernelのkeyringにkeyがあるWorkspaceはkernelのkeyringの項目を使う。
	// 失効と表示に、別の保存先の古いkeyやtokenを混ぜないためである。
	const ofWorkspace = (item: KeychainItem) =>
		workspaceIdOf(item.account) === workspaceId;
	const usesKernel =
		workspaceId !== undefined &&
		(kernelItems.some(
			(item) => item.account === ingestKeyAccount(workspaceId),
		) ||
			!secretServiceItems.some(ofWorkspace));
	const items = usesKernel
		? [
				...secretServiceItems.filter((item) => !ofWorkspace(item)),
				...kernelItems,
			]
		: secretServiceItems;
	return {
		items,
		async deleteWorkspace(id) {
			for (const store of stores)
				for (const account of workspaceAccounts(id))
					await store.delete(account, timeoutMs);
		},
	};
}

// correlation.md「実行環境」の`harnessforce login`の保存先。読み出しだけを確かめると、
// ロックされたSecret Serviceで手順1を通り、発行の後の書き込みで止まるため、書いて消せるかを確かめる。
async function openForLogin(
	{ kernel, secretService }: Options,
	timeoutMs: number,
	{ previousWorkspaceId, onWaiting }: LoginOpenOptions,
): Promise<LoginKeychain | undefined> {
	const canWrite = (store: CredentialStore) =>
		succeeds(async () => {
			await store.set(PROBE_ACCOUNT, PROBE_VALUE, timeoutMs);
			await store.delete(PROBE_ACCOUNT, timeoutMs);
		});
	let isWaiting = true;
	const notify = (provider: SecretServiceProvider | undefined) => {
		if (isWaiting) onWaiting(provider);
	};
	const notice = setTimeout(() => {
		secretService
			.provider(PROVIDER_TIMEOUT_MS)
			.then(notify, () => notify(undefined));
	}, WAITING_NOTICE_DELAY_MS);
	const usesSecretService = await canWrite(secretService).finally(() => {
		isWaiting = false;
		clearTimeout(notice);
	});
	// kernelのkeyringは項目を列挙できないため、前回のloginのWorkspaceの項目だけを読む。
	const readKernel = async () => {
		if (!previousWorkspaceId) return [];
		const accounts = [
			ingestKeyAccount(previousWorkspaceId),
			apiTokenAccount(previousWorkspaceId),
		];
		const items: KeychainItem[] = [];
		for (const account of accounts) {
			const secret = await kernel.get(account, timeoutMs);
			if (secret !== undefined) items.push({ account, secret });
		}
		return items;
	};

	if (usesSecretService)
		return {
			isKernelKeyring: false,
			items: [
				...(await secretService.list(timeoutMs)),
				// kernelのkeyringのsystem callを禁じた環境では、kernelのkeyringに項目は作られえないため、無いものとする。
				...(await readKernel().catch(() => [])),
			],
			set: (account, secret) => secretService.set(account, secret, timeoutMs),
			delete: (account) => secretService.delete(account, timeoutMs),
			async deleteElsewhere(workspaceId) {
				for (const account of workspaceAccounts(workspaceId))
					await kernel.delete(account, timeoutMs).catch(() => {});
			},
		};
	if (!(await canWrite(kernel))) return undefined;
	return {
		isKernelKeyring: true,
		items: await readKernel(),
		set: (account, secret) => kernel.set(account, secret, timeoutMs),
		delete: (account) => kernel.delete(account, timeoutMs),
		// Secret Serviceは確かめる操作で使えなかったため、そこにある項目は消さない。
		deleteElsewhere: async () => {},
	};
}

class MigrationExpired extends Error {}

// keyを最後に書くため、途中で止まってもSecret Serviceにkeyとoriginの組が欠けた項目を残さない。
// 値はkernelのkeyringにある同じ組であり、loginの手順5の順（前の接続先のoriginと新しいkeyを組ませない）の理由は当たらない。
const MIGRATION_ORDER = (workspaceId: string) => [
	ingestOriginAccount(workspaceId),
	urlOriginAccount(workspaceId),
	apiTokenAccount(workspaceId),
	ingestKeyAccount(workspaceId),
];

async function migrate(
	{ kernel, secretService: unlimited }: Options,
	workspaceId: string,
): Promise<void> {
	// correlation.md「CLI」: ロックされたSecret Serviceで解錠の確認を出さない。
	const secretService = unlimited.withoutUnlockPrompt();
	let isExpired = false;
	const deadline = Date.now() + MIGRATION_BUDGET_MS;
	const remaining = () => {
		if (isExpired) throw new MigrationExpired();
		return Math.max(deadline - Date.now(), 1);
	};
	const written: string[] = [];
	// Secret Serviceの読み直しが一致した後は、Secret Serviceの項目を消さない。kernelの削除が途中で止まっても読める組を残す。
	let isVerified = false;
	const move = async () => {
		await secretService.get(PROBE_ACCOUNT, MIGRATION_PROBE_TIMEOUT_MS);
		const items: KeychainItem[] = [];
		for (const account of MIGRATION_ORDER(workspaceId)) {
			const secret = await kernel.get(account, remaining());
			if (secret !== undefined) items.push({ account, secret });
		}
		for (const account of workspaceAccounts(workspaceId))
			await secretService.delete(account, remaining());
		for (const { account, secret } of items) {
			// 上限時間で途中になった書き込みも片付けの対象にする。項目が無くても削除は成功する。
			written.push(account);
			await secretService.set(account, secret, remaining());
		}
		for (const { account, secret } of items)
			if ((await secretService.get(account, remaining())) !== secret)
				throw new Error("the Secret Service returned a different value");
		remaining();
		isVerified = true;
		// keyを先に消すと、以後の読み出しはSecret Serviceの揃った組を選ぶ（読み出しの順）。残った項目は使われない。
		for (const { account } of [...items].reverse())
			await kernel.delete(account, remaining());
	};
	let timer: NodeJS.Timeout | undefined;
	const expiry = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			isExpired = true;
			reject(new MigrationExpired());
		}, MIGRATION_BUDGET_MS);
	});
	try {
		await Promise.race([move(), expiry]);
	} catch (error) {
		if (isVerified) throw error;
		await Promise.allSettled(
			written.map((account) =>
				secretService.delete(account, CLEANUP_TIMEOUT_MS),
			),
		);
		throw error;
	} finally {
		clearTimeout(timer);
	}
}
