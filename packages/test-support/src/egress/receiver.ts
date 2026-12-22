import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

// client-collection-control.md「送信の実物の回帰test」: 端末から実際に出るものを、送信の時点で捕まえる手元の受け口。
// hookのHTTP、agentのOTLP/HTTP、CLIのRead APIの要求を1つのportで受け、要求をそのまま記録する。

export type CapturedRequest = {
	method: string;
	// queryを含むpath。
	path: string;
	headers: Record<string, string>;
	body: string;
	// 受けたままのbyte列。OTLPのprotobufやgzipを、文字列を経ずに中継するために持つ。
	bytes: Buffer;
};

export type Reply = {
	status: number;
	headers?: Record<string, string>;
	body?: string;
};

// 要求ごとの応答。undefinedを返した要求は既定の応答（200の空のJSON object）で答える。
export type Responder = (
	request: CapturedRequest,
) => Reply | undefined | Promise<Reply | undefined>;

export type Receiver = {
	// `http://127.0.0.1:<port>`。
	url: string;
	requests: CapturedRequest[];
	// pathが接頭辞で始まる要求だけ。
	requestsTo(pathPrefix: string): CapturedRequest[];
	respond(responder: Responder): void;
	close(): Promise<void>;
};

const DEFAULT_REPLY: Reply = {
	status: 200,
	headers: { "content-type": "application/json" },
	body: "{}",
};

async function readBody(request: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}

const headersOf = (request: IncomingMessage): Record<string, string> =>
	Object.fromEntries(
		Object.entries(request.headers).map(([name, value]) => [
			name,
			Array.isArray(value) ? value.join(", ") : (value ?? ""),
		]),
	);

function write(response: ServerResponse, reply: Reply): void {
	response.writeHead(reply.status, reply.headers);
	response.end(reply.body ?? "");
}

// 127.0.0.1の空いたportで待ち受ける。利用者のportと重ならないよう、番号はOSに選ばせる。
export async function startReceiver(): Promise<Receiver> {
	const requests: CapturedRequest[] = [];
	let responder: Responder = () => undefined;
	const server = createServer((request, response) => {
		void readBody(request)
			.then(async (bytes) => {
				const captured: CapturedRequest = {
					method: request.method ?? "",
					path: request.url ?? "",
					headers: headersOf(request),
					body: bytes.toString("utf8"),
					bytes,
				};
				requests.push(captured);
				write(response, (await responder(captured)) ?? DEFAULT_REPLY);
			})
			.catch(() => response.destroy());
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		requestsTo: (pathPrefix) =>
			requests.filter((request) => request.path.startsWith(pathPrefix)),
		respond: (next) => {
			responder = next;
		},
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
