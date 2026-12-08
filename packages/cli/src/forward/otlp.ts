import {
	type AttributeRules,
	type ContentChoice,
	FORWARD_ATTRIBUTES,
	type ForwardAttributes,
	REPLACED_VALUE,
} from "./attributes.js";

// OTLP/HTTPのprotobuf（`ExportLogsServiceRequest`、`ExportTraceServiceRequest`、`ExportMetricsServiceRequest`）の
// 最小の読み書き。CLIは依存を増やさないため、wire formatを自前で読む。
//
// messageは、field番号と元のbytesの並びとして扱う。読むときは知らないfieldもbytesのまま保ち、書き戻せば元と同じbytesになる。
// 送る要求を組むとき（`buildRequest`）は逆に、残すと決めたfieldだけを書く。OTLPに後から足されるfieldが
// 本文を運ばないことを、確かめる前に仮定しないためである。

export type Signal = "logs" | "traces" | "metrics";

/** 1件のlog record、span、metric。resourceとscopeへの参照を持つ（送り直すときに同じresource/scopeでまとめる）。 */
export type OtlpRecord = {
	signal: Signal;
	/** logsは属性`event.name`（無ければLogRecordのevent_name、どちらも無ければ""）、tracesはspan名、metricsはmetric名。 */
	name: string;
	/** recordの属性`conversation.id`（metricsはdata pointの属性。data pointごとに違えば undefined）。 */
	conversationId: string | undefined;
	/** logsとtracesのtrace_idの16進（空や全0はundefined）。metricsはundefined。 */
	traceId: string | undefined;
	/** 見積もりのbyte数（保持の上限に使う）。 */
	size: number;
	/** 元のResourceのmessage。同じ要求の同じresourceのrecordは、同じobjectを共有する。 */
	resource: Uint8Array;
	/** 元のInstrumentationScopeのmessage。 */
	scope: Uint8Array;
	/** 元のLogRecord、Span、Metricのmessage。 */
	payload: Uint8Array;
};

const VARINT = 0;
const FIXED64 = 1;
const LENGTH_DELIMITED = 2;
const FIXED32 = 5;
type WireType =
	| typeof VARINT
	| typeof FIXED64
	| typeof LENGTH_DELIMITED
	| typeof FIXED32;

/** messageの1つのfield。`raw`はtagを含む元のbytes、`value`はlength-delimitedなら中身、他はtagの後ろのbytes。 */
export type Field = {
	number: number;
	wireType: WireType;
	raw: Uint8Array;
	value: Uint8Array;
};

const EMPTY = new Uint8Array(0);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

function byteAt(bytes: Uint8Array, offset: number): number {
	const byte = bytes[offset];
	if (byte === undefined) throw new Error("OTLP body is truncated");
	return byte;
}

function skipVarint(bytes: Uint8Array, offset: number): number {
	for (let length = 1; length <= 10; length += 1) {
		if (byteAt(bytes, offset + length - 1) < 0x80) return offset + length;
	}
	throw new Error("OTLP body has a varint longer than 10 bytes");
}

// tagとlengthにだけ使う。bit演算は32 bitで桁が落ちるため、乗算で読む。
function readVarint(
	bytes: Uint8Array,
	offset: number,
): { value: number; next: number } {
	const next = skipVarint(bytes, offset);
	let value = 0;
	for (let index = next - 1; index >= offset; index -= 1) {
		value = value * 128 + (byteAt(bytes, index) & 0x7f);
	}
	if (!Number.isSafeInteger(value)) {
		throw new Error("OTLP body has a tag or a length that is too large");
	}
	return { value, next };
}

function toWireType(value: number): WireType {
	if (
		value === VARINT ||
		value === FIXED64 ||
		value === LENGTH_DELIMITED ||
		value === FIXED32
	) {
		return value;
	}
	// 3と4（group）はproto3に無く、OTLPは使わない。
	throw new Error(`OTLP body has an unsupported wire type ${value}`);
}

