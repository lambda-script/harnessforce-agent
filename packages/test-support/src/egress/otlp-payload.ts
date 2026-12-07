import {
	CONTENT_MARKERS,
	DISALLOWED_REPOSITORY,
	SECRET_SHAPED,
	UNKNOWN_NAMES,
} from "./sensitive.js";

// client-collection-control.md「送信の実物の回帰test」: 合成した機微なdataと未知のものを混ぜたOTLP/HTTP（JSON）のpayload。
// agentの版が上がって属性が増えた場合を、agentの版を待たずに確かめるための入力である。

type AnyValue = { stringValue: string } | { intValue: string };
type KeyValue = { key: string; value: AnyValue };

const text = (key: string, value: string): KeyValue => ({
	key,
	value: { stringValue: value },
});

export type PayloadOptions = {
	// payloadを送るsessionの識別子（Codexの`conversation.id`、Claude Codeの`session.id`）。
	sessionId: string;
	// sessionの作業directory。許可していないrepositoryのpathを入れて、pathが出ないことを確かめる。
	cwd?: string;
};

const resource = (cwd: string) => ({
	attributes: [
		text("service.name", "egress-fixture"),
		text(UNKNOWN_NAMES.resourceAttribute, SECRET_SHAPED.password),
		text("cwd", cwd),
	],
});

const defaultCwd = `/home/egress/${DISALLOWED_REPOSITORY.directoryName}`;

// 既知のeventに本文と秘密値の形の値と未知の属性を足したlogと、一覧に無い名前のevent。
export function logsPayload({ sessionId, cwd = defaultCwd }: PayloadOptions) {
	const record = (eventName: string, attributes: KeyValue[]) => ({
		timeUnixNano: "1765000000000000000",
		body: { stringValue: eventName },
		attributes: [
			text("event.name", eventName),
			text("conversation.id", sessionId),
			text("session.id", sessionId),
			...attributes,
		],
	});
	return {
		resourceLogs: [
			{
				resource: resource(cwd),
				scopeLogs: [
					{
						scope: { name: "egress-fixture" },
						logRecords: [
							record("user_prompt", [
								text("prompt", CONTENT_MARKERS.prompt),
								text(UNKNOWN_NAMES.attribute, SECRET_SHAPED.githubToken),
							]),
							record("tool_result", [
								text("arguments", CONTENT_MARKERS.toolInput),
								text("output", CONTENT_MARKERS.toolOutput),
								text("error.message", SECRET_SHAPED.awsAccessKey),
							]),
							record("assistant_response", [
								text("response", CONTENT_MARKERS.response),
							]),
							record(UNKNOWN_NAMES.event, [
								text("detail", SECRET_SHAPED.privateKeyHeader),
								text("remote", DISALLOWED_REPOSITORY.remote),
								text("branch", DISALLOWED_REPOSITORY.branch),
							]),
						],
					},
				],
			},
		],
	};
}

// 既知のspanに未知の属性とspan eventを足したものと、一覧に無い名前のspan。
export function tracesPayload({ sessionId, cwd = defaultCwd }: PayloadOptions) {
	const span = (name: string, attributes: KeyValue[], spanId: string) => ({
		traceId: "5b8efff798038103d269b633813fc60c",
		spanId,
		name,
		kind: 1,
		startTimeUnixNano: "1765000000000000000",
		endTimeUnixNano: "1765000001000000000",
		attributes: [
			text("conversation.id", sessionId),
			text("session.id", sessionId),
			text("cwd", cwd),
			...attributes,
		],
		events: [
			{
				timeUnixNano: "1765000000500000000",
				name: UNKNOWN_NAMES.spanEvent,
				attributes: [text("detail", CONTENT_MARKERS.toolOutput)],
			},
		],
	});
	return {
		resourceSpans: [
			{
				resource: resource(cwd),
				scopeSpans: [
					{
						scope: { name: "egress-fixture" },
						spans: [
							span(
								"turn",
								[
									text("user_prompt", CONTENT_MARKERS.prompt),
									text(UNKNOWN_NAMES.attribute, SECRET_SHAPED.password),
								],
								"eee19b7ec3c1b174",
							),
							span(
								UNKNOWN_NAMES.span,
								[text("detail", SECRET_SHAPED.githubToken)],
								"eee19b7ec3c1b175",
							),
						],
					},
				],
			},
		],
	};
}

// 既知の名前のmetricに未知の属性を足したものと、一覧に無い名前のmetric。
export function metricsPayload({
	sessionId,
	cwd = defaultCwd,
}: PayloadOptions) {
	const sum = (name: string, attributes: KeyValue[]) => ({
		name,
		unit: "1",
		sum: {
			aggregationTemporality: 1,
			isMonotonic: true,
			dataPoints: [
				{
					asInt: "1",
					timeUnixNano: "1765000000000000000",
					attributes: [
						text("conversation.id", sessionId),
						text("session.id", sessionId),
						...attributes,
					],
				},
			],
		},
	});
	return {
		resourceMetrics: [
			{
				resource: resource(cwd),
				scopeMetrics: [
					{
						scope: { name: "egress-fixture" },
						metrics: [
							sum("tool.call", [
								text(UNKNOWN_NAMES.attribute, CONTENT_MARKERS.toolInput),
							]),
							sum(UNKNOWN_NAMES.metric, [
								text("detail", SECRET_SHAPED.awsAccessKey),
							]),
						],
					},
				],
			},
		],
	};
}
