import {
	createHash,
	createPublicKey,
	generateKeyPairSync,
	randomBytes,
	sign,
} from "node:crypto";

// 試作: 端末で作るCAと`127.0.0.1`の証明書。specの要件（CAはbasicConstraintsのCAで10年、serverの証明書は
// subjectAltNameにIPの127.0.0.1、extendedKeyUsageにserverAuth、ECDSAのP-256、SHA-256、397日）の形をDERで組む。

const len = (n) => {
	if (n < 0x80) return Buffer.from([n]);
	const bytes = [];
	for (let rest = n; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
	return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, ...parts) => {
	const body = Buffer.concat(parts);
	return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const oid = (dotted) => {
	const [first, second, ...rest] = dotted.split(".").map(Number);
	const bytes = [first * 40 + second];
	for (const arc of rest) {
		const chunk = [arc & 0x7f];
		for (let value = arc >> 7; value > 0; value >>= 7)
			chunk.unshift((value & 0x7f) | 0x80);
		bytes.push(...chunk);
	}
	return tlv(0x06, Buffer.from(bytes));
};
const integer = (bytes) =>
	tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const utcTime = (date) =>
	tlv(
		0x17,
		Buffer.from(
			`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`,
			"ascii",
		),
	);
const name = (commonName) =>
	seq(set(seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
const extension = (id, isCritical, value) =>
	seq(
		oid(id),
		...(isCritical ? [tlv(0x01, Buffer.from([0xff]))] : []),
		tlv(0x04, value),
	);
const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const DAY_MS = 86_400_000;

const spkiOf = (publicKey) => publicKey.export({ type: "spki", format: "der" });
// subjectPublicKeyのbit列（SPKIの最後のBIT STRINGの中身）のSHA-1。P-256の非圧縮の点は65 byte。
const keyId = (spki) =>
	createHash("sha1")
		.update(spki.subarray(spki.length - 65))
		.digest();

function certificate({
	subject,
	issuer,
	spki,
	issuerSpki,
	signingKey,
	days,
	extensions,
	now,
}) {
	const serial = randomBytes(16);
	serial[0] &= 0x7f;
	serial[0] |= 0x40;
	const tbs = seq(
		tlv(0xa0, integer(Buffer.from([2]))),
		integer(serial),
		ECDSA_SHA256,
		name(issuer),
		// 時計のずれた端末でも有効になるよう、開始を1日前にする。
		seq(
			utcTime(new Date(now - DAY_MS)),
			utcTime(new Date(now + (days - 1) * DAY_MS)),
		),
		name(subject),
		spki,
		tlv(
			0xa3,
			seq(
				...extensions,
				extension("2.5.29.14", false, tlv(0x04, keyId(spki))),
				extension("2.5.29.35", false, seq(tlv(0x80, keyId(issuerSpki)))),
			),
		),
	);
	const signature = sign("sha256", tbs, {
		key: signingKey,
		dsaEncoding: "der",
	});
	const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), signature));
	return `-----BEGIN CERTIFICATE-----\n${der
		.toString("base64")
		.match(/.{1,64}/g)
		.join("\n")}\n-----END CERTIFICATE-----\n`;
}

const pemKey = (privateKey) =>
	privateKey.export({ type: "pkcs8", format: "pem" });
const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" });

export function createCa(commonName, now = Date.now()) {
	const { privateKey, publicKey } = newKey();
	const spki = spkiOf(publicKey);
	return {
		key: pemKey(privateKey),
		cert: certificate({
			subject: commonName,
			issuer: commonName,
			spki,
			issuerSpki: spki,
			signingKey: privateKey,
			days: 3650,
			now,
			extensions: [
				// cA TRUE
				extension("2.5.29.19", true, seq(tlv(0x01, Buffer.from([0xff])))),
				// keyCertSign, cRLSign
				extension("2.5.29.15", true, tlv(0x03, Buffer.from([1, 0x06]))),
			],
		}),
		commonName,
	};
}

export function createServerCertificate(ca, now = Date.now()) {
	const { privateKey, publicKey } = newKey();
	return {
		key: pemKey(privateKey),
		cert: certificate({
			subject: "127.0.0.1",
			issuer: ca.commonName,
			spki: spkiOf(publicKey),
			issuerSpki: spkiOf(createPublicKey(ca.key)),
			signingKey: ca.key,
			days: 397,
			now,
			extensions: [
				extension("2.5.29.19", true, seq()),
				// digitalSignature
				extension("2.5.29.15", true, tlv(0x03, Buffer.from([7, 0x80]))),
				extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))),
				// iPAddress 127.0.0.1
				extension(
					"2.5.29.17",
					false,
					seq(tlv(0x87, Buffer.from([127, 0, 0, 1]))),
				),
			],
		}),
	};
}
