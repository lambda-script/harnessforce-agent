import { KEYCHAIN_SERVICE } from "./keychain.js";
import type { CredentialStore } from "./linux-keychain.js";
import type { RunCommand } from "./os-command.js";

// correlation.md「keychainの読み書きの手段」のLinuxのkernelのkeyring。前の版の`@napi-rs/keyring`
// （linux-keyutils-keyring-store）と同じ形で読み書きする: 型`user`、説明`keyring:<account>@harnessforce`、
// sessionのkeyringに置いてuserのpersistent keyringへlinkする。
// specの表は説明を`keyring:harnessforce@<account>`と書くが、前の版の実装はaccountを先に置く。既存のkeyを入れ直さずに
// 読むため、前の版が実際に書いた形に合わせる。
export type KernelKeyring = CredentialStore & {
	// `keyctl`が見つからないか。keychainを使えない文言に続ける案内を選ぶ（correlation.md「keychainの読み書きの手段」）。
	isCommandMissing(): Promise<boolean>;
};

type Options = {
	// `keyctl`の絶対path。見つからなければundefined（correlation.md「commandの解決」）。
	findKeyctl: () => Promise<string | undefined>;
	run: RunCommand;
};

// kernelのkeyringは解錠の確認を待たないため、上限時間は起動が止まった場合の保険とする。
const KEYCTL_TIMEOUT_MS = 5_000;
// keyctlはerrnoの文言をstderrへ書く。localeで文言が変わらないようにする。
const C_LOCALE = { LC_ALL: "C" };
const NO_KEY = /Required key not available|No such file or directory/;

export const kernelKeyDescription = (account: string) =>
	`keyring:${account}@${KEYCHAIN_SERVICE}`;

export function createKeyctlKeyring({
	findKeyctl,
	run,
}: Options): KernelKeyring {
	let found: Promise<string | undefined> | undefined;
	const keyctl = () => {
		found ??= findKeyctl();
		return found;
	};
	const invoke = async (
		args: readonly string[],
		timeoutMs: number,
		input?: string,
	) => {
		const file = await keyctl();
		if (!file) throw new Error("keyctl is not installed");
		return run(file, args, {
			timeoutMs: Math.min(timeoutMs, KEYCTL_TIMEOUT_MS),
			env: { ...process.env, ...C_LOCALE },
			...(input === undefined ? {} : { input }),
		});
	};
	const checked = async (
		args: readonly string[],
		timeoutMs: number,
		input?: string,
	) => {
		const result = await invoke(args, timeoutMs, input);
		if (result.code !== 0)
			throw new Error(`keyctl ${args[0]} failed: ${result.stderr.trim()}`);
		return result.stdout.toString("utf8").trim();
	};
	// userのpersistent keyringをsessionのkeyringへlinkし、そのidを返す。persistent keyringを持てないkernel
	// （CONFIG_PERSISTENT_KEYRINGSが無い）では、前の版と同じくsessionのkeyringだけを使う。
	const persistent = (timeoutMs: number) =>
		checked(["get_persistent", "@s"], timeoutMs).then(
			(id) => id,
			() => undefined,
		);
	// 項目のid。無ければundefined。
	const search = async (account: string, timeoutMs: number) => {
		await persistent(timeoutMs);
		const result = await invoke(
			["search", "@s", "user", kernelKeyDescription(account)],
			timeoutMs,
		);
		if (result.code === 0) return result.stdout.toString("utf8").trim();
		if (NO_KEY.test(result.stderr)) return undefined;
		throw new Error(`keyctl search failed: ${result.stderr.trim()}`);
	};

	return {
		isCommandMissing: async () => (await keyctl()) === undefined,
		async get(account, timeoutMs) {
			const id = await search(account, timeoutMs);
			if (id === undefined) return undefined;
			const result = await invoke(["pipe", id], timeoutMs);
			if (result.code !== 0) {
				if (NO_KEY.test(result.stderr)) return undefined;
				throw new Error(`keyctl pipe failed: ${result.stderr.trim()}`);
			}
			return result.stdout.toString("utf8");
		},
		async set(account, secret, timeoutMs) {
			const persistentId = await persistent(timeoutMs);
			const id = await checked(
				["padd", "user", kernelKeyDescription(account), "@s"],
				timeoutMs,
				secret,
			);
			if (persistentId !== undefined)
				await checked(["link", id, persistentId], timeoutMs);
		},
		async delete(account, timeoutMs) {
			const id = await search(account, timeoutMs);
			if (id !== undefined) await checked(["invalidate", id], timeoutMs);
		},
	};
}
