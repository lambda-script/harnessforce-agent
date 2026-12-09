import {
	CONTENT_MARKERS,
	DISALLOWED_REPOSITORY,
	SECRET_SHAPED,
	UNKNOWN_NAMES,
} from "@harnessforce/test-support/egress/sensitive";
import { describe, expect, it } from "vitest";
import {
	type AttributeHandling,
	type AttributeRules,
	type ContentChoice,
	FORWARD_ATTRIBUTES,
	REPLACED_VALUE,
} from "../../src/forward/attributes.js";
import {
	buildRequest,
	type Signal,
	splitRequest,
} from "../../src/forward/otlp.js";
import {
	attr,
	attributesOf,
	bytes,
	children,
	contains,
	type Decoded,
	fixed64,
	groupsOf,
	int,
	intAttr,
	len,
	recordsOf,
	request,
	SPAN_ID,
	str,
	stringField,
	TRACE_ID,
} from "./otlp-fixture.js";

// client-collection-control.md「転送口が送る属性」: 合成した機微なdataと未知のものを混ぜたpayloadを入れ、
// 一覧にあるものだけが出ることを、`metadata`（本文を送らない）と`team`（2つの区分を送る）の両方で確かめる。

const SESSION = "0195c0de-0000-7000-8000-000000000001";
const METADATA: ContentChoice = { prompts: false, modelAndTools: false };
const TEAM: ContentChoice = { prompts: true, modelAndTools: true };

const EMAIL = "egress-marker@example.com";
const ACCOUNT = "acct-egress-marker-X9Q";
const HOST = "host-egress-marker-X9Q";
const CWD = `/home/egress/${DISALLOWED_REPOSITORY.directoryName}`;
const ERROR_TEXT = "http 500 ERRORMARK-P2";
const RATIONALE = "RATIONALE-M8";
const BODY = "LOGBODY-J5";

const IDENTIFIERS = [
	EMAIL,
	ACCOUNT,
	HOST,
	CWD,
	DISALLOWED_REPOSITORY.directoryName,
];
const CONTENT = [
	CONTENT_MARKERS.prompt,
	CONTENT_MARKERS.toolInput,
	CONTENT_MARKERS.toolOutput,
	CONTENT_MARKERS.response,
	RATIONALE,
];
// どの構成でも出てはならないもの。
const NEVER = [
	...IDENTIFIERS,
	...Object.values(SECRET_SHAPED),
	...Object.values(UNKNOWN_NAMES),
	ERROR_TEXT,
	"ERRORMARK-P2",
	BODY,
];

const resource = bytes(
	attr(1, "service.name", "codex_cli_rs"),
	attr(1, "service.version", "0.172.0"),
	attr(1, "env", "dev"),
	attr(1, "host.name", HOST),
	attr(1, "cwd", CWD),
	attr(1, UNKNOWN_NAMES.resourceAttribute, SECRET_SHAPED.password),
);
const scope = bytes(
	str(1, "codex_otel"),
	attr(3, UNKNOWN_NAMES.attribute, SECRET_SHAPED.awsAccessKey),
);

// Codexがすべてのlogのeventに付ける属性（agent-telemetry.md「logのeventの形」）と、未知の属性。
const log = (eventName: string, ...attributes: Uint8Array[]): Uint8Array =>
	bytes(
		fixed64(1, 7),
		len(5, str(1, BODY)),
		attr(6, "event.name", eventName),
		attr(6, "event.timestamp", "2026-12-07T00:00:00.000Z"),
		attr(6, "conversation.id", SESSION),
		attr(6, "app.version", "0.172.0"),
		attr(6, "auth_mode", "chatgpt"),
		attr(6, "originator", "codex_cli_rs"),
		attr(6, "user.account_id", ACCOUNT),
		attr(6, "user.email", EMAIL),
		attr(6, "terminal.type", "xterm"),
		attr(6, "model", "gpt-6-luna"),
		attr(6, "slug", "gpt-6-luna"),
		attr(6, "cwd", CWD),
		attr(6, UNKNOWN_NAMES.attribute, SECRET_SHAPED.githubToken),
		...attributes,
		str(12, "event codex-rs/otel/src/events/shared.rs:20"),
	);

