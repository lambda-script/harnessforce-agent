import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// 送信の実物の回帰test: agentが呼ぶmodelのAPI（AnthropicのMessages APIと、OpenAIのResponses API）の代わり。実物のagentを、agentの認証を持たない
// 端末でも同じ内容のsessionにするためである。1回目はtoolの呼び出し、toolの結果を受けた後は応答の文を返す。

export type ModelScript = {
	// agentに実行させるBashのcommand。
	command: string;
	// 最後の応答の文。
	reply: string;
};

type MessagesRequest = {
	stream?: boolean;
	tools?: { name: string }[];
	messages?: { role: string; content: unknown }[];
};

const hasToolResult = (request: MessagesRequest): boolean =>
	(request.messages ?? []).some(
		(message) =>
			Array.isArray(message.content) &&
			message.content.some(
				(block) => (block as { type?: string }).type === "tool_result",
			),
	);

function contentFor(request: MessagesRequest, script: ModelScript) {
	const canRunBash = (request.tools ?? []).some((tool) => tool.name === "Bash");
	return canRunBash && !hasToolResult(request)
		? {
				stopReason: "tool_use",
				block: {
					type: "tool_use",
					id: "toolu_egress_1",
					name: "Bash",
					input: {},
				},
				delta: {
					type: "input_json_delta",
					partial_json: JSON.stringify({
						command: script.command,
						description: "egress fixture",
					}),
				},
				full: {
					type: "tool_use",
					id: "toolu_egress_1",
					name: "Bash",
					input: { command: script.command, description: "egress fixture" },
				},
			}
		: {
				stopReason: "end_turn",
				block: { type: "text", text: "" },
				delta: { type: "text_delta", text: script.reply },
				full: { type: "text", text: script.reply },
			};
}

const USAGE = { input_tokens: 10, output_tokens: 10 };

function sse(request: MessagesRequest, script: ModelScript, model: string) {
	const content = contentFor(request, script);
	const events: [string, unknown][] = [
		[
			"message_start",
			{
				type: "message_start",
				message: {
					id: "msg_egress",
					type: "message",
					role: "assistant",
					model,
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: USAGE,
				},
			},
		],
		[
			"content_block_start",
			{ type: "content_block_start", index: 0, content_block: content.block },
		],
		[
			"content_block_delta",
			{ type: "content_block_delta", index: 0, delta: content.delta },
		],
		["content_block_stop", { type: "content_block_stop", index: 0 }],
		[
			"message_delta",
			{
				type: "message_delta",
				delta: { stop_reason: content.stopReason, stop_sequence: null },
				usage: { output_tokens: 10 },
			},
		],
		["message_stop", { type: "message_stop" }],
	];
	return events
		.map(
			([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
		)
		.join("");
}

type ResponsesRequest = {
	tools?: { name?: string; type?: string }[];
	input?: { type?: string }[];
};

// Codexのshellのtoolは、版とmodelで名前と引数の形が異なる。要求のtoolの一覧から選ぶ。
const SHELL_TOOLS = new Map<string, (command: string) => unknown>([
	["exec_command", (command) => ({ cmd: command })],
	["shell_command", (command) => ({ command })],
	["shell", (command) => ({ command: ["bash", "-lc", command] })],
]);

function responsesItem(request: ResponsesRequest, script: ModelScript) {
	const hasOutput = (request.input ?? []).some(
		(item) => item.type === "function_call_output",
	);
	// 要求の値で関数を引かず、知っている名前の側から探す。
	const requested = new Set((request.tools ?? []).map((item) => item.name));
	const [tool, argsOf] =
		[...SHELL_TOOLS].find(([name]) => requested.has(name)) ?? [];
	const args = argsOf?.(script.command);
	return tool && !hasOutput
		? {
				type: "function_call",
				id: "fc_egress_1",
				call_id: "call_egress_1",
				name: tool,
				arguments: JSON.stringify(args),
			}
		: {
				type: "message",
				id: "msg_egress_1",
				role: "assistant",
				content: [{ type: "output_text", text: script.reply }],
			};
}

function responsesSse(request: ResponsesRequest, script: ModelScript) {
	const response = { id: "resp_egress" };
	const events: [string, unknown][] = [
		["response.created", { type: "response.created", response }],
		[
			"response.output_item.done",
			{
				type: "response.output_item.done",
				output_index: 0,
				item: responsesItem(request, script),
			},
		],
		[
			"response.completed",
			{
				type: "response.completed",
				response: {
					...response,
					usage: {
						input_tokens: 10,
						input_tokens_details: null,
						output_tokens: 10,
						output_tokens_details: null,
						total_tokens: 20,
					},
				},
			},
		],
	];
	return events
		.map(
			([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
		)
		.join("");
}

export async function startModelStub(script: ModelScript) {
	let requestCount = 0;
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const path = request.url ?? "";
			if (request.method === "POST" && path.startsWith("/v1/responses")) {
				requestCount += 1;
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.end(
					responsesSse(
						JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"),
						script,
					),
				);
				return;
			}
			if (request.method !== "POST" || !path.startsWith("/v1/messages")) {
				response.writeHead(404, { "content-type": "application/json" });
				response.end('{"type":"error","error":{"type":"not_found_error"}}');
				return;
			}
			const body = JSON.parse(
				Buffer.concat(chunks).toString("utf8") || "{}",
			) as MessagesRequest & { model?: string };
			const model = body.model ?? "egress-stub";
			if (path.startsWith("/v1/messages/count_tokens")) {
				response.writeHead(200, { "content-type": "application/json" });
				response.end('{"input_tokens":10}');
				return;
			}
			requestCount += 1;
			if (body.stream) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.end(sse(body, script, model));
				return;
			}
			const content = contentFor(body, script);
			response.writeHead(200, { "content-type": "application/json" });
			response.end(
				JSON.stringify({
					id: "msg_egress",
					type: "message",
					role: "assistant",
					model,
					content: [content.full],
					stop_reason: content.stopReason,
					stop_sequence: null,
					usage: USAGE,
				}),
			);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		requestCount: () => requestCount,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
