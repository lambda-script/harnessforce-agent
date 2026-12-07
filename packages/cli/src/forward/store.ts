import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { envValue } from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";
import { writeFileAtomic } from "../insights/store.js";
import {
	type Authority,
	createAuthority,
	createServerCertificate,
	isIssuedBy,
	remainingValidityMs,
	type ServerCertificate,
} from "./x509.js";

// client-collection-control.md「転送口の置き場所」: CA、serverの証明書、token、lock、logを置くdirectory。

export const forwardDir = (homeDir: string) =>
	join(homeDir, ".harnessforce", "forward");

export const forwardPaths = (homeDir: string) => {
	const dir = forwardDir(homeDir);
	return {
		dir,
		caCert: join(dir, "ca.pem"),
		caKey: join(dir, "ca-key.pem"),
		serverCert: join(dir, "server.pem"),
		serverKey: join(dir, "server-key.pem"),
		token: join(dir, "token"),
		lock: join(dir, "forward.lock"),
		log: join(dir, "forward.log"),
	};
};

export type Platform = { platform: NodeJS.Platform; env: Env };

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const ICACLS_TIMEOUT_MS = 5_000;

const icacls = (env: Env, args: readonly string[]) =>
	new Promise<string | undefined>((resolve) => {
		const root = envValue(env, "SystemRoot", "win32") ?? "C:\\Windows";
		execFile(
			join(root, "System32", "icacls.exe"),
			[...args],
			{ encoding: "utf8", timeout: ICACLS_TIMEOUT_MS, windowsHide: true },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});

const windowsUser = (env: Env): string | undefined => {
	const name = envValue(env, "USERNAME", "win32");
	const domain = envValue(env, "USERDOMAIN", "win32");
	return name && domain ? `${domain}\\${name}` : undefined;
};

/**
 * `icacls <path>`の出力から、ACEのaccountを取り出す。1行目は`<path> <account>:(<権限>)`、続きは`<account>:(<権限>)`で、
 * 空行の後は件数の行である。pathに空白や`:`があっても読めるよう、1行目からpathを先に除く。
 */
export function parseIcaclsAccounts(output: string, path: string): string[] {
	const accounts: string[] = [];
	const lines = output.split(/\r?\n/);
	for (const [index, line] of lines.entries()) {
		if (line.trim() === "") break;
		const entry = index === 0 ? line.slice(path.length) : line;
		const end = entry.indexOf(":(");
		if (end > 0) accounts.push(entry.slice(0, end).trim());
	}
	return accounts;
}

type Exposure = "private" | "open" | "unknown";

// 利用者以外が読めるか。確かめられない場合はunknown。
async function exposureOf(
	path: string,
	{ platform, env }: Platform,
): Promise<Exposure> {
	if (platform !== "win32") {
		const info = await stat(path).catch(() => undefined);
		if (info === undefined) return "unknown";
		return (info.mode & 0o077) !== 0 ? "open" : "private";
	}
	const user = windowsUser(env)?.toLowerCase();
	const output = await icacls(env, [path]);
	if (user === undefined || output === undefined) return "unknown";
	const accounts = parseIcaclsAccounts(output, path);
	if (accounts.length === 0) return "unknown";
	return accounts.some((account) => account.toLowerCase() !== user)
		? "open"
		: "private";
}

// Windowsでは、継承を切り、利用者だけにfull controlを与える。下のfileはこのACLを継承する。
async function restrict(dir: string, { platform, env }: Platform) {
	if (platform !== "win32") {
		await chmod(dir, DIR_MODE);
		return;
	}
	const user = windowsUser(env);
	if (user === undefined) return;
	await icacls(env, [
		dir,
		"/inheritance:r",
		"/grant:r",
		`${user}:(OI)(CI)F`,
		"/T",
		"/C",
	]);
}

export type Material = {
	authority: Authority;
	server: ServerCertificate;
	token: string;
};

const read = (path: string) => readFile(path, "utf8").catch(() => undefined);

/** 置き場所のfileを読む。どれかが欠けていればundefined。 */
export async function readMaterial(
	homeDir: string,
): Promise<Material | undefined> {
	const p = forwardPaths(homeDir);
	const [caCert, caKey, serverCert, serverKey, token] = await Promise.all(
		[p.caCert, p.caKey, p.serverCert, p.serverKey, p.token].map(read),
	);
	if (!caCert || !caKey || !serverCert || !serverKey || !token?.trim())
		return undefined;
	return {
		authority: { cert: caCert, key: caKey },
		server: { cert: serverCert, key: serverKey },
		token: token.trim(),
	};
}

/** tokenとCAの証明書だけを読む（helperとhookは鍵を読まない）。 */
export async function readClientMaterial(
	homeDir: string,
): Promise<{ caCert: string; token: string } | undefined> {
	const p = forwardPaths(homeDir);
	const [caCert, token] = await Promise.all([p.caCert, p.token].map(read));
	return caCert && token?.trim() ? { caCert, token: token.trim() } : undefined;
}

async function forwardDirExposure(
	homeDir: string,
	os: Platform,
): Promise<Exposure> {
	const p = forwardPaths(homeDir);
	const targets =
		os.platform === "win32" ? [p.dir] : [p.dir, p.token, p.caKey, p.serverKey];
	const found = await Promise.all(targets.map((path) => exposureOf(path, os)));
	if (found.includes("open")) return "open";
	return found.includes("unknown") ? "unknown" : "private";
}

/**
 * 置き場所が利用者だけのものかを確かめる（「転送口の置き場所」）。転送口、helper、hookが起動のたびに呼ぶ。
 * directoryと、tokenとCAの鍵のfileを見る。確かめられない場合も、利用者だけとは認めない。
 */
export async function isForwardDirPrivate(
	homeDir: string,
	os: Platform,
): Promise<boolean> {
	return (await forwardDirExposure(homeDir, os)) === "private";
}

async function writeAll(
	homeDir: string,
	files: readonly (readonly [string, string])[],
	os: Platform,
): Promise<void> {
	const { dir } = forwardPaths(homeDir);
	await mkdir(dir, { recursive: true, mode: DIR_MODE });
	await restrict(dir, os);
	for (const [path, content] of files) await writeFileAtomic(path, content);
	// 書いた後に権限を読み直し、利用者以外が読めれば書き直す。
	if ((await forwardDirExposure(homeDir, os)) !== "open") return;
	await restrict(dir, os);
	if (os.platform !== "win32")
		for (const [path] of files) await chmod(path, FILE_MODE);
	// 確かめられない場合は書いたままにする。転送口とhelperが、起動のたびに確かめて、満たさなければ起動しない。
	if ((await forwardDirExposure(homeDir, os)) === "open")
		throw new Error("the forwarder directory is readable by other users");
}

const TOKEN_BYTES = 32;
const newToken = () => randomBytes(TOKEN_BYTES).toString("base64url");

export type PreparedMaterial = {
	// CAを作り直した。起動中のCodexは新しいCAの証明書を検証できないため、loginが再起動を案内する。
	replacedAuthority: boolean;
};

/**
 * `harnessforce login`が呼ぶ。CAとその鍵が読めればそのまま使い、serverの証明書とtokenだけを欠けていれば作る。
 * CAを作り直すのは、CAのfileか鍵が失われた、または読めない場合だけである（「転送口へ向ける設定」）。
 */
export async function prepareMaterial(
	homeDir: string,
	os: Platform,
	nowMs: number,
): Promise<PreparedMaterial> {
	const p = forwardPaths(homeDir);
	const [caCert, caKey, serverCert, serverKey, token] = await Promise.all(
		[p.caCert, p.caKey, p.serverCert, p.serverKey, p.token].map(read),
	);
	const existing = caCert && caKey ? { cert: caCert, key: caKey } : undefined;
	const reissued = existing && tryServerCertificate(existing, nowMs);
	const hadAuthority = caCert !== undefined || caKey !== undefined;
	const authority = reissued ? existing : createAuthority(nowMs);
	const isServerUsable =
		reissued !== undefined &&
		serverCert !== undefined &&
		serverKey !== undefined &&
		isIssuedBy(serverCert, authority.cert) &&
		(remainingValidityMs(serverCert, nowMs) ?? 0) > RENEW_BEFORE_MS;
	const server = isServerUsable
		? { cert: serverCert, key: serverKey }
		: (reissued ?? createServerCertificate(authority, nowMs));
	await writeAll(
		homeDir,
		[
			[p.caCert, authority.cert],
			[p.caKey, authority.key],
			[p.serverCert, server.cert],
			[p.serverKey, server.key],
			// tokenを作り直すのはloginだけである。転送口が起動し直しても、Codexが前に得たtokenを使い続けられる。
			[p.token, `${token?.trim() || newToken()}\n`],
		],
		os,
	);
	return { replacedAuthority: hadAuthority && !reissued };
}

function tryServerCertificate(
	authority: Authority,
	nowMs: number,
): ServerCertificate | undefined {
	try {
		return createServerCertificate(authority, nowMs);
	} catch {
		return undefined;
	}
}

// serverの証明書を、残りがこの期間を切ったら同じCAで作り直す。
const RENEW_BEFORE_MS = 30 * 86_400_000;

/**
 * 転送口が起動時に呼ぶ。serverの証明書の残りが30日未満、または読めなければ、同じCAで作り直して書く。CAは作り直さない。
 * 起動中のCodexはCAを1回しか読まず、新しいCAの証明書を検証できないためである。
 */
export async function materialForServing(
	homeDir: string,
	os: Platform,
	nowMs: number,
): Promise<Material | undefined> {
	const material = await readMaterial(homeDir);
	if (!material) return undefined;
	const remaining = remainingValidityMs(material.server.cert, nowMs);
	if (
		remaining !== undefined &&
		remaining >= RENEW_BEFORE_MS &&
		isIssuedBy(material.server.cert, material.authority.cert)
	)
		return material;
	const server = tryServerCertificate(material.authority, nowMs);
	if (!server) return undefined;
	const p = forwardPaths(homeDir);
	await writeAll(
		homeDir,
		[
			[p.serverCert, server.cert],
			[p.serverKey, server.key],
		],
		os,
	);
	return { ...material, server };
}