/** messageをfieldの並びへ分ける。読めないbytesは例外を投げる。 */
export function decodeMessage(bytes: Uint8Array): Field[] {
	const fields: Field[] = [];
	let offset = 0;
	while (offset < bytes.length) {
		const tag = readVarint(bytes, offset);
		const number = Math.floor(tag.value / 8);
		const wireType = toWireType(tag.value % 8);
		if (number === 0) throw new Error("OTLP body has the field number 0");

		let valueStart = tag.next;
		let end: number;
		if (wireType === VARINT) {
			end = skipVarint(bytes, valueStart);
		} else if (wireType === FIXED64) {
			end = valueStart + 8;
		} else if (wireType === FIXED32) {
			end = valueStart + 4;
		} else {
			const length = readVarint(bytes, valueStart);
			valueStart = length.next;
			end = valueStart + length.value;
		}
		if (end > bytes.length) throw new Error("OTLP body is truncated");

		fields.push({
			number,
			wireType,
			raw: bytes.subarray(offset, end),
			value: bytes.subarray(valueStart, end),
		});
		offset = end;
	}
	return fields;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const joined = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		joined.set(part, offset);
		offset += part.length;
	}
	return joined;
}

/** fieldの並びをmessageへ戻す。`decodeMessage`の結果をそのまま渡せば、元と同じbytesになる。 */
export function encodeMessage(fields: readonly Field[]): Uint8Array {
	return concat(fields.map((field) => field.raw));
}

function encodeVarint(value: number): number[] {
	const bytes: number[] = [];
	let rest = value;
	while (rest >= 128) {
		bytes.push((rest % 128) | 0x80);
		rest = Math.floor(rest / 128);
	}
	bytes.push(rest);
	return bytes;
}

/** length-delimitedのfieldを作る。 */
export function lengthDelimitedField(number: number, value: Uint8Array): Field {
	const header = Uint8Array.from([
		...encodeVarint(number * 8 + LENGTH_DELIMITED),
		...encodeVarint(value.length),
	]);
	return {
		number,
		wireType: LENGTH_DELIMITED,
		raw: concat([header, value]),
		value,
	};
}

// 中身をmessageやstringとして読むfieldが別のwire typeで届いた要求は、形が違うため読めないものとする。
function messagesOf(fields: readonly Field[], number: number): Uint8Array[] {
	const values: Uint8Array[] = [];
	for (const field of fields) {
		if (field.number !== number) continue;
		if (field.wireType !== LENGTH_DELIMITED) {
			throw new Error(`OTLP field ${number} is not length-delimited`);
		}
		values.push(field.value);
	}
	return values;
}

// 同じfieldが重ねて届いたら、protobufの規則どおり最後の値を採る。
function lastOf(
	fields: readonly Field[],
	number: number,
): Uint8Array | undefined {
	return messagesOf(fields, number).at(-1);
}

function stringOf(fields: readonly Field[], number: number): string {
	const value = lastOf(fields, number);
	return value ? utf8.decode(value) : "";
}

type Attribute = { key: string; field: Field; value: Uint8Array | undefined };

function readAttributes(fields: readonly Field[], number: number): Attribute[] {
	return fields
		.filter((field) => field.number === number)
		.map((field) => {
			if (field.wireType !== LENGTH_DELIMITED) {
				throw new Error(`OTLP field ${number} is not length-delimited`);
			}
			const keyValue = decodeMessage(field.value);
			return {
				key: stringOf(keyValue, 1),
				field,
				value: lastOf(keyValue, 2),
			};
		});
}

// AnyValueのstring_value（field 1）だけを読む。数や配列の値はsessionの識別子として扱わない。
function stringValue(
	attributes: readonly Attribute[],
	key: string,
): string | undefined {
	const attribute = attributes.find((candidate) => candidate.key === key);
	if (!attribute?.value) return undefined;
	const text = lastOf(decodeMessage(attribute.value), 1);
	return text && text.length > 0 ? utf8.decode(text) : undefined;
}

