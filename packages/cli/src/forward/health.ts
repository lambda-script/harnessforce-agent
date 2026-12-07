import https from "node:https";
import type { AgentProcess } from "../allow/agent-process.js";

// client-collection-control.md「転送口の起動」の4: 転送口の健全性の確かめ。CAで検証したTLSで、tokenと、接続元のCodexの
// processの組を付ける。転送口は200を返すときにその組を接続元として登録する。

export const HEALTH_PATH = "/harnessforce/health";
export const AGENT_PROCESS_HEADER = "harnessforce-agent-process";
export const FORWARD_HOST = "127.0.0.1";
const HEALTH_TIMEOUT_MS = 1_000;

export type HealthBody = {
	// 起動した経路（`login`、`helper`、hookのevent名）。
	startedBy: string;
	// 登録した接続元のCodexのprocessの数。
	sources: number;
};

export type Health =
	| ({ kind: "ok" } & HealthBody)
	// 受け口が無い、または上限の内に応答しない。
	| { kind: "absent" }
	// TLSの検証に失敗した。番号を別のprocessが使っている。
	| { kind: "untrusted" }
	// tokenを拒まれた、または転送口でない応答。
	| { kind: "refused" };

export type HealthRequest = {
	port: number;
	caCert: string;
	token: string;
	agentProcess: AgentProcess | undefined;
};

export const agentProcessHeaderValue = ({ pid, startedAt }: AgentProcess) =>
	`${pid}:${startedAt}`;

export function parseAgentProcessHeader(
	value: string | undefined,
): AgentProcess | undefined {
	const separator = value?.indexOf(":") ?? -1;
	if (value === undefined || separator <= 0) return undefined;
	const pid = Number(value.slice(0, separator));
	const startedAt = value.slice(separator + 1);
	return Number.isInteger(pid) && pid > 1 && startedAt !== ""
		? { pid, startedAt }
		: undefined;
}

const ABSENT_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"]);

function parseBody(text: string): HealthBody | undefined {
	try {
		const value: unknown = JSON.parse(text);
		if (typeof value !== "object" || value === null) return undefined;
		const { started_by: startedBy, sources } = value as Record<string, unknown>;
		return typeof startedBy === "string" && typeof sources === "number"
			? { startedBy, sources }
			: undefined;
	} catch {
		return undefined;
	}
}

export function checkHealth(request: HealthRequest): Promise<Health> {
	return new Promise((resolve) => {
		const call = https.get(
			{
				host: FORWARD_HOST,
				port: request.port,
				path: HEALTH_PATH,
				ca: request.caCert,
				// 接続を使い回さず、確かめのたびにTLSを検証する。
				agent: false,
				timeout: HEALTH_TIMEOUT_MS,
				headers: {
					authorization: `Bearer ${request.token}`,
					...(request.agentProcess
						? {
								[AGENT_PROCESS_HEADER]: agentProcessHeaderValue(
									request.agentProcess,
								),
							}
						: {}),
				},
			},
			(response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => {
					const body =
						response.statusCode === 200
							? parseBody(Buffer.concat(chunks).toString("utf8"))
							: undefined;
					resolve(body ? { kind: "ok", ...body } : { kind: "refused" });
				});
				response.on("error", () => resolve({ kind: "absent" }));
			},
		);
		let hasTimedOut = false;
		call.on("timeout", () => {
			hasTimedOut = true;
			call.destroy();
		});
		call.on("error", (error: NodeJS.ErrnoException) =>
			resolve(
				hasTimedOut || ABSENT_CODES.has(error.code ?? "")
					? { kind: "absent" }
					: { kind: "untrusted" },
			),
		);
	});
}
