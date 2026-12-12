import type { Fetch } from "@harnessforce/agent-core/types";
import { underBase } from "@harnessforce/agent-core/url";
import type {
	SessionImport,
	SessionRegistration,
	SessionWorkLocation,
} from "@harnessforce/semconv";
import { REQUEST_TIMEOUT_MS, readJsonObjectBody } from "../shared/http.js";
import { sessionStateKey } from "./state.js";

// ingest-api.md: `/v1/imports/sessions`は1 requestあたり最大100 session。
const BATCH_SIZE = 100;
// correlation.md「session import」: 429と503は同じ要求を3回まで再送し、Retry-Afterは60秒を上限とする。
const MAX_RESENDS = 3;
const MAX_RETRY_AFTER_SECONDS = 60;
// 上限や課金状態でdropされたsessionは、制限が解除されれば受け付けられるため、送り終えたものとしない。
const LIMIT_REASONS = new Set(["monthly_event_limit", "workspace_read_only"]);

type LimitReason = "monthly_event_limit" | "workspace_read_only";

export type SendResult =
	// invalid: schemaに違反したため取り込まれなかったsession（再送しても受け付けられない）。
	| {
			kind: "done";
			imported: number;
			invalid: number;
			invalidSessions: SessionImport[];
	  }
	// notImported: この回で取り込めなかったsessionと、送らなかったsessionの合計。
	| { kind: "limited"; reason: LimitReason; notImported: number }
	| { kind: "unauthorized" }
	| { kind: "failed" };

type Transport = {
	// ingestの送信先（CLIの宛先の決め方で決めた値）。
	endpoint: URL;
	ingestKey: string;
	fetch: Fetch;
	sleep: (ms: number) => Promise<void>;
};

type SendOptions = Transport & {
	sessions: readonly SessionImport[];
	// 200を受けた要求のうち、送り終えたsessionを状態fileに記録する。
	record: (sessionIds: readonly string[]) => Promise<void>;
};

type Rejection = { index: number; reason: string };
type Reply =
	| { kind: "accepted"; accepted: number; rejected: Rejection[] }
	| { kind: "busy"; retryAfterMs: number }
	| { kind: "unauthorized" }
	| { kind: "failed" };

function retryAfterMs(header: string | null): number {
	const seconds =
		header !== null && /^\d+$/.test(header) ? Number(header) : Infinity;
	return Math.min(seconds, MAX_RETRY_AFTER_SECONDS) * 1000;
}

// ingest-api.md「汎用ingest API」の200の応答`{accepted, rejected[]}`。indexが要求の外を指すものは解釈できない。
function parseResult(
	body: Record<string, unknown> | undefined,
	size: number,
): { accepted: number; rejected: Rejection[] } | undefined {
	if (!body || !Array.isArray(body.rejected)) return undefined;
	const { accepted } = body;
	if (
		typeof accepted !== "number" ||
		!Number.isInteger(accepted) ||
		accepted < 0
	)
		return undefined;
	const rejected: Rejection[] = [];
	for (const item of body.rejected as unknown[]) {
		const { index, reason } = (item ?? {}) as Record<string, unknown>;
		if (
			typeof index !== "number" ||
			!Number.isInteger(index) ||
			index < 0 ||
			index >= size ||
			typeof reason !== "string"
		)
			return undefined;
		rejected.push({ index, reason });
	}
	return { accepted, rejected };
}

async function post(
	url: URL,
	options: Transport,
	batch: readonly unknown[],
): Promise<Reply> {
	try {
		const response = await options.fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${options.ingestKey}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(batch),
			// keyを別の宛先へ送らないため、redirectは追わない。
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		if (response.status !== 200) {
			await response.body?.cancel();
			if (response.status === 401) return { kind: "unauthorized" };
			if (response.status === 429 || response.status === 503)
				return {
					kind: "busy",
					retryAfterMs: retryAfterMs(response.headers.get("retry-after")),
				};
			return { kind: "failed" };
		}
		const result = parseResult(
			await readJsonObjectBody(response),
			batch.length,
		);
		return result ? { kind: "accepted", ...result } : { kind: "failed" };
	} catch {
		return { kind: "failed" };
	}
}

