import { describe, expect, it } from "vitest";
import {
	type ForwardAttributes,
	REPLACED_VALUE,
} from "../../src/forward/attributes.js";
import {
	buildRequest,
	buildRequestWith,
	decodeMessage,
	encodeMessage,
	lengthDelimitedField,
	splitRequest,
} from "../../src/forward/otlp.js";
import {
	attr,
	attributesOf,
	bytes,
	children,
	contains,
	fixed32,
	fixed64,
	groupsOf,
	int,
	intAttr,
	len,
	numbersOf,
	recordsOf,
	request,
	SPAN_ID,
	str,
	stringField,
	TRACE_ID,
} from "./otlp-fixture.js";

// client-collection-control.md「転送口が送る属性」: OTLP/HTTPのprotobufの読み書きと、recordへの分け方、まとめ直し。

const SESSION = "0195c0de-0000-7000-8000-000000000001";
const METADATA = { prompts: false, modelAndTools: false };
const resource = bytes(
	attr(1, "service.name", "codex_cli_rs"),
	attr(1, "host.name", "host-x9q"),
);
const scope = bytes(str(1, "codex_otel"), str(2, "0.172.0"));

const log = (eventName: string, ...extra: Uint8Array[]): Uint8Array =>
	bytes(
		fixed64(1, 7),
		attr(6, "event.name", eventName),
		attr(6, "conversation.id", SESSION),
		...extra,
	);

