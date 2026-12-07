import { decodeMessage, type Field } from "../../src/forward/otlp.js";

// OTLPのprotobufを手で組む道具と、出力を読む道具。組む側は`src/forward/otlp.ts`の書き込みを使わず、
// wire formatを独立に書く。読み書きの同じ誤りが、testの入力と期待の両方に入らないようにするためである。

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytes(...parts: (Uint8Array | number[])[]): Uint8Array {
	return Uint8Array.from(parts.flatMap((part) => [...part]));
}

function varint(value: number): number[] {
	const out: number[] = [];
	let rest = value;
	while (rest > 0x7f) {
		out.push((rest & 0x7f) | 0x80);
		rest >>>= 7;
	}
	out.push(rest);
	return out;
}

export const len = (number: number, value: Uint8Array): Uint8Array =>
	bytes(varint((number << 3) | 2), varint(value.length), value);
export const str = (number: number, value: string): Uint8Array =>
	len(number, encoder.encode(value));
export const int = (number: number, value: number): Uint8Array =>
	bytes(varint(number << 3), varint(value));
export const fixed64 = (number: number, low: number): Uint8Array =>
	bytes(varint((number << 3) | 1), [low, 0, 0, 0, 0, 0, 0, 0]);
export const fixed32 = (number: number, low: number): Uint8Array =>
	bytes(varint((number << 3) | 5), [low, 0, 0, 0]);

/** KeyValue{key, AnyValue{string_value}}を、`number`のfieldとして組む。 */
export const attr = (number: number, key: string, value: string): Uint8Array =>
	len(number, bytes(str(1, key), len(2, str(1, value))));
/** KeyValue{key, AnyValue{int_value}}。 */
export const intAttr = (
	number: number,
	key: string,
	value: number,
): Uint8Array => len(number, bytes(str(1, key), len(2, int(3, value))));

export const TRACE_ID = Uint8Array.from(
	{ length: 16 },
	(_, index) => index + 1,
);
export const SPAN_ID = Uint8Array.from({ length: 8 }, (_, index) => index + 1);

/** 要求{1: Resource*{1: Resource, 2: Scope*{1: InstrumentationScope, 2: record*}}}。 */
export function request(
	resource: Uint8Array,
	scope: Uint8Array,
	records: Uint8Array[],
): Uint8Array {
	return len(
		1,
		bytes(
			len(1, resource),
			len(2, bytes(len(1, scope), ...records.map((record) => len(2, record)))),
		),
	);
}

export type Decoded = { key: string; value: string | undefined };

const text = (fields: Field[], number: number): string | undefined => {
	const field = fields.findLast((candidate) => candidate.number === number);
	return field ? decoder.decode(field.value) : undefined;
};

/** `number`のfieldのKeyValueを、keyとstringの値（stringでなければundefined）で読む。 */
export function attributesOf(message: Uint8Array, number: number): Decoded[] {
	return decodeMessage(message)
		.filter((field) => field.number === number)
		.map((field) => {
			const keyValue = decodeMessage(field.value);
			const anyValue = keyValue.findLast((candidate) => candidate.number === 2);
			return {
				key: text(keyValue, 1) ?? "",
				value: anyValue ? text(decodeMessage(anyValue.value), 1) : undefined,
			};
		});
}

export const children = (message: Uint8Array, number: number): Uint8Array[] =>
	decodeMessage(message)
		.filter((field) => field.number === number)
		.map((field) => field.value);

export const numbersOf = (message: Uint8Array): number[] =>
	decodeMessage(message).map((field) => field.number);

export const stringField = (
	message: Uint8Array,
	number: number,
): string | undefined => text(decodeMessage(message), number);

export type DecodedGroup = {
	resource: Uint8Array;
	scopes: { scope: Uint8Array; records: Uint8Array[] }[];
};

/** 要求を、resourceとscopeの単位に分けて読む。 */
export function groupsOf(body: Uint8Array): DecodedGroup[] {
	return children(body, 1).map((entry) => ({
		resource: children(entry, 1)[0] ?? new Uint8Array(0),
		scopes: children(entry, 2).map((scoped) => ({
			scope: children(scoped, 1)[0] ?? new Uint8Array(0),
			records: children(scoped, 2),
		})),
	}));
}

export const recordsOf = (body: Uint8Array): Uint8Array[] =>
	groupsOf(body).flatMap((group) =>
		group.scopes.flatMap((scope) => scope.records),
	);

export const contains = (body: Uint8Array, needle: string): boolean =>
	Buffer.from(body).includes(needle);
