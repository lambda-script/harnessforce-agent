import { setTimeout as sleep } from "node:timers/promises";
import type { CapturedRequest, Reply, Responder } from "./receiver.js";

// docs/specs/release-checks.md「stagingでの動作確認」: 手元の受け口が受けたingestへの要求を、stagingのingestへ中継し、
// stagingの答えとRead APIで、送ったものが読めることを判定する。

const STAGING_WEB = "https://stg.harnessforce.dev";
const STAGING_INGEST = "https://stg-ingest.harnessforce.dev";
const INGEST_KEY_NAME = "HARNESSFORCE_STG_INGEST_KEY";
const API_TOKEN_NAME = "HARNESSFORCE_STG_API_TOKEN";

type FetchImpl = (url: URL, init: RequestInit) => Promise<Response>;

export type Staging = {
	web: string;
	ingest: string;
	ingestKey: string;
	apiToken: string;
};

/** 足りないsecretは名前だけを示して失敗する。確かめずに通ることが無いよう、skipにしない。 */
export function stagingFrom(
	env: Readonly<Record<string, string | undefined>>,
): Staging {
	const missing = [INGEST_KEY_NAME, API_TOKEN_NAME].filter(
		(name) => !env[name],
	);
	if (missing.length > 0)
		throw new Error(`missing secrets: ${missing.join(", ")}`);
	return {
		web: STAGING_WEB,
		ingest: STAGING_INGEST,
		ingestKey: env[INGEST_KEY_NAME] as string,
		apiToken: env[API_TOKEN_NAME] as string,
	};
}

export type Relayed = {
	path: string;
	// 送った要素の数。JSONの配列でない要求（OTLP）はundefined。
	sent: number | undefined;
	// stagingが答えなければundefined。
	status: number | undefined;
	answer: string;
};

const RELAY_TIMEOUT_MS = 15_000;
// 送った側の形式と版を、stagingからも本物の要求と同じに見せる。keyは中継が付け替える。
const FORWARDED_HEADERS = ["content-type", "content-encoding", "user-agent"];
const RETURNED_HEADERS = ["content-type", "harnessforce-client-update"];

const pick = (names: readonly string[], read: (name: string) => unknown) =>
	Object.fromEntries(
		names.flatMap((name) => {
			const value = read(name);
			return typeof value === "string" ? [[name, value]] : [];
		}),
	) as Record<string, string>;

function countOf(request: CapturedRequest): number | undefined {
	try {
		const body: unknown = JSON.parse(request.body);
		return Array.isArray(body) ? body.length : undefined;
	} catch {
		return undefined;
	}
}

/** 本物のkeyはこの中継だけが持つ。端末のprocess、設定、logには渡らない。 */
export function relayTo(
	{ ingest, ingestKey }: Pick<Staging, "ingest" | "ingestKey">,
	{ fetchImpl = fetch as FetchImpl }: { fetchImpl?: FetchImpl } = {},
): { respond: Responder; relayed: Relayed[] } {
	const relayed: Relayed[] = [];
	const respond = async (request: CapturedRequest): Promise<Reply> => {
		const base = { path: request.path, sent: countOf(request) };
		try {
			const response = await fetchImpl(new URL(request.path, ingest), {
				method: request.method,
				headers: {
					...pick(FORWARDED_HEADERS, (name) => request.headers[name]),
					authorization: `Bearer ${ingestKey}`,
				},
				body: new Uint8Array(request.bytes),
				redirect: "manual",
				signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
			});
			const answer = await response.text();
			relayed.push({ ...base, status: response.status, answer });
			return {
				status: response.status,
				headers: pick(RETURNED_HEADERS, (name) => response.headers.get(name)),
				body: answer,
			};
		} catch (error) {
			const answer = error instanceof Error ? error.name : "unknown error";
			relayed.push({ ...base, status: undefined, answer });
			return { status: 502 };
		}
	};
	return { respond, relayed };
}