describe("decodeMessage / encodeMessage", () => {
	it("reads every wire type from hand-written bytes", () => {
		// field 1 = varint 150、field 2 = "hi"、field 3 = fixed64、field 4 = fixed32。
		const message = Uint8Array.from([
			0x08, 0x96, 0x01, 0x12, 0x02, 0x68, 0x69, 0x19, 1, 2, 3, 4, 5, 6, 7, 8,
			0x25, 9, 8, 7, 6,
		]);

		const fields = decodeMessage(message);

		expect(fields.map((field) => [field.number, field.wireType])).toEqual([
			[1, 0],
			[2, 2],
			[3, 1],
			[4, 5],
		]);
		expect([...(fields[0]?.value ?? [])]).toEqual([0x96, 0x01]);
		expect([...(fields[1]?.value ?? [])]).toEqual([0x68, 0x69]);
		expect([...(fields[2]?.value ?? [])]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect([...(fields[3]?.value ?? [])]).toEqual([9, 8, 7, 6]);
		expect(encodeMessage(fields)).toEqual(message);
	});

	it("keeps a field it does not know as the same bytes", () => {
		// field 9999（2 byteを超えるtag）と、10 byteのvarint（-1）を持つfield 77。
		const unknown = bytes(
			len(9999, Uint8Array.from([0xde, 0xad])),
			[0xe8, 0x04, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01],
		);
		const message = bytes(str(1, "known"), unknown, int(2, 3));

		const fields = decodeMessage(message);

		expect(fields.map((field) => field.number)).toEqual([1, 9999, 77, 2]);
		expect(encodeMessage(fields)).toEqual(message);
	});

	it("writes a length-delimited field with a length over one byte", () => {
		const value = new Uint8Array(300).fill(0x41);

		const field = lengthDelimitedField(6, value);

		expect([...field.raw.subarray(0, 3)]).toEqual([0x32, 0xac, 0x02]);
		expect(decodeMessage(field.raw)[0]?.value).toEqual(value);
	});

	it.each([
		["a length past the end", [0x12, 0x05, 0x68]],
		["a fixed64 cut short", [0x19, 1, 2, 3]],
		["a varint that never ends", [0x08, ...Array(11).fill(0xff)]],
		["a tag cut short", [0x80]],
		["a group wire type", [0x0b]],
		["the field number 0", [0x00, 0x01]],
	])("throws on %s", (_name, broken) => {
		expect(() => decodeMessage(Uint8Array.from(broken))).toThrow(/OTLP/);
	});
});

describe("splitRequest", () => {
	it("splits logs into records with the event name, the session and the trace", () => {
		const first = bytes(
			log("codex.user_prompt"),
			len(9, TRACE_ID),
			len(10, SPAN_ID),
		);
		const second = bytes(fixed64(1, 8), str(12, "callsite"));
		const body = request(resource, scope, [first, second]);

		const records = splitRequest("logs", body);

		expect(records).toHaveLength(2);
		expect(records[0]).toMatchObject({
			signal: "logs",
			name: "codex.user_prompt",
			conversationId: SESSION,
			traceId: "0102030405060708090a0b0c0d0e0f10",
			size: first.length,
		});
		expect(records[1]).toMatchObject({
			name: "callsite",
			conversationId: undefined,
			traceId: undefined,
		});
		expect(records[0]?.resource).toBe(records[1]?.resource);
	});

	it("names a log with neither an event name attribute nor an event name field as empty", () => {
		const [record] = splitRequest(
			"logs",
			request(resource, scope, [
				bytes(fixed64(1, 1), len(9, new Uint8Array(16))),
			]),
		);

		expect(record).toMatchObject({ name: "", traceId: undefined });
	});

	it("keeps the unknown fields of a record in its payload", () => {
		const record = bytes(log("codex.user_prompt"), str(999, "future field"));

		const [split] = splitRequest("logs", request(resource, scope, [record]));

		expect(split?.payload).toEqual(record);
	});

	it("does not keep the request body alive through a record", () => {
		const body = request(resource, scope, [log("codex.user_prompt")]);

		const [record] = splitRequest("logs", body);

		expect(record?.payload.buffer).not.toBe(body.buffer);
		expect(record?.resource.buffer).not.toBe(body.buffer);
	});

	it("reads the span name, the session and the trace of a span", () => {
		const span = bytes(
			len(1, TRACE_ID),
			len(2, SPAN_ID),
			str(5, "codex.sampling"),
			attr(9, "conversation.id", SESSION),
		);

		const [record] = splitRequest("traces", request(resource, scope, [span]));

		expect(record).toMatchObject({
			signal: "traces",
			name: "codex.sampling",
			conversationId: SESSION,
			traceId: "0102030405060708090a0b0c0d0e0f10",
		});
	});

	it("gives a metric a session only when every data point has the same one", () => {
		const point = (session: string | undefined) =>
			len(
				1,
				bytes(
					fixed64(3, 1),
					fixed64(6, 5),
					...(session ? [attr(7, "conversation.id", session)] : []),
				),
			);
		const metric = (name: string, ...points: Uint8Array[]) =>
			bytes(str(1, name), len(7, bytes(...points, int(2, 1))));
		const body = request(resource, scope, [
			metric("same", point(SESSION), point(SESSION)),
			metric("differs", point(SESSION), point("other")),
			metric("partly", point(SESSION), point(undefined)),
			metric("none", point(undefined)),
		]);

		const records = splitRequest("metrics", body);

		expect(
			records.map((record) => [record.name, record.conversationId]),
		).toEqual([
			["same", SESSION],
			["differs", undefined],
			["partly", undefined],
			["none", undefined],
		]);
		expect(records.every((record) => record.traceId === undefined)).toBe(true);
	});

	it("returns no record for an empty body", () => {
		expect(splitRequest("logs", new Uint8Array(0))).toEqual([]);
	});

	it.each([
		[
			"a body cut in the middle",
			(body: Uint8Array) => body.subarray(0, body.length - 3),
		],
		["a body that is not protobuf", () => Uint8Array.from([0xff, 0xff, 0xff])],
		["a JSON body", () => new TextEncoder().encode('{"resourceLogs":[]}')],
		["a record list that is a number", () => int(1, 5)],
		[
			"an attribute that is not a message",
			() =>
				request(resource, scope, [
					bytes(len(6, Uint8Array.from([0x0a, 0x09, 0x41]))),
				]),
		],
		[
			"an attribute key that is not UTF-8",
			() =>
				request(resource, scope, [
					bytes(len(6, len(1, Uint8Array.from([0xff, 0xfe])))),
				]),
		],
	])("throws on %s", (_name, breakBody) => {
		const body = breakBody(
			request(resource, scope, [log("codex.user_prompt")]),
		);

		expect(() => splitRequest("logs", body)).toThrow();
	});
});

describe("buildRequest", () => {
	it("puts records of the same resource and scope from two requests into one group", () => {
		const records = [
			...splitRequest(
				"logs",
				request(resource, scope, [log("codex.tool_decision")]),
			),
			...splitRequest(
				"logs",
				request(resource, scope, [log("codex.turn_cost")]),
			),
			...splitRequest(
				"logs",
				request(resource, bytes(str(1, "other_scope")), [
					log("codex.skill_invocation"),
				]),
			),
			...splitRequest(
				"logs",
				request(bytes(attr(1, "service.name", "codex-app-server")), scope, [
					log("codex.sse_event"),
				]),
			),
		];

		const groups = groupsOf(buildRequest("logs", records, METADATA) ?? bytes());

		expect(
			groups.map((group) => [
				attributesOf(group.resource, 1),
				group.scopes.map((scoped) => [
					stringField(scoped.scope, 1),
					scoped.records.length,
				]),
			]),
		).toEqual([
			[
				[{ key: "service.name", value: "codex_cli_rs" }],
				[
					["codex_otel", 2],
					["other_scope", 1],
				],
			],
			[
				[{ key: "service.name", value: "codex-app-server" }],
				[["codex_otel", 1]],
			],
		]);
	});

	it("keeps the scope name and version and drops the scope attributes", () => {
		const scoped = bytes(
			scope,
			attr(3, "scope.secret", "SCOPEMARK"),
			int(4, 2),
		);
		const records = splitRequest(
			"logs",
			request(resource, scoped, [log("codex.turn_cost")]),
		);

		const body = buildRequest("logs", records, METADATA) ?? bytes();

		expect(groupsOf(body)[0]?.scopes[0]?.scope).toEqual(scope);
		expect(contains(body, "SCOPEMARK")).toBe(false);
	});

	it("keeps the time, the severity, the ids and the event name of a log and drops the body", () => {
		const record = bytes(
			log("codex.turn_cost"),
			int(2, 9),
			str(3, "INFO"),
			len(5, str(1, "BODYMARK")),
			int(7, 4),
			fixed32(8, 1),
			len(9, TRACE_ID),
			len(10, SPAN_ID),
			fixed64(11, 9),
			str(12, "callsite"),
			str(999, "FUTUREMARK"),
		);
		const records = splitRequest("logs", request(resource, scope, [record]));

		const body = buildRequest("logs", records, METADATA) ?? bytes();

		const [sent] = recordsOf(body);
		expect(numbersOf(sent ?? bytes())).toEqual([
			1, 6, 6, 2, 3, 8, 9, 10, 11, 12,
		]);
		expect(contains(body, "BODYMARK")).toBe(false);
		expect(contains(body, "FUTUREMARK")).toBe(false);
	});

	it("drops a kept field that arrives with another wire type", () => {
		const record = bytes(log("codex.turn_cost"), str(1, "TIMEMARK"));
		const records = splitRequest("logs", request(resource, scope, [record]));

		const body = buildRequest("logs", records, METADATA) ?? bytes();

		expect(contains(body, "TIMEMARK")).toBe(false);
	});

	it("keeps the status code of a span and drops the status message, the links and the trace state", () => {
		const span = bytes(
			len(1, TRACE_ID),
			len(2, SPAN_ID),
			str(3, "STATEMARK"),
			len(4, SPAN_ID),
			str(5, "codex.sampling"),
			int(6, 1),
			fixed64(7, 1),
			fixed64(8, 2),
			attr(9, "conversation.id", SESSION),
			len(13, bytes(len(1, TRACE_ID), attr(4, "link", "LINKMARK"))),
			len(15, bytes(str(2, "STATUSMARK"), int(3, 2))),
			fixed32(16, 1),
		);
		const records = splitRequest("traces", request(resource, scope, [span]));

		const body = buildRequest("traces", records, METADATA) ?? bytes();

		const [sent] = recordsOf(body);
		expect(numbersOf(sent ?? bytes())).toEqual([
			1, 2, 4, 5, 6, 7, 8, 9, 15, 16,
		]);
		expect(children(sent ?? bytes(), 15)[0]).toEqual(int(3, 2));
		for (const marker of ["STATEMARK", "LINKMARK", "STATUSMARK"]) {
			expect(contains(body, marker)).toBe(false);
		}
	});

	it("keeps the values and the temporality of a metric and drops its description and exemplars", () => {
		const exemplar = len(5, bytes(attr(7, "exemplar", "EXEMPLARMARK")));
		const numberPoint = bytes(
			fixed64(2, 1),
			fixed64(3, 2),
			fixed64(6, 42),
			exemplar,
			attr(7, "conversation.id", SESSION),
			attr(7, "originator", "ORIGINMARK"),
			int(8, 1),
		);
		const metric = bytes(
			str(1, "codex.turn.cost_microusd"),
			str(2, "DESCRIPTIONMARK"),
			str(3, "microusd"),
			len(7, bytes(len(1, numberPoint), int(2, 1), int(3, 1))),
			attr(12, "meta", "METADATAMARK"),
		);
		const records = splitRequest("metrics", request(resource, scope, [metric]));

		const body = buildRequest("metrics", records, METADATA) ?? bytes();

		const [sent] = recordsOf(body);
		expect(numbersOf(sent ?? bytes())).toEqual([1, 3, 7]);
		const [sum] = children(sent ?? bytes(), 7);
		expect(numbersOf(sum ?? bytes())).toEqual([1, 2, 3]);
		const [point] = children(sum ?? bytes(), 1);
		expect(numbersOf(point ?? bytes())).toEqual([2, 3, 6, 7, 8]);
		expect(attributesOf(point ?? bytes(), 7)).toEqual([
			{ key: "conversation.id", value: SESSION },
		]);
		for (const marker of [
			"DESCRIPTIONMARK",
			"EXEMPLARMARK",
			"ORIGINMARK",
			"METADATAMARK",
		]) {
			expect(contains(body, marker)).toBe(false);
		}
	});

	it("filters the data point attributes of a histogram, an exponential histogram, a summary and a gauge", () => {
		const point = (attributes: number) =>
			len(
				1,
				bytes(
					fixed64(3, 2),
					attr(attributes, "conversation.id", SESSION),
					attr(attributes, "originator", "ORIGINMARK"),
				),
			);
		const metric = (data: number, attributes: number) =>
			bytes(
				str(1, "codex.turn.cost_microusd"),
				len(data, bytes(point(attributes), int(2, 1))),
			);
		const records = splitRequest(
			"metrics",
			request(resource, scope, [
				metric(5, 7),
				metric(9, 9),
				metric(10, 1),
				metric(11, 7),
			]),
		);

		const body = buildRequest("metrics", records, METADATA) ?? bytes();

		expect(records.map((record) => record.conversationId)).toEqual(
			Array(4).fill(SESSION),
		);
		expect(recordsOf(body)).toHaveLength(4);
		expect(contains(body, "ORIGINMARK")).toBe(false);
		expect(Buffer.from(body).toString("latin1").split(SESSION)).toHaveLength(5);
	});

	it("returns undefined when no record is left", () => {
		const records = splitRequest(
			"logs",
			request(resource, scope, [log("codex.not_listed"), log("constructor")]),
		);

		expect(buildRequest("logs", records, METADATA)).toBeUndefined();
		expect(buildRequest("logs", [], METADATA)).toBeUndefined();
	});

	it("leaves out the records of another signal", () => {
		const records = splitRequest(
			"logs",
			request(resource, scope, [log("codex.turn_cost")]),
		);

		expect(buildRequest("traces", records, METADATA)).toBeUndefined();
	});
});

describe("buildRequestWith", () => {
	const allowlist: ForwardAttributes = {
		logs: { resource: {}, events: {} },
		traces: {
			resource: {},
			spans: { parent: { kept: "send" } },
			spansByAttributes: [],
			spanEvents: {
				"listed.event": {
					"event.name": "send",
					"error.message": "replace",
					body: { content: "modelAndTools" },
				},
			},
		},
		metrics: { resource: {}, metrics: {} },
	};
	const event = (name: string, ...attributes: Uint8Array[]) =>
		len(11, bytes(fixed64(1, 3), str(2, name), ...attributes, int(4, 1)));
	const span = bytes(
		len(1, TRACE_ID),
		str(5, "parent"),
		attr(9, "kept", "yes"),
		event(
			"listed.event",
			attr(3, "error.message", "ERRORMARK"),
			attr(3, "body", "EVENTBODYMARK"),
			attr(3, "unknown", "UNKNOWNMARK"),
		),
		// Codexの形: 名前が空で、event名は属性にある。
		event("", attr(3, "event.name", "listed.event"), intAttr(3, "body", 7)),
		event("unlisted.event", attr(3, "body", "DROPPEDMARK")),
		event("", attr(3, "body", "NAMELESSMARK")),
	);
	const records = splitRequest("traces", request(resource, scope, [span]));

	it("keeps only the listed span events and applies the rules to their attributes", () => {
		const body = buildRequestWith(allowlist, "traces", records, METADATA);

		const events = children(recordsOf(body ?? bytes())[0] ?? bytes(), 11);
		expect(events.map((sent) => attributesOf(sent, 3))).toEqual([
			[{ key: "error.message", value: REPLACED_VALUE }],
			[{ key: "event.name", value: "listed.event" }],
		]);
		expect(events.map(numbersOf)).toEqual([
			[1, 2, 3],
			[1, 2, 3],
		]);
		for (const marker of [
			"ERRORMARK",
			"EVENTBODYMARK",
			"UNKNOWNMARK",
			"DROPPEDMARK",
			"NAMELESSMARK",
		]) {
			expect(contains(body ?? bytes(), marker)).toBe(false);
		}
	});

	it("sends a content attribute of a span event only to a device that sends that content", () => {
		const body = buildRequestWith(allowlist, "traces", records, {
			prompts: false,
			modelAndTools: true,
		});

		expect(contains(body ?? bytes(), "EVENTBODYMARK")).toBe(true);
		expect(contains(body ?? bytes(), "ERRORMARK")).toBe(false);
	});
});