async function postWithResends(
	url: URL,
	options: Transport,
	batch: readonly unknown[],
): Promise<Exclude<Reply, { kind: "busy" }>> {
	for (let resends = 0; ; resends += 1) {
		const reply = await post(url, options, batch);
		if (reply.kind !== "busy") return reply;
		if (resends === MAX_RESENDS) return { kind: "failed" };
		await options.sleep(reply.retryAfterMs);
	}
}

// correlation.md「session import」: 100件ずつ送り、200を受けた要求のsessionを記録する。失敗したら残りを送らずに止める。
export async function sendSessions(options: SendOptions): Promise<SendResult> {
	const url = underBase(options.endpoint, "v1/imports/sessions");
	let imported = 0;
	const invalidSessions: SessionImport[] = [];
	for (let start = 0; start < options.sessions.length; start += BATCH_SIZE) {
		const batch = options.sessions.slice(start, start + BATCH_SIZE);
		const reply = await postWithResends(url, options, batch);
		if (reply.kind !== "accepted") return reply;
		const limited = reply.rejected.filter((r) => LIMIT_REASONS.has(r.reason));
		const limitedIndexes = new Set(limited.map((r) => r.index));
		await options.record(
			batch
				.filter((_, index) => !limitedIndexes.has(index))
				.map(sessionStateKey),
		);
		const [firstLimited] = limited;
		if (firstLimited) {
			const unsent = options.sessions.length - (start + batch.length);
			return {
				kind: "limited",
				reason: firstLimited.reason as LimitReason,
				notImported: limitedIndexes.size + unsent,
			};
		}
		for (const index of new Set(reply.rejected.map((r) => r.index)))
			invalidSessions.push(batch[index] as SessionImport);
		// correlation.md「session import」: 取り込んだ件数は`accepted`の合計とする。
		imported += reply.accepted;
	}
	return {
		kind: "done",
		imported,
		invalid: invalidSessions.length,
		invalidSessions,
	};
}

export type ElementsResult =
	| { kind: "done" }
	| { kind: "unauthorized" }
	| { kind: "failed" };

// 受け取る側が冪等に保存する要素を100件ずつ送る。状態fileに記録せず、実行のたびに送り直す。schemaの違反で受け付けられなかった
// 要素は、再送しても受け付けられないため数えない。
async function sendIdempotent(
	path: string,
	options: Transport & { elements: readonly unknown[] },
): Promise<ElementsResult> {
	const url = underBase(options.endpoint, path);
	for (let start = 0; start < options.elements.length; start += BATCH_SIZE) {
		const reply = await postWithResends(
			url,
			options,
			options.elements.slice(start, start + BATCH_SIZE),
		);
		if (reply.kind !== "accepted") return reply;
	}
	return { kind: "done" };
}

/**
 * correlation.md「sessionの作業位置」: 取り込むsessionの作業位置とcommitを`/v1/sessions/locations`へ送る。受け取る側は組とcommit
 * で冪等に保存する。
 */
export const sendWorkLocations = (
	options: Transport & { locations: readonly SessionWorkLocation[] },
): Promise<ElementsResult> =>
	sendIdempotent("v1/sessions/locations", {
		...options,
		elements: options.locations,
	});

/**
 * session-scope.md「別のWorkspace」: 帰属先と別のWorkspaceの同意済みのrepositoryで作業したsessionの登録を`/v1/sessions`へ送る。
 * 受け取る側はagentとsession IDで冪等に保存する。
 */
export const sendRegistrations = (
	options: Transport & { registrations: readonly SessionRegistration[] },
): Promise<ElementsResult> =>
	sendIdempotent("v1/sessions", {
		...options,
		elements: options.registrations,
	});
