import { type DBusConnection, openBus } from "./dbus.js";
import { KEYCHAIN_SERVICE, type KeychainItem } from "./keychain.js";
import type { CredentialStore, SecretServiceStore } from "./linux-keychain.js";
import type {
	SecretServiceLock,
	SecretServiceOperation,
} from "./secret-service-lock.js";

// correlation.md「keychainの読み書きの手段」のLinuxのSecret Service。session busでSecret ServiceのAPIを直接呼ぶ。
// 前の版の`@napi-rs/keyring`（dbus-secret-service-keyring-store）と同じ形の項目を読み書きする: defaultのcollectionに、
// 属性`service`と`username`、label `keyring:<account>@harnessforce`、content type `text/plain`。
// 秘密はD-Busのmessageでだけ運び、子processの引数に載せない。

const SECRETS = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const SERVICE = "org.freedesktop.Secret.Service";
const ITEM = "org.freedesktop.Secret.Item";
const PROMPT = "org.freedesktop.Secret.Prompt";
const NO_PROMPT = "/";
const CONTENT_TYPE = "text/plain";

type Options = {
	// session busのaddress。無ければSecret Serviceを使えない。
	address: string | undefined;
	uid: number;
	lock: SecretServiceLock;
};

type Session = {
	bus: DBusConnection;
	session: string;
	// ロックされた項目とcollectionの解錠の確認を出してよいか。falseなら確認が要る操作を失敗にする。
	allowsPrompt: boolean;
};

const attributesOf = (account: string) => ({
	service: KEYCHAIN_SERVICE,
	username: account,
});

const call = (
	{ bus }: Session,
	path: string,
	iface: string,
	member: string,
	signature?: string,
	body?: unknown[],
) =>
	bus.call({
		destination: SECRETS,
		path,
		interface: iface,
		member,
		...(signature ? { signature, body } : {}),
	});

// 確認（prompt）を表示し、利用者が答えるまで待つ。断られたら失敗する。
async function runPrompt(context: Session, prompt: string): Promise<unknown> {
	if (prompt === NO_PROMPT) return undefined;
	if (!context.allowsPrompt) throw new Error("the Secret Service is locked");
	const completed = context.bus.nextSignal({
		path: prompt,
		interface: PROMPT,
		member: "Completed",
	});
	await context.bus.call({
		destination: "org.freedesktop.DBus",
		path: "/org/freedesktop/DBus",
		interface: "org.freedesktop.DBus",
		member: "AddMatch",
		signature: "s",
		body: [
			`type='signal',interface='${PROMPT}',member='Completed',path='${prompt}'`,
		],
	});
	await call(context, prompt, PROMPT, "Prompt", "s", [""]);
	const [dismissed, result] = (await completed) as [
		boolean,
		{ value: unknown },
	];
	if (dismissed) throw new Error("the Secret Service prompt was dismissed");
	return result.value;
}

async function unlock(context: Session, paths: readonly string[]) {
	if (paths.length === 0) return;
	if (!context.allowsPrompt) throw new Error("the Secret Service is locked");
	const [, prompt] = (await call(
		context,
		SERVICE_PATH,
		SERVICE,
		"Unlock",
		"ao",
		[paths],
	)) as [string[], string];
	await runPrompt(context, prompt);
}

// 一致する項目のpath。ロックされた項目は解錠してから返す。
async function search(
	context: Session,
	attributes: Record<string, string>,
): Promise<string[]> {
	const [unlocked, locked] = (await call(
		context,
		SERVICE_PATH,
		SERVICE,
		"SearchItems",
		"a{ss}",
		[attributes],
	)) as [string[], string[]];
	await unlock(context, locked);
	return [...unlocked, ...locked];
}

// 前の版は一致する項目が2つ以上あれば曖昧として失敗した。同じに扱う。
async function findOne(context: Session, account: string) {
	const paths = await search(context, attributesOf(account));
	if (paths.length > 1) throw new Error("ambiguous Secret Service items");
	return paths[0];
}

async function secretsOf(
	context: Session,
	paths: readonly string[],
): Promise<Map<string, string>> {
	if (paths.length === 0) return new Map();
	const [secrets] = (await call(
		context,
		SERVICE_PATH,
		SERVICE,
		"GetSecrets",
		"aoo",
		[paths, context.session],
	)) as [Record<string, [string, number[], number[], string]>];
	return new Map(
		Object.entries(secrets).map(([path, [, , value]]) => [
			path,
			Buffer.from(value).toString("utf8"),
		]),
	);
}

const secretStruct = (context: Session, secret: string) => [
	context.session,
	[],
	[...Buffer.from(secret, "utf8")],
	CONTENT_TYPE,
];

