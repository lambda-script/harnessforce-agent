import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Fixture = { origin: string; close: () => Promise<void> };

export type Route = {
	body: string;
	csp?: string;
	status?: number;
	contentType?: string;
};

/** 検証の対象のappに見立てた、決まったpageを返す小さなserver。 */
export async function serve(
	routes: (origin: string) => Record<string, Route>,
): Promise<Fixture> {
	let origin = "";
	const server: Server = createServer((request, response) => {
		const route = routes(origin)[request.url?.split("?")[0] ?? ""];
		if (request.url === "/favicon.ico") {
			response.writeHead(204).end();
			return;
		}
		if (!route) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(route.status ?? 200, {
			"content-type": route.contentType ?? "text/html; charset=utf-8",
			...(route.csp ? { "content-security-policy": route.csp } : {}),
		});
		response.end(route.body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		origin,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