function refusalOf({ path, sent, status, answer }: Relayed): string[] {
	if (status === undefined)
		return [`staging did not answer ${path} (${answer})`];
	if (status < 200 || status >= 300)
		return [`staging answered HTTP ${status} to ${path}: ${answer}`];
	if (sent === undefined) return [];
	let result: { accepted?: unknown; rejected?: unknown } = {};
	try {
		result = JSON.parse(answer) as typeof result;
	} catch {}
	const isAllAccepted =
		result.accepted === sent &&
		Array.isArray(result.rejected) &&
		result.rejected.length === 0;
	return isAllAccepted
		? []
		: [`staging did not accept all ${sent} items sent to ${path}: ${answer}`];
}

/** hookとCLIが送るすべてのpathが1回以上送られ、stagingがすべての要素を受け付けたか。空なら合格。 */
export function sendingProblems(
	paths: readonly string[],
	relayed: readonly Relayed[],
): string[] {
	const sentPaths = new Set(relayed.map(({ path }) => path));
	return [
		...paths
			.filter((path) => !sentPaths.has(`/${path}`))
			.map((path) => `nothing was sent to /${path}`),
		...new Set(relayed.flatMap(refusalOf)),
	];
}

export type SentSession = { agent: string; sessionId: string };

// 一覧に現れるまで、合わせて2分待つ。
const READ_ATTEMPTS = 13;
const READ_INTERVAL_MS = 10_000;
const READ_TIMEOUT_MS = 10_000;

type SessionPage = {
	items?: { agent?: unknown; agent_session_id?: unknown }[];
	next_cursor?: unknown;
};

/** 送ったすべてのsessionが、stagingの`GET /api/v1/sessions`で読めるか。空なら合格。 */
export async function readBackProblems(
	sessions: readonly SentSession[],
	since: Date,
	{ web, apiToken }: Pick<Staging, "web" | "apiToken">,
	{
		fetchImpl = fetch as FetchImpl,
		wait = sleep,
	}: { fetchImpl?: FetchImpl; wait?: (ms: number) => Promise<unknown> } = {},
): Promise<string[]> {
	const keyOf = (agent: unknown, id: unknown) => `${agent} ${id}`;
	const read = async () => {
		const found = new Set<string>();
		let cursor: string | undefined;
		do {
			const url = new URL("/api/v1/sessions", web);
			url.searchParams.set("from", since.toISOString());
			// 期間の終わりは排他的である。この確認の間に始まったsessionを必ず含める。
			url.searchParams.set("to", new Date(Date.now() + 60_000).toISOString());
			url.searchParams.set("limit", "100");
			if (cursor !== undefined) url.searchParams.set("cursor", cursor);
			const response = await fetchImpl(url, {
				headers: { authorization: `Bearer ${apiToken}` },
				redirect: "manual",
				signal: AbortSignal.timeout(READ_TIMEOUT_MS),
			});
			if (!response.ok) {
				await response.body?.cancel();
				return { found, failedStatus: response.status };
			}
			const page = (await response.json()) as SessionPage;
			for (const item of page.items ?? [])
				found.add(keyOf(item.agent, item.agent_session_id));
			cursor =
				typeof page.next_cursor === "string" ? page.next_cursor : undefined;
		} while (cursor !== undefined);
		return { found, failedStatus: undefined };
	};

	let missing = sessions;
	let detail = "";
	for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
		if (attempt > 0) await wait(READ_INTERVAL_MS);
		try {
			const { found, failedStatus } = await read();
			if (failedStatus === 401 || failedStatus === 403)
				return [
					`staging refused ${API_TOKEN_NAME} (HTTP ${failedStatus}), so what was sent could not be read back. A token from \`harnessforce login\` expires after 1 hour and cannot be this secret`,
				];
			detail = failedStatus === undefined ? "" : ` (HTTP ${failedStatus})`;
			missing = sessions.filter(
				({ agent, sessionId }) => !found.has(keyOf(agent, sessionId)),
			);
			if (missing.length === 0) return [];
		} catch (error) {
			detail = ` (${error instanceof Error ? error.name : "unknown error"})`;
		}
	}
	return missing.map(
		({ agent, sessionId }) =>
			`staging does not list the ${agent} session ${sessionId}${detail}`,
	);
}