function traceIdOf(
	fields: readonly Field[],
	number: number,
): string | undefined {
	const id = lastOf(fields, number);
	if (!id || id.every((byte) => byte === 0)) return undefined;
	return Buffer.from(id).toString("hex");
}

/** metricのdata（gauge、sum、histogram、exponential histogram、summary）ごとの、残すfieldと属性の位置。 */
type MetricData = {
	kept: KeptFields;
	pointAttributes: number;
	pointKept: KeptFields;
};
type KeptFields = ReadonlyMap<number, readonly WireType[]>;

const kept = (...entries: [number, ...WireType[]][]): KeptFields =>
	new Map(entries.map(([number, ...wireTypes]) => [number, wireTypes]));

// NumberDataPoint: 時刻（2、3）、値（4はdouble、6はsfixed64）、flags（8）。exemplars（5）はtraceのIDと属性を持つため残さない。
const NUMBER_POINT = kept(
	[2, FIXED64],
	[3, FIXED64],
	[4, FIXED64],
	[6, FIXED64],
	[8, VARINT],
);

// 鍵はMetricのfield番号。どれもdata pointsはfield 1で、temporality（2）とis_monotonic（3）を残す。
// 繰り返しの数値（bucket_countsなど）はpackedとそうでない形のどちらでも届きうる。
const METRIC_DATA: ReadonlyMap<number, MetricData> = new Map([
	[5, { kept: kept(), pointAttributes: 7, pointKept: NUMBER_POINT }],
	[
		7,
		{
			kept: kept([2, VARINT], [3, VARINT]),
			pointAttributes: 7,
			pointKept: NUMBER_POINT,
		},
	],
	[
		9,
		{
			kept: kept([2, VARINT]),
			pointAttributes: 9,
			pointKept: kept(
				[2, FIXED64],
				[3, FIXED64],
				[4, FIXED64],
				[5, FIXED64],
				[6, LENGTH_DELIMITED, FIXED64],
				[7, LENGTH_DELIMITED, FIXED64],
				[10, VARINT],
				[11, FIXED64],
				[12, FIXED64],
			),
		},
	],
	[
		10,
		{
			kept: kept([2, VARINT]),
			pointAttributes: 1,
			pointKept: kept(
				[2, FIXED64],
				[3, FIXED64],
				[4, FIXED64],
				[5, FIXED64],
				[6, VARINT],
				[7, FIXED64],
				[8, LENGTH_DELIMITED],
				[9, LENGTH_DELIMITED],
				[10, VARINT],
				[12, FIXED64],
				[13, FIXED64],
				[14, FIXED64],
			),
		},
	],
	[
		11,
		{
			kept: kept(),
			pointAttributes: 7,
			pointKept: kept(
				[2, FIXED64],
				[3, FIXED64],
				[4, FIXED64],
				[5, FIXED64],
				[6, LENGTH_DELIMITED],
				[8, VARINT],
			),
		},
	],
]);

function dataPointsOf(
	metric: readonly Field[],
): { data: MetricData; points: Uint8Array[] }[] {
	return metric.flatMap((field) => {
		const data = METRIC_DATA.get(field.number);
		if (!data) return [];
		if (field.wireType !== LENGTH_DELIMITED) {
			throw new Error(`OTLP field ${field.number} is not length-delimited`);
		}
		return [{ data, points: messagesOf(decodeMessage(field.value), 1) }];
	});
}

// data pointがすべて同じ`conversation.id`を持つときだけ、そのmetricのsessionが決まる。
function metricConversationId(metric: readonly Field[]): string | undefined {
	const ids = dataPointsOf(metric).flatMap(({ data, points }) =>
		points.map((point) =>
			stringValue(
				readAttributes(decodeMessage(point), data.pointAttributes),
				"conversation.id",
			),
		),
	);
	const [first] = ids;
	return ids.every((id) => id === first) ? first : undefined;
}