const logsBody = request(resource, scope, [
	log(
		"codex.user_prompt",
		intAttr(6, "prompt_length", 13),
		attr(6, "prompt", CONTENT_MARKERS.prompt),
	),
	log("codex.agent_response", attr(6, "response", CONTENT_MARKERS.response)),
	log("codex.guardian_assessment", attr(6, "rationale", RATIONALE)),
	log(
		"codex.api_request",
		intAttr(6, "duration_ms", 120),
		intAttr(6, "http.response.status_code", 500),
		attr(6, "error.message", ERROR_TEXT),
		attr(6, "endpoint", "/responses"),
		attr(6, "auth.request_id", "req-egress"),
	),
	log(
		"codex.websocket_request",
		attr(6, "success", "false"),
		attr(6, "error.message", ERROR_TEXT),
	),
	log(
		"codex.sse_event",
		attr(6, "event.kind", "response.completed"),
		intAttr(6, "input_token_count", 5942),
		intAttr(6, "cached_token_count", 5504),
		intAttr(6, "output_token_count", 17),
		intAttr(6, "reasoning_token_count", 3),
	),
	log(
		"codex.tool_result",
		attr(6, "tool_name", "exec_command"),
		attr(6, "call_id", "call-egress"),
		attr(6, "success", "true"),
		attr(6, "mcp_server", ""),
		attr(6, "arguments", `{"cmd":"echo ${CONTENT_MARKERS.toolInput}"}`),
		attr(6, "output", CONTENT_MARKERS.toolOutput),
	),
	log(
		"codex.tool_decision",
		attr(6, "tool_name", "exec_command"),
		attr(6, "decision", "approved"),
		attr(6, "source", "User"),
	),
	log("codex.turn_cost", attr(6, "usage.estimated_usd", "0.0123")),
	log(
		"codex.skill_invocation",
		attr(6, "turn.id", "turn-1"),
		attr(6, "skill.name", "harnessforce:diagram"),
		attr(6, "skill.scope", "user"),
		attr(6, "skill.plugin_id", "harnessforce@harnessforce-agent"),
		attr(6, "skill.invocation_type", "explicit"),
	),
	log("codex.conversation_starts", attr(6, "mcp_servers", "stubsrv")),
	log(UNKNOWN_NAMES.event, attr(6, "prompt", CONTENT_MARKERS.prompt)),
]);

const spanEvent = (name: string, ...attributes: Uint8Array[]): Uint8Array =>
	len(11, bytes(fixed64(1, 3), str(2, name), ...attributes));

const span = (name: string, ...fields: Uint8Array[]): Uint8Array =>
	bytes(
		len(1, TRACE_ID),
		len(2, SPAN_ID),
		str(5, name),
		fixed64(7, 1),
		fixed64(8, 2),
		attr(9, "cwd", CWD),
		attr(9, UNKNOWN_NAMES.attribute, SECRET_SHAPED.githubToken),
		...fields,
		spanEvent(
			"",
			attr(3, "event.name", "codex.tool_result"),
			attr(3, "error.message", ERROR_TEXT),
		),
		spanEvent(
			UNKNOWN_NAMES.spanEvent,
			attr(3, "output", CONTENT_MARKERS.toolOutput),
		),
		len(15, bytes(str(2, ERROR_TEXT), int(3, 2))),
	);

