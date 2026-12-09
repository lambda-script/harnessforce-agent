import type { Fetch } from "@harnessforce/agent-core/types";
import { underBase } from "@harnessforce/agent-core/url";
import type { IssueCandidate } from "../run/issues.js";
import { REQUEST_TIMEOUT_MS, readJsonObjectBody } from "../shared/http.js";

// client-collection-control.md「CLIで記録する」: `harnessforce session`がApiTokenで呼ぶ要求。形の正本は
// `@harnessforce/semconv`の`ISSUE_SESSION_REQUESTS`で、MCPの`list_issues`、`start_session`、`complete_session`と同じ処理を呼ぶ。

type Answer = { status: number; body: Record<string, unknown> | undefined };

async function request(
	url: URL,
	init: { method: "GET" } | { method: "POST"; body: unknown },
	accessToken: string,
	fetchImpl: Fetch,
): Promise<Answer | undefined> {
	try {
		const response = await fetchImpl(url, {
			method: init.method,
			headers: {
				accept: "application/json",
				authorization: `Bearer ${accessToken}`,
				...(init.method === "POST"
					? { "content-type": "application/json" }
					: {}),
			},
			...(init.method === "POST" ? { body: JSON.stringify(init.body) } : {}),
			// ApiTokenをredirect先へ送らない。3xxは想定外のstatusとして扱う。
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		return {
			status: response.status,
			body: await readJsonObjectBody(response),
		};
	} catch {
		return undefined;
	}
}

// 401はApiTokenのsessionがrefreshして呼び直す。`not_found`の登録は、Issueが無い場合である。
export type WriteOutcome<T> =
	| { kind: "ok"; value: T }
	| { kind: "unauthorized" }
	| { kind: "forbidden" }
	| { kind: "conflict" }
	| { kind: "not_found" }
	| { kind: "failed" };

function refusal(answer: Answer | undefined): WriteOutcome<never> {
	if (answer?.status === 401) return { kind: "unauthorized" };
	if (answer?.status === 403) return { kind: "forbidden" };
	if (answer?.status === 409) return { kind: "conflict" };
	if (answer?.status === 404) return { kind: "not_found" };
	return { kind: "failed" };
}

const stringOf = (body: Record<string, unknown> | undefined, key: string) =>
	typeof body?.[key] === "string" ? (body[key] as string) : undefined;

export async function registerSession(
	base: URL,
	body: { issue_identifier: string; agent: string; agent_session_id: string },
	accessToken: string,
	fetchImpl: Fetch,
): Promise<WriteOutcome<{ sessionId: string }>> {
	const answer = await request(
		underBase(base, "api/v1/sessions"),
		{ method: "POST", body },
		accessToken,
		fetchImpl,
	);
	const sessionId = stringOf(answer?.body, "session_id");
	if ((answer?.status === 200 || answer?.status === 201) && sessionId)
		return { kind: "ok", value: { sessionId } };
	return refusal(answer);
}

export async function completeSession(
	base: URL,
	sessionId: string,
	accessToken: string,
	fetchImpl: Fetch,
): Promise<WriteOutcome<{ sessionId: string; completedAt: string }>> {
	const answer = await request(
		underBase(
			base,
			`api/v1/sessions/${encodeURIComponent(sessionId)}/complete`,
		),
		{ method: "POST", body: {} },
		accessToken,
		fetchImpl,
	);
	const completed = stringOf(answer?.body, "session_id");
	const completedAt = stringOf(answer?.body, "completed_at");
	if (answer?.status === 200 && completed && completedAt)
		return { kind: "ok", value: { sessionId: completed, completedAt } };
	return refusal(answer);
}

export type SearchOutcome =
	| { kind: "ok"; candidates: IssueCandidate[] }
	| { kind: "unauthorized" }
	| { kind: "failed" };

// 解決済みと取り消しを除いたProjectのIssueを、更新の新しい順に探す。`list_issues`の`q`と同じ文字列を渡す。
export async function searchIssues(
	base: URL,
	projectKey: string,
	word: string,
	accessToken: string,
	fetchImpl: Fetch,
): Promise<SearchOutcome> {
	const url = underBase(base, "api/v1/issues");
	url.searchParams.set("project", projectKey);
	url.searchParams.set("q", `-status:resolved,not_planned ${word}`);
	url.searchParams.set("sort", "updated");
	const answer = await request(url, { method: "GET" }, accessToken, fetchImpl);
	if (answer?.status === 401) return { kind: "unauthorized" };
	const items = answer?.status === 200 ? answer.body?.items : undefined;
	if (!Array.isArray(items)) return { kind: "failed" };
	const candidates: IssueCandidate[] = [];
	for (const item of items) {
		const identifier = (item as Record<string, unknown> | null)?.identifier;
		const title = (item as Record<string, unknown> | null)?.title;
		if (typeof identifier !== "string" || typeof title !== "string")
			return { kind: "failed" };
		candidates.push({ identifier, title });
	}
	return { kind: "ok", candidates };
}