function toRecord(
	signal: Signal,
	resource: Uint8Array,
	scope: Uint8Array,
	payload: Uint8Array,
): OtlpRecord {
	const fields = decodeMessage(payload);
	const base = { signal, size: payload.length, resource, scope, payload };
	if (signal === "logs") {
		const attributes = readAttributes(fields, 6);
		return {
			...base,
			name: stringValue(attributes, "event.name") ?? stringOf(fields, 12),
			conversationId: stringValue(attributes, "conversation.id"),
			traceId: traceIdOf(fields, 9),
		};
	}
	if (signal === "traces") {
		return {
			...base,
			name: stringOf(fields, 5),
			conversationId: stringValue(readAttributes(fields, 9), "conversation.id"),
			traceId: traceIdOf(fields, 1),
		};
	}
	return {
		...base,
		name: stringOf(fields, 1),
		conversationId: metricConversationId(fields),
		traceId: undefined,
	};
}

/** 要求のbodyをrecordへ分ける。読めないbodyは例外を投げる。 */
export function splitRequest(signal: Signal, body: Uint8Array): OtlpRecord[] {
	// 3つの要求は同じ形を持つ: 要求{1: Resource*{1: Resource, 2: Scope*{1: InstrumentationScope, 2: record}}}。
	const records: OtlpRecord[] = [];
	for (const resourceEntry of messagesOf(decodeMessage(body), 1)) {
		const resourceFields = decodeMessage(resourceEntry);
		// recordは要求より長く保持される。要求のbody全体を道連れにしないよう、切り出して持つ。
		const resource = (lastOf(resourceFields, 1) ?? EMPTY).slice();
		readAttributes(decodeMessage(resource), 1);
		for (const scopeEntry of messagesOf(resourceFields, 2)) {
			const scopeFields = decodeMessage(scopeEntry);
			const scope = (lastOf(scopeFields, 1) ?? EMPTY).slice();
			decodeMessage(scope);
			for (const payload of messagesOf(scopeFields, 2)) {
				records.push(toRecord(signal, resource, scope, payload.slice()));
			}
		}
	}
	return records;
}

function ruleOf<Rule>(
	rules: { readonly [name: string]: Rule },
	name: string,
): Rule | undefined {
	// `constructor`のような名前がprototypeの値に当たらないよう、自身の鍵だけを見る。
	return Object.hasOwn(rules, name) ? rules[name] : undefined;
}

function replacedAttribute(number: number, key: string): Field {
	const anyValue = lengthDelimitedField(1, utf8Encoder.encode(REPLACED_VALUE));
	return lengthDelimitedField(
		number,
		encodeMessage([
			lengthDelimitedField(1, utf8Encoder.encode(key)),
			lengthDelimitedField(2, anyValue.raw),
		]),
	);
}

function filterAttribute(
	attribute: Attribute,
	rules: AttributeRules,
	content: ContentChoice,
): Field[] {
	const handling = ruleOf(rules, attribute.key);
	if (handling === undefined) return [];
	if (handling === "send") return [attribute.field];
	if (handling === "replace") {
		return [replacedAttribute(attribute.field.number, attribute.key)];
	}
	return content[handling.content] ? [attribute.field] : [];
}

/**
 * 残すと決めたfieldと、一覧で絞った属性だけでmessageを組み直す。
 * 残すfieldも、決めたwire typeで届いたものだけを通す。数値の欄にbytesを入れた要求を、そのまま送らないためである。
 */
function rebuild(
	fields: readonly Field[],
	keptFields: KeptFields,
	attributesNumber: number,
	rules: AttributeRules,
	content: ContentChoice,
	rewrite?: (field: Field) => Field[] | undefined,
): Uint8Array {
	const attributes = readAttributes(fields, attributesNumber);
	return encodeMessage(
		fields.flatMap((field) => {
			if (field.number === attributesNumber) {
				const attribute = attributes.find(
					(candidate) => candidate.field === field,
				);
				return attribute ? filterAttribute(attribute, rules, content) : [];
			}
			const rewritten = rewrite?.(field);
			if (rewritten) return rewritten;
			return keptFields.get(field.number)?.includes(field.wireType)
				? [field]
				: [];
		}),
	);
}