const tracesBody = request(resource, scope, [
	span(
		"session_task.turn",
		attr(9, "model", "gpt-6-luna"),
		attr(9, "turn.id", "turn-1"),
	),
	span("try_run_sampling_request", attr(9, "model", "gpt-6-luna")),
	span("receiving_stream"),
	span(
		"handle_responses",
		intAttr(9, "gen_ai.usage.input_tokens", 5942),
		intAttr(9, "gen_ai.usage.cache_read.input_tokens", 5504),
		intAttr(9, "gen_ai.usage.output_tokens", 17),
		intAttr(9, "codex.usage.total_tokens", 5959),
	),
	// toolの実行のspanは名前がtool名で、属性で選ばれる。
	span(
		"apply_patch",
		attr(9, "tool_name", "apply_patch"),
		attr(9, "codex.tool.phase", "dispatch"),
		attr(9, "conversation.id", SESSION),
		attr(9, "call_id", "call-egress"),
	),
	span("codex.sampling", attr(9, "conversation.id", SESSION)),
	span("codex.tool_blocking", attr(9, "conversation.id", SESSION)),
	span("codex.compaction", attr(9, "conversation.id", SESSION)),
	span(
		"codex.hooks.command",
		attr(9, "hook.event_name", "Stop"),
		attr(9, "hook.source", CWD),
	),
	span("run_sampling_request", attr(9, "model", "gpt-6-luna")),
	// `tool_name`だけを持ち`codex.tool.phase`を持たないspanは、toolの実行のspanではない。
	span("code_mode.broker.invoke_tool", attr(9, "tool_name", "exec_command")),
	span(UNKNOWN_NAMES.span, attr(9, "conversation.id", SESSION)),
]);

const metric = (name: string, ...attributes: Uint8Array[]): Uint8Array =>
	bytes(
		str(1, name),
		str(2, `description ${SECRET_SHAPED.password}`),
		len(
			7,
			bytes(
				len(
					1,
					bytes(
						fixed64(3, 2),
						fixed64(6, 1234),
						attr(7, "originator", "codex_cli_rs"),
						attr(7, "user.email", EMAIL),
						attr(7, UNKNOWN_NAMES.attribute, SECRET_SHAPED.githubToken),
						...attributes,
					),
				),
				int(2, 1),
				int(3, 1),
			),
		),
	);

const metricsBody = request(resource, scope, [
	metric(
		"codex.turn.cost_microusd",
		attr(7, "conversation.id", SESSION),
		attr(7, "turn.id", "turn-1"),
	),
	metric("codex.turn.token_usage", attr(7, "token_type", "input")),
	metric(UNKNOWN_NAMES.metric, attr(7, "conversation.id", SESSION)),
]);

const BODIES: Record<Signal, Uint8Array> = {
	logs: logsBody,
	traces: tracesBody,
	metrics: metricsBody,
};

function forward(signal: Signal, content: ContentChoice): Uint8Array {
	const body = buildRequest(
		signal,
		splitRequest(signal, BODIES[signal]),
		content,
	);
	if (!body) throw new Error(`nothing was left for ${signal}`);
	return body;
}

const keys = (attributes: Decoded[]): string[] =>
	attributes.map((attribute) => attribute.key);

function eventNameOf(record: Uint8Array): string {
	return (
		attributesOf(record, 6).find((attribute) => attribute.key === "event.name")
			?.value ?? ""
	);
}

function spanRulesOf(record: Uint8Array): AttributeRules {
	const name = stringField(record, 5) ?? "";
	const named = FORWARD_ATTRIBUTES.traces.spans[name];
	if (named) return named;
	const sent = keys(attributesOf(record, 9));
	const matched = FORWARD_ATTRIBUTES.traces.spansByAttributes.find((match) =>
		match.required.every((key) => sent.includes(key)),
	);
	if (!matched) throw new Error(`the span ${name} is not listed`);
	return matched.attributes;
}

