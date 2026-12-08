import {
	createHash,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	type KeyObject,
	randomBytes,
	sign,
	X509Certificate,
} from "node:crypto";

// client-collection-control.md「転送口へ向ける設定」: 端末で作るCAと`127.0.0.1`の証明書。CLIは依存を足さないため、
// X.509のDERを自前で組む。形はLinux（OpenSSL）、macOS（Security.framework）、Windows（SChannel）のCodexが受け入れることを
// 実機で確かめたものであり、欄を変えるときは3つのOSで確かめ直す。

const CA_DAYS = 3650;
// macOSがserverの証明書に求める825日以下に収め、毎年の更新の経路を日常的に通す長さ。
const SERVER_DAYS = 397;
const DAY_MS = 86_400_000;

const lengthOf = (size: number): Buffer => {
	if (size < 0x80) return Buffer.from([size]);
	const bytes: number[] = [];
	for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
	return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...parts: readonly Uint8Array[]): Buffer => {
	const body = Buffer.concat(parts);
	return Buffer.concat([Buffer.from([tag]), lengthOf(body.length), body]);
};
const sequence = (...parts: readonly Uint8Array[]) => tlv(0x30, ...parts);
const octets = (...parts: readonly Uint8Array[]) => tlv(0x04, ...parts);
const oid = (dotted: string): Buffer => {
	const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
	const bytes = [first * 40 + second];
	for (const arc of rest) {
		const chunk = [arc & 0x7f];
		for (let value = arc >> 7; value > 0; value >>= 7)
			chunk.unshift((value & 0x7f) | 0x80);
		bytes.push(...chunk);
	}
	return tlv(0x06, Buffer.from(bytes));
};
// 最上位bitが立つ値は負の数と読まれるため、0を前に置く。
const integer = (bytes: Buffer) =>
	tlv(
		0x02,
		(bytes[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes,
	);
// UTCTimeは2049年までを表せる。CAの10年はその内に収まる。
const utcTime = (date: Date) =>
	tlv(
		0x17,
		Buffer.from(
			`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`,
			"ascii",
		),
	);
const nameOf = (commonName: string) =>
	sequence(
		tlv(0x31, sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName)))),
	);
const extension = (id: string, isCritical: boolean, value: Buffer) =>
	sequence(
		oid(id),
		...(isCritical ? [tlv(0x01, Buffer.from([0xff]))] : []),
		octets(value),
	);

const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));
const BASIC_CONSTRAINTS = "2.5.29.19";
const KEY_USAGE = "2.5.29.15";
const EXTENDED_KEY_USAGE = "2.5.29.37";
const SUBJECT_ALT_NAME = "2.5.29.17";
const SUBJECT_KEY_ID = "2.5.29.14";
const AUTHORITY_KEY_ID = "2.5.29.35";
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
// P-256の非圧縮の点の長さ。SPKIの末尾がこの点である。
const P256_POINT_BYTES = 65;

const spkiOf = (publicKey: KeyObject) =>
	publicKey.export({ type: "spki", format: "der" });
const keyIdOf = (spki: Buffer) =>
	createHash("sha1")
		.update(spki.subarray(spki.length - P256_POINT_BYTES))
		.digest();

type CertificateInput = {
	subject: string;
	issuer: string;
	spki: Buffer;
	issuerSpki: Buffer;
	signingKey: KeyObject;
	days: number;
	nowMs: number;
	extensions: readonly Buffer[];
};

function certificate(input: CertificateInput): string {
	const serial = randomBytes(16);
	// 正の数で、先頭が0にならない通し番号にする。
	serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x40;
	const tbs = sequence(
		tlv(0xa0, integer(Buffer.from([2]))),
		integer(serial),
		ECDSA_SHA256,
		nameOf(input.issuer),
		// 時計のずれた端末でも有効になるよう、開始を1日前にする。有効期間の長さは`days`に収める。
		sequence(
			utcTime(new Date(input.nowMs - DAY_MS)),
			utcTime(new Date(input.nowMs + (input.days - 1) * DAY_MS)),
		),
		nameOf(input.subject),
		input.spki,
		tlv(
			0xa3,
			sequence(
				...input.extensions,
				extension(SUBJECT_KEY_ID, false, octets(keyIdOf(input.spki))),
				extension(
					AUTHORITY_KEY_ID,
					false,
					sequence(tlv(0x80, keyIdOf(input.issuerSpki))),
				),
			),
		),
	);
	const signature = sign("sha256", tbs, {
		key: input.signingKey,
		dsaEncoding: "der",
	});
	const der = sequence(
		tbs,
		ECDSA_SHA256,
		tlv(0x03, Buffer.from([0]), signature),
	);
	const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
	return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const pemOf = (privateKey: KeyObject) =>
	privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export type Authority = { cert: string; key: string };
export type ServerCertificate = { cert: string; key: string };

const CA_NAME = "Harnessforce local forwarder CA";
const SERVER_NAME = "127.0.0.1";

export function createAuthority(nowMs: number): Authority {
	const { privateKey, publicKey } = newKey();
	const spki = spkiOf(publicKey);
	return {
		key: pemOf(privateKey),
		cert: certificate({
			subject: CA_NAME,
			issuer: CA_NAME,
			spki,
			issuerSpki: spki,
			signingKey: privateKey,
			days: CA_DAYS,
			nowMs,
			extensions: [
				extension(
					BASIC_CONSTRAINTS,
					true,
					sequence(tlv(0x01, Buffer.from([0xff]))),
				),
				// keyCertSignとcRLSign。
				extension(KEY_USAGE, true, tlv(0x03, Buffer.from([1, 0x06]))),
			],
		}),
	};
}

/** 同じCAで`127.0.0.1`の証明書を作る。CAの鍵が読めなければ例外を投げる。 */
export function createServerCertificate(
	authority: Authority,
	nowMs: number,
): ServerCertificate {
	const signingKey = createPrivateKey(authority.key);
	const { privateKey, publicKey } = newKey();
	return {
		key: pemOf(privateKey),
		cert: certificate({
			subject: SERVER_NAME,
			issuer: CA_NAME,
			spki: spkiOf(publicKey),
			issuerSpki: spkiOf(createPublicKey(signingKey)),
			signingKey,
			days: SERVER_DAYS,
			nowMs,
			extensions: [
				extension(BASIC_CONSTRAINTS, true, sequence()),
				// digitalSignature。
				extension(KEY_USAGE, true, tlv(0x03, Buffer.from([7, 0x80]))),
				extension(EXTENDED_KEY_USAGE, false, sequence(oid(SERVER_AUTH))),
				extension(
					SUBJECT_ALT_NAME,
					false,
					sequence(tlv(0x87, Buffer.from([127, 0, 0, 1]))),
				),
			],
		}),
	};
}

/** 証明書の残りの有効期間（ms）。読めない証明書はundefined。 */
export function remainingValidityMs(
	cert: string,
	nowMs: number,
): number | undefined {
	try {
		return Date.parse(new X509Certificate(cert).validTo) - nowMs;
	} catch {
		return undefined;
	}
}

/** serverの証明書が、このCAの鍵で署名されているか。 */
export function isIssuedBy(cert: string, authorityCert: string): boolean {
	try {
		return new X509Certificate(cert).verify(
			new X509Certificate(authorityCert).publicKey,
		);
	} catch {
		return false;
	}
}