// LogRecord: 時刻（1、11）、severity（2、3）、flags（8）、trace_idとspan_id（9、10）、event_name（12）を残す。
// event_nameは、Codexではlogを出したCodexのsourceの位置で、serverが行のIDの計算に使う（telemetry-store.md「Session」）。
// body（5）は自由文で本文を含みうるため残さない。dropped_attributes_count（7）は、この端末が属性を絞った後の値でなくなるため残さない。
const LOG_RECORD = kept(
	[1, FIXED64],
	[2, VARINT],
	[3, LENGTH_DELIMITED],
	[8, FIXED32],
	[9, LENGTH_DELIMITED],
	[10, LENGTH_DELIMITED],
	[11, FIXED64],
	[12, LENGTH_DELIMITED],
);

// Span: trace_id、span_id、parent_span_id（1、2、4）、名前（5）、kind（6）、時刻（7、8）、flags（16）を残す。
// 属性（9）、events（11）、status（15）は絞って組み直す。trace_state（3）は送信元が決める自由な文字列、
// links（13）は別のtraceのIDと属性を運ぶため残さない。
const SPAN = kept(
	[1, LENGTH_DELIMITED],
	[2, LENGTH_DELIMITED],
	[4, LENGTH_DELIMITED],
	[5, LENGTH_DELIMITED],
	[6, VARINT],
	[7, FIXED64],
	[8, FIXED64],
	[16, FIXED32],
);
const SPAN_EVENT = kept([1, FIXED64], [2, LENGTH_DELIMITED]);
// Status: code（3）だけを残す。message（2）はerrorの文で、本文を含みうる。
const STATUS = kept([3, VARINT]);
const METRIC = kept([1, LENGTH_DELIMITED], [3, LENGTH_DELIMITED]);
const SCOPE = kept([1, LENGTH_DELIMITED], [2, LENGTH_DELIMITED]);
const NOTHING = kept();
const NO_ATTRIBUTES = 0;

function spanRules(
	allowlist: ForwardAttributes,
	name: string,
	attributes: readonly Attribute[],
): AttributeRules | undefined {
	const named = ruleOf(allowlist.traces.spans, name);
	if (named) return named;
	const keys = new Set(attributes.map((attribute) => attribute.key));
	return allowlist.traces.spansByAttributes.find((match) =>
		match.required.every((key) => keys.has(key)),
	)?.attributes;
}

function filterSpanEvent(
	event: Uint8Array,
	allowlist: ForwardAttributes,
	content: ContentChoice,
): Field[] {
	const fields = decodeMessage(event);
	// Codexはspan eventの名前を空にし、event名を属性`event.name`に入れる（agent-telemetry.md「logのeventの形」）。
	const name =
		stringOf(fields, 2) || stringValue(readAttributes(fields, 3), "event.name");
	const rules = name ? ruleOf(allowlist.traces.spanEvents, name) : undefined;
	if (!rules) return [];
	return [
		lengthDelimitedField(11, rebuild(fields, SPAN_EVENT, 3, rules, content)),
	];
}