describe.each([
	["metadata", METADATA],
	["team", TEAM],
])("forwarded payload of a %s device", (_name, content) => {
	const sent = {
		logs: forward("logs", content),
		traces: forward("traces", content),
		metrics: forward("metrics", content),
	};
	const all = Object.values(sent);

	it("has no identifier, path, secret, unknown name, error text or log body in its bytes", () => {
		for (const body of all) {
			for (const marker of NEVER) {
				expect(contains(body, marker), marker).toBe(false);
			}
		}
	});

	it("has only the listed resource attributes and no scope attributes", () => {
		for (const body of all) {
			for (const group of groupsOf(body)) {
				expect(attributesOf(group.resource, 1)).toEqual([
					{ key: "service.name", value: "codex_cli_rs" },
					{ key: "service.version", value: "0.172.0" },
				]);
				for (const scoped of group.scopes) {
					expect(stringField(scoped.scope, 1)).toBe("codex_otel");
					expect(attributesOf(scoped.scope, 3)).toEqual([]);
				}
			}
		}
	});

	it("has only the listed log events, each with only its listed attributes", () => {
		const records = recordsOf(sent.logs);

		expect(records.map(eventNameOf)).toEqual(
			Object.keys(FORWARD_ATTRIBUTES.logs.events),
		);
		for (const record of records) {
			const rules = FORWARD_ATTRIBUTES.logs.events[eventNameOf(record)] ?? {};
			const unlisted = keys(attributesOf(record, 6)).filter(
				(key) => !Object.hasOwn(rules, key),
			);
			expect(unlisted).toEqual([]);
			expect(children(record, 5)).toEqual([]);
		}
	});

	it("replaces every error message and keeps the field", () => {
		const messages = recordsOf(sent.logs).flatMap((record) =>
			attributesOf(record, 6).filter(
				(attribute) => attribute.key === "error.message",
			),
		);

		expect(messages).toEqual([{ key: "error.message", value: REPLACED_VALUE }]);
	});

	it("keeps what the server reads from a log", () => {
		const byEvent = new Map(
			recordsOf(sent.logs).map((record) => [
				eventNameOf(record),
				attributesOf(record, 6),
			]),
		);

		expect(keys(byEvent.get("codex.sse_event") ?? [])).toEqual([
			"event.name",
			"conversation.id",
			"model",
			"event.kind",
			"input_token_count",
			"cached_token_count",
			"output_token_count",
		]);
		expect(byEvent.get("codex.tool_decision")).toEqual([
			{ key: "event.name", value: "codex.tool_decision" },
			{ key: "conversation.id", value: SESSION },
			{ key: "model", value: "gpt-6-luna" },
			{ key: "tool_name", value: "exec_command" },
			{ key: "decision", value: "approved" },
			{ key: "source", value: "User" },
		]);
		// serverはSessionの開始の時刻を、属性を読まない`codex.conversation_starts`の行からも取る。
		expect(byEvent.get("codex.conversation_starts")).toEqual([
			{ key: "event.name", value: "codex.conversation_starts" },
			{ key: "conversation.id", value: SESSION },
		]);
		expect(byEvent.get("codex.skill_invocation")).toContainEqual({
			key: "model",
			value: "gpt-6-luna",
		});
		// serverのAPIエラーの判定はwebsocketでは`success`だけを読む。
		expect(keys(byEvent.get("codex.websocket_request") ?? [])).toEqual([
			"event.name",
			"conversation.id",
			"model",
			"success",
		]);
		expect(byEvent.get("codex.turn_cost")).toContainEqual({
			key: "usage.estimated_usd",
			value: "0.0123",
		});
	});

	it("has only the listed spans, each with only its listed attributes, and no span event", () => {
		const records = recordsOf(sent.traces);

		expect(records.map((record) => stringField(record, 5))).toEqual([
			"session_task.turn",
			"try_run_sampling_request",
			"receiving_stream",
			"handle_responses",
			"apply_patch",
			"codex.sampling",
			"codex.tool_blocking",
			"codex.compaction",
			"codex.hooks.command",
		]);
		for (const record of records) {
			const rules = spanRulesOf(record);
			const unlisted = keys(attributesOf(record, 9)).filter(
				(key) => !Object.hasOwn(rules, key),
			);
			expect(unlisted).toEqual([]);
			expect(children(record, 11)).toEqual([]);
			expect(children(record, 15)).toEqual([int(3, 2)]);
		}
	});

	it("has only the listed metrics, each data point with only its listed attributes", () => {
		const records = recordsOf(sent.metrics);

		expect(records.map((record) => stringField(record, 1))).toEqual([
			"codex.turn.cost_microusd",
		]);
		const points = records.flatMap((record) =>
			children(record, 7).flatMap((sum) => children(sum, 1)),
		);
		expect(points.map((point) => attributesOf(point, 7))).toEqual([
			[
				{ key: "conversation.id", value: SESSION },
				{ key: "turn.id", value: "turn-1" },
			],
		]);
	});
});