// 書き込む先のdefaultのcollection。無ければ作る（前の版と同じ）。ロックされていれば解錠する。
async function defaultCollection(context: Session): Promise<string> {
	const [alias] = (await call(
		context,
		SERVICE_PATH,
		SERVICE,
		"ReadAlias",
		"s",
		["default"],
	)) as [string];
	if (alias !== NO_PROMPT) {
		const [locked] = (await call(
			context,
			alias,
			"org.freedesktop.DBus.Properties",
			"Get",
			"ss",
			["org.freedesktop.Secret.Collection", "Locked"],
		)) as [{ value: unknown }];
		if (locked.value === true) await unlock(context, [alias]);
		return alias;
	}
	const [created, prompt] = (await call(
		context,
		SERVICE_PATH,
		SERVICE,
		"CreateCollection",
		"a{sv}s",
		[
			{
				"org.freedesktop.Secret.Collection.Label": {
					signature: "s",
					value: "Login",
				},
			},
			"default",
		],
	)) as [string, string];
	if (created !== NO_PROMPT) return created;
	const result = await runPrompt(context, prompt);
	if (typeof result !== "string" || result === NO_PROMPT)
		throw new Error("no default Secret Service collection");
	return result;
}

export function createSecretServiceDBus({
	address,
	uid,
	lock,
}: Options): SecretServiceStore {
	const withSession = async <T>(
		timeoutMs: number,
		allowsPrompt: boolean,
		use: (context: Session) => Promise<T>,
	): Promise<T> => {
		if (!address) throw new Error("no D-Bus session bus");
		const bus = await openBus(address, uid, timeoutMs);
		try {
			const [, session] = (await bus.call({
				destination: SECRETS,
				path: SERVICE_PATH,
				interface: SERVICE,
				member: "OpenSession",
				signature: "sv",
				body: ["plain", { signature: "s", value: "" }],
			})) as [unknown, string];
			return await use({ bus, session, allowsPrompt });
		} finally {
			bus.close();
		}
	};

	const operations = (allowsPrompt: boolean): CredentialStore => ({
		get: (account, timeoutMs) =>
			withSession(timeoutMs, allowsPrompt, async (context) => {
				const path = await findOne(context, account);
				if (path === undefined) return undefined;
				return (await secretsOf(context, [path])).get(path);
			}),
		set: (account, secret, timeoutMs) =>
			withSession(timeoutMs, allowsPrompt, async (context) => {
				const existing = await findOne(context, account);
				if (existing !== undefined) {
					await call(context, existing, ITEM, "SetSecret", "(oayays)", [
						secretStruct(context, secret),
					]);
					return;
				}
				const collection = await defaultCollection(context);
				const [, prompt] = (await call(
					context,
					collection,
					"org.freedesktop.Secret.Collection",
					"CreateItem",
					"a{sv}(oayays)b",
					[
						{
							[`${ITEM}.Label`]: {
								signature: "s",
								value: `keyring:${account}@${KEYCHAIN_SERVICE}`,
							},
							[`${ITEM}.Attributes`]: {
								signature: "a{ss}",
								value: attributesOf(account),
							},
						},
						secretStruct(context, secret),
						true,
					],
				)) as [string, string];
				await runPrompt(context, prompt);
			}),
		delete: (account, timeoutMs) =>
			withSession(timeoutMs, allowsPrompt, async (context) => {
				const path = await findOne(context, account);
				if (path === undefined) return;
				const [prompt] = (await call(context, path, ITEM, "Delete")) as [
					string,
				];
				await runPrompt(context, prompt);
			}),
	});

	// 解錠の確認が要る操作は始めずに失敗させる。確認を出してから上限時間で打ち切っても、提供者には確認が残り、
	// KWalletでは後の確認がその後ろで待ち続けるためである（correlation.md「実行環境」）。
	const withoutPrompt = operations(false);
	const checked =
		<A extends unknown[], T>(
			op: SecretServiceOperation,
			perform: (account: string, ...rest: A) => Promise<T>,
			timeoutOf: (rest: A) => number,
		) =>
		async (account: string, ...rest: A): Promise<T> => {
			const timeoutMs = timeoutOf(rest);
			const startedAt = Date.now();
			if (await lock.needsUnlock(op, account, timeoutMs))
				throw new Error("the Secret Service is locked");
			if (Date.now() - startedAt >= timeoutMs)
				throw new Error("Secret Service timed out");
			return perform(account, ...rest);
		};
	const noPromptStore: CredentialStore = {
		get: checked("get", withoutPrompt.get, ([ms]) => ms),
		set: checked("set", withoutPrompt.set, ([, ms]) => ms),
		delete: checked("delete", withoutPrompt.delete, ([ms]) => ms),
	};

	return {
		...operations(true),
		withoutUnlockPrompt: () => noPromptStore,
		provider: (timeoutMs) => lock.provider(timeoutMs),
		list: (timeoutMs) =>
			withSession(timeoutMs, true, async (context) => {
				const paths = await search(context, { service: KEYCHAIN_SERVICE });
				const secrets = await secretsOf(context, paths);
				const items: KeychainItem[] = [];
				for (const path of paths) {
					const [attributes] = (await call(
						context,
						path,
						"org.freedesktop.DBus.Properties",
						"Get",
						"ss",
						[ITEM, "Attributes"],
					)) as [{ value: Record<string, string> }];
					const account = attributes.value.username;
					const secret = secrets.get(path);
					if (account !== undefined && secret !== undefined)
						items.push({ account, secret });
				}
				return items;
			}),
	};
}