function filterRecord(
	record: OtlpRecord,
	allowlist: ForwardAttributes,
	content: ContentChoice,
): Uint8Array | undefined {
	const fields = decodeMessage(record.payload);
	if (record.signal === "logs") {
		const rules = ruleOf(allowlist.logs.events, record.name);
		return rules && rebuild(fields, LOG_RECORD, 6, rules, content);
	}
	if (record.signal === "traces") {
		const rules = spanRules(allowlist, record.name, readAttributes(fields, 9));
		if (!rules) return undefined;
		return rebuild(fields, SPAN, 9, rules, content, (field) => {
			if (field.wireType !== LENGTH_DELIMITED) return undefined;
			if (field.number === 11) {
				return filterSpanEvent(field.value, allowlist, content);
			}
			if (field.number === 15) {
				const status = rebuild(
					decodeMessage(field.value),
					STATUS,
					NO_ATTRIBUTES,
					{},
					content,
				);
				return [lengthDelimitedField(15, status)];
			}
			return undefined;
		});
	}
	const rules = ruleOf(allowlist.metrics.metrics, record.name);
	if (!rules) return undefined;
	// description（2）は自由文、metadata（12）は属性で、どちらもserverが保存しないため残さない。
	return rebuild(fields, METRIC, NO_ATTRIBUTES, {}, content, (field) => {
		const data = METRIC_DATA.get(field.number);
		if (!data || field.wireType !== LENGTH_DELIMITED) return undefined;
		const filtered = rebuild(
			decodeMessage(field.value),
			data.kept,
			NO_ATTRIBUTES,
			{},
			content,
			(point) => {
				if (point.number !== 1 || point.wireType !== LENGTH_DELIMITED) {
					return undefined;
				}
				const rebuilt = rebuild(
					decodeMessage(point.value),
					data.pointKept,
					data.pointAttributes,
					rules,
					content,
				);
				return [lengthDelimitedField(1, rebuilt)];
			},
		);
		return [lengthDelimitedField(field.number, filtered)];
	});
}

type ScopeGroup = { scope: Uint8Array; items: Uint8Array[] };
type ResourceGroup = { resource: Uint8Array; scopes: Map<string, ScopeGroup> };

const keyOf = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("latin1");

/**
 * 一覧を指定して要求を組む。`buildRequest`は`FORWARD_ATTRIBUTES`を渡す。
 * testが、いまの一覧に無い種類の規則（span eventなど）の処理を確かめるために使う。
 */
export function buildRequestWith(
	allowlist: ForwardAttributes,
	signal: Signal,
	records: readonly OtlpRecord[],
	content: ContentChoice,
): Uint8Array | undefined {
	// 絞った後のbytesが同じresourceとscopeを1つにまとめる。別の要求で届いたrecordも、同じ送信元なら同じ単位になる。
	const groups = new Map<string, ResourceGroup>();
	for (const record of records) {
		if (record.signal !== signal) continue;
		const item = filterRecord(record, allowlist, content);
		if (!item) continue;

		const resource = rebuild(
			decodeMessage(record.resource),
			NOTHING,
			1,
			allowlist[signal].resource,
			content,
		);
		// scopeはnameとversionだけを残し、属性は送らない。
		const scope = rebuild(
			decodeMessage(record.scope),
			SCOPE,
			NO_ATTRIBUTES,
			{},
			content,
		);
		const resourceKey = keyOf(resource);
		const group = groups.get(resourceKey) ?? { resource, scopes: new Map() };
		groups.set(resourceKey, group);
		const scopeKey = keyOf(scope);
		const scopeGroup = group.scopes.get(scopeKey) ?? { scope, items: [] };
		group.scopes.set(scopeKey, scopeGroup);
		scopeGroup.items.push(item);
	}
	if (groups.size === 0) return undefined;

	return encodeMessage(
		[...groups.values()].map((group) =>
			lengthDelimitedField(
				1,
				encodeMessage([
					lengthDelimitedField(1, group.resource),
					...[...group.scopes.values()].map((scopeGroup) =>
						lengthDelimitedField(
							2,
							encodeMessage([
								lengthDelimitedField(1, scopeGroup.scope),
								...scopeGroup.items.map((item) =>
									lengthDelimitedField(2, item),
								),
							]),
						),
					),
				]),
			),
		),
	);
}

/** 属性の一覧を当て、recordを1つの要求のbodyへまとめる。送るものが1件も残らなければundefined。 */
export function buildRequest(
	signal: Signal,
	records: readonly OtlpRecord[],
	content: ContentChoice,
): Uint8Array | undefined {
	return buildRequestWith(FORWARD_ATTRIBUTES, signal, records, content);
}