describe("content attributes", () => {
	const contentOf = (content: ContentChoice): string[] => {
		const body = forward("logs", content);
		return CONTENT.filter((marker) => contains(body, marker));
	};

	it("sends no content from a metadata device and keeps the rest of the content events", () => {
		const body = forward("logs", METADATA);

		expect(contentOf(METADATA)).toEqual([]);
		for (const signal of ["traces", "metrics"] as const) {
			for (const marker of CONTENT) {
				expect(contains(forward(signal, METADATA), marker), marker).toBe(false);
			}
		}
		const toolResult = recordsOf(body).find(
			(record) => eventNameOf(record) === "codex.tool_result",
		);
		expect(attributesOf(toolResult ?? bytes(), 6)).toEqual([
			{ key: "event.name", value: "codex.tool_result" },
			{ key: "conversation.id", value: SESSION },
			{ key: "model", value: "gpt-6-luna" },
			{ key: "tool_name", value: "exec_command" },
			{ key: "success", value: "true" },
			{ key: "mcp_server", value: "" },
		]);
	});

	it("sends every content attribute from a team device", () => {
		expect(contentOf(TEAM)).toEqual(CONTENT);
	});

	it("sends only the prompt when only prompts are sent", () => {
		expect(contentOf({ prompts: true, modelAndTools: false })).toEqual([
			CONTENT_MARKERS.prompt,
		]);
	});

	it("sends everything but the prompt when only model and tool content is sent", () => {
		expect(contentOf({ prompts: false, modelAndTools: true })).toEqual(
			CONTENT.filter((marker) => marker !== CONTENT_MARKERS.prompt),
		);
	});
});

describe("FORWARD_ATTRIBUTES", () => {
	const ruleSets: [string, AttributeRules][] = [
		["logs.resource", FORWARD_ATTRIBUTES.logs.resource],
		["traces.resource", FORWARD_ATTRIBUTES.traces.resource],
		["metrics.resource", FORWARD_ATTRIBUTES.metrics.resource],
		...Object.entries(FORWARD_ATTRIBUTES.logs.events),
		...Object.entries(FORWARD_ATTRIBUTES.traces.spans),
		...FORWARD_ATTRIBUTES.traces.spansByAttributes.map(
			(match): [string, AttributeRules] => [
				match.required.join("+"),
				match.attributes,
			],
		),
		...Object.entries(FORWARD_ATTRIBUTES.traces.spanEvents),
		...Object.entries(FORWARD_ATTRIBUTES.metrics.metrics),
	];
	const entries = ruleSets.flatMap(([owner, rules]) =>
		Object.entries(rules).map(
			([attribute, handling]): [string, string, AttributeHandling] => [
				owner,
				attribute,
				handling,
			],
		),
	);

	it("is plain data that survives JSON", () => {
		expect(JSON.parse(JSON.stringify(FORWARD_ATTRIBUTES))).toEqual(
			FORWARD_ATTRIBUTES,
		);
	});

	it("lists no identifier and no path", () => {
		const listed = entries.map(([, attribute]) => attribute);

		for (const attribute of [
			"user.email",
			"user.account_id",
			"host.name",
			"cwd",
		]) {
			expect(listed).not.toContain(attribute);
		}
	});

	it("replaces error.message wherever it is listed", () => {
		const handlings = entries.filter(
			([, attribute]) => attribute === "error.message",
		);

		expect(handlings.map(([owner, , handling]) => [owner, handling])).toEqual([
			["codex.api_request", "replace"],
		]);
	});

	it("treats exactly the attributes the spec names as content", () => {
		const content = entries
			.filter(([, , handling]) => typeof handling === "object")
			.map(([owner, attribute, handling]) => [owner, attribute, handling]);

		expect(content).toEqual([
			["codex.user_prompt", "prompt", { content: "prompts" }],
			["codex.agent_response", "response", { content: "modelAndTools" }],
			["codex.guardian_assessment", "rationale", { content: "modelAndTools" }],
			["codex.tool_result", "arguments", { content: "modelAndTools" }],
			["codex.tool_result", "output", { content: "modelAndTools" }],
		]);
	});

	it("requires only attributes that the matched span is allowed to send", () => {
		for (const match of FORWARD_ATTRIBUTES.traces.spansByAttributes) {
			expect(Object.keys(match.attributes)).toEqual(
				expect.arrayContaining(match.required),
			);
		}
	});
});
