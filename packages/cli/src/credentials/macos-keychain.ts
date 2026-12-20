import { KEYCHAIN_SERVICE, type KeychainItem } from "./keychain.js";
import type { RunCommand } from "./os-command.js";

// correlation.md「keychainの読み書きの手段」のmacOS。`/usr/bin/security`でlogin keychainのgeneric passwordを読み書きする。
// 前の版の`@napi-rs/keyring`（apple-native-keyring-store）と同じく、service属性に`harnessforce`、account属性にaccountを持つ。
export const SECURITY = "/usr/bin/security";

// 項目が無いときの`security`の終了コード（errSecItemNotFound）。
const ITEM_NOT_FOUND = 44;
// この版が`/usr/bin/security`を信頼させて書いた項目の印（comment属性）。前の版の項目は、作ったNode.jsの実行fileだけを
// 信頼するため、`/usr/bin/security`から読むと確認を出しうる。印の無い項目を、確認を待てる操作で書き直す。
export const TRUSTED_COMMENT = "harnessforce-cli";

export type MacosStore = {
	get(account: string, timeoutMs: number): Promise<string | undefined>;
	set(account: string, secret: string, timeoutMs: number): Promise<void>;
	delete(account: string, timeoutMs: number): Promise<void>;
	list(timeoutMs: number): Promise<readonly KeychainItem[]>;
	// 項目を読み、印が無ければ同じ値で書き直して`/usr/bin/security`を信頼させる。
	getAndTrust(account: string, timeoutMs: number): Promise<string | undefined>;
};

// `security -i`の1行の引数。空白、引用符、backslashを含む値は引用符で囲む。
const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

// `find-generic-password -w`は値の後に改行を1つ足す。
const withoutNewline = (stdout: Buffer) =>
	stdout.toString("utf8").replace(/\n$/, "");

const ATTRIBUTE = (name: string) =>
	new RegExp(`^\\s*"${name}"<blob>=(?:"(.*)"|<NULL>)\\s*$`, "m");

export function createMacosStore(run: RunCommand): MacosStore {
	const security = (
		args: readonly string[],
		timeoutMs: number,
		input?: string,
	) =>
		run(SECURITY, args, {
			timeoutMs,
			...(input === undefined ? {} : { input }),
		});
	const failure = (op: string, stderr: string) =>
		new Error(`security ${op} failed: ${stderr.trim()}`);

	// 項目の属性（値を除く）。値を読まないため、信頼の確認を出さない。無ければundefined。
	const attributes = async (account: string, timeoutMs: number) => {
		const result = await security(
			["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account],
			timeoutMs,
		);
		if (result.code === ITEM_NOT_FOUND) return undefined;
		if (result.code !== 0)
			throw failure("find-generic-password", result.stderr);
		return result.stdout.toString("utf8");
	};

	const store: MacosStore = {
		async get(account, timeoutMs) {
			const result = await security(
				["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"],
				timeoutMs,
			);
			if (result.code === ITEM_NOT_FOUND) return undefined;
			if (result.code !== 0)
				throw failure("find-generic-password", result.stderr);
			return withoutNewline(result.stdout);
		},
		// 秘密を引数に載せないため、`security -i`へ標準入力でcommandを渡す。前の版の項目の信頼の一覧を引き継がないよう、
		// 消してから作る。
		async set(account, secret, timeoutMs) {
			const target = `-s ${quote(KEYCHAIN_SERVICE)} -a ${quote(account)}`;
			const result = await security(
				["-i"],
				timeoutMs,
				[
					`delete-generic-password ${target}`,
					`add-generic-password ${target} -j ${quote(TRUSTED_COMMENT)} -T ${SECURITY} -w ${quote(secret)}`,
					"",
				].join("\n"),
			);
			if (result.code !== 0)
				throw failure("add-generic-password", result.stderr);
			if ((await store.get(account, timeoutMs)) !== secret)
				throw new Error("security add-generic-password did not save the item");
		},
		async delete(account, timeoutMs) {
			const result = await security(
				["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account],
				timeoutMs,
			);
			if (result.code !== 0 && result.code !== ITEM_NOT_FOUND)
				throw failure("delete-generic-password", result.stderr);
		},
		async list(timeoutMs) {
			const result = await security(["dump-keychain"], timeoutMs);
			if (result.code !== 0) throw failure("dump-keychain", result.stderr);
			const accounts = result.stdout
				.toString("utf8")
				.split(/^keychain: /m)
				.filter(
					(block) =>
						/^\s*class: "genp"\s*$/m.test(block) &&
						ATTRIBUTE("svce").exec(block)?.[1] === KEYCHAIN_SERVICE,
				)
				.flatMap((block) => ATTRIBUTE("acct").exec(block)?.[1] ?? []);
			const items: KeychainItem[] = [];
			for (const account of new Set(accounts)) {
				const secret = await store.getAndTrust(account, timeoutMs);
				if (secret !== undefined) items.push({ account, secret });
			}
			return items;
		},
		async getAndTrust(account, timeoutMs) {
			const found = await attributes(account, timeoutMs);
			if (found === undefined) return undefined;
			const secret = await store.get(account, timeoutMs);
			if (secret === undefined) return undefined;
			if (ATTRIBUTE("icmt").exec(found)?.[1] !== TRUSTED_COMMENT)
				await store.set(account, secret, timeoutMs);
			return secret;
		},
	};
	return store;
}
