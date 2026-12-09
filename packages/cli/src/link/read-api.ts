import { isObject } from "@harnessforce/agent-core/object";
import type { Fetch } from "@harnessforce/agent-core/types";
import { underBase } from "@harnessforce/agent-core/url";
import { REQUEST_TIMEOUT_MS, readJsonObjectBody } from "../shared/http.js";

// client-collection-control.md「serverのAPI」: `harnessforce link`と`harnessforce status`がApiTokenで呼ぶ要求。形の正本は
// `@harnessforce/semconv`の`REPOSITORY_LINK_REQUESTS`。`GET /api/v1/projects`はRead APIの一覧（read-api.md）。
// 応答の値は端末へ出すため、契約（UUIDと日時）に合わない値は受け取らない。

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json | undefined };

async function request(
	url: URL,
	init: { method: "GET" } | { method: "POST" | "PUT"; body: unknown },
	accessToken: string,
	fetchImpl: Fetch,
): Promise<Answer | undefined> {
	const hasBody = init.method !== "GET";
	try {
		const response = await fetchImpl(url, {
			method: init.method,
			headers: {
				accept: "application/json",
				authorization: `Bearer ${accessToken}`,
				...(hasBody ? { "content-type": "application/json" } : {}),
			},
			...(hasBody ? { body: JSON.stringify(init.body) } : {}),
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

// 401はApiTokenのsessionがrefreshして呼び直す。403はViewerか、操作を許さないロール。
export type LinkOutcome<T> =
	| { kind: "ok"; value: T }
	| { kind: "unauthorized" }
	| { kind: "forbidden" }
	| { kind: "conflict" }
	| { kind: "not_found" }
	| { kind: "failed" };

function refusal(answer: Answer | undefined): LinkOutcome<never> {
	if (answer?.status === 401) return { kind: "unauthorized" };
	if (answer?.status === 403) return { kind: "forbidden" };
	if (answer?.status === 409) return { kind: "conflict" };
	if (answer?.status === 404) return { kind: "not_found" };
	return { kind: "failed" };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isUuid = (value: unknown): value is string =>
	typeof value === "string" && UUID.test(value);
const isInstant = (value: unknown): value is string =>
	typeof value === "string" &&
	INSTANT.test(value) &&
	!Number.isNaN(Date.parse(value));
const isText = (value: unknown): value is string => typeof value === "string";

export type ProjectRef = { id: string; key: string; name: string };

function projectOf(value: unknown): ProjectRef | undefined {
	if (!isObject(value)) return undefined;
	const { id, key, name } = value;
	return isUuid(id) && isText(key) && isText(name)
		? { id, key, name }
		: undefined;
}

type PendingRequest = {
	id: string;
	project: ProjectRef;
	requestedAt: string;
	isMine: boolean;
};

type DeclinedRequest = {
	project: { key: string; name: string };
	requestedAt: string;
	declinedAt: string;
};

// `GET /api/v1/cli/repository-status`の応答。`project`はrepositoryを割り当てたProject。
export type RepositoryStatus = {
	repository: string;
	isImported: boolean;
	repositoryId: string | undefined;
	project: ProjectRef | undefined;
	pendingRequest: PendingRequest | undefined;
	declinedRequest: DeclinedRequest | undefined;
	installUrl: string | undefined;
};

// `null`の欄はundefined、形の違う欄は`invalid`。
const nullable = <T>(
	value: unknown,
	parse: (value: unknown) => T | undefined,
): T | undefined | "invalid" =>
	value === null ? undefined : (parse(value) ?? "invalid");

function pendingOf(value: unknown): PendingRequest | undefined {
	if (!isObject(value)) return undefined;
	const project = projectOf(value.project);
	const { id, requested_at: requestedAt, requested_by_me: isMine } = value;
	return project &&
		isUuid(id) &&
		isInstant(requestedAt) &&
		typeof isMine === "boolean"
		? { id, project, requestedAt, isMine }
		: undefined;
}

function declinedOf(value: unknown): DeclinedRequest | undefined {
	if (!isObject(value) || !isObject(value.project)) return undefined;
	const { key, name } = value.project;
	const { requested_at: requestedAt, declined_at: declinedAt } = value;
	return isText(key) &&
		isText(name) &&
		isInstant(requestedAt) &&
		isInstant(declinedAt)
		? { project: { key, name }, requestedAt, declinedAt }
		: undefined;
}

// 導入の画面はブラウザで開くため、httpsとhttpだけを受け取る。
function installUrlOf(value: unknown): string | undefined {
	if (!isText(value) || !URL.canParse(value)) return undefined;
	const { protocol } = new URL(value);
	return protocol === "https:" || protocol === "http:" ? value : undefined;
}

function parseRepositoryStatus(
	body: Json | undefined,
): RepositoryStatus | undefined {
	if (!body) return undefined;
	const { repository, imported } = body;
	const repositoryId = nullable(body.repository_id, (v) =>
		isUuid(v) ? v : undefined,
	);
	const project = nullable(body.project, projectOf);
	const pendingRequest = nullable(body.pending_request, pendingOf);
	const declinedRequest = nullable(body.declined_request, declinedOf);
	const installUrl = nullable(body.install_url, installUrlOf);
	if (
		!isText(repository) ||
		typeof imported !== "boolean" ||
		repositoryId === "invalid" ||
		project === "invalid" ||
		pendingRequest === "invalid" ||
		declinedRequest === "invalid" ||
		installUrl === "invalid"
	)
		return undefined;
	// 取り込んだrepositoryはidを持つ。持たなければ、割り当てと依頼の要求を作れない。
	if (imported && repositoryId === undefined) return undefined;
	return {
		repository,
		isImported: imported,
		repositoryId,
		project,
		pendingRequest,
		declinedRequest,
		installUrl,
	};
}

/** `repository`は`<owner>/<name>`。 */
export async function readRepositoryStatus(
	base: URL,
	repository: string,
	accessToken: string,
	fetchImpl: Fetch,
): Promise<LinkOutcome<RepositoryStatus>> {
	const url = underBase(base, "api/v1/cli/repository-status");
	url.searchParams.set("repository", repository);
	const answer = await request(url, { method: "GET" }, accessToken, fetchImpl);
	const status =
		answer?.status === 200 ? parseRepositoryStatus(answer.body) : undefined;
	return status ? { kind: "ok", value: status } : refusal(answer);
}

// 一覧を辿る上限。Projectの数がこれを超えるWorkspaceでは、`--project`で指す。
const MAX_PROJECT_PAGES = 20;

/** Workspaceの削除を受け付けていないProjectの一覧（作成の新しい順）。 */
export async function listProjects(
	base: URL,
	accessToken: string,
	fetchImpl: Fetch,
): Promise<LinkOutcome<ProjectRef[]>> {
	const projects: ProjectRef[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < MAX_PROJECT_PAGES; page += 1) {
		const url = underBase(base, "api/v1/projects");
		url.searchParams.set("limit", "100");
		if (cursor !== undefined) url.searchParams.set("cursor", cursor);
		const answer = await request(
			url,
			{ method: "GET" },
			accessToken,
			fetchImpl,
		);
		const items = answer?.status === 200 ? answer.body?.items : undefined;
		if (!Array.isArray(items)) return refusal(answer);
		for (const item of items) {
			const project = projectOf(item);
			if (!project) return { kind: "failed" };
			projects.push(project);
		}
		const next = answer?.body?.next_cursor;
		if (next === null) return { kind: "ok", value: projects };
		if (!isText(next)) return { kind: "failed" };
		cursor = next;
	}
	return { kind: "ok", value: projects };
}

export async function createProject(
	base: URL,
	project: { key: string; name: string },
	accessToken: string,
	fetchImpl: Fetch,
): Promise<LinkOutcome<ProjectRef>> {
	const answer = await request(
		underBase(base, "api/v1/projects"),
		{ method: "POST", body: project },
		accessToken,
		fetchImpl,
	);
	const created = answer?.status === 201 ? projectOf(answer.body) : undefined;
	return created ? { kind: "ok", value: created } : refusal(answer);
}

export async function setRepositoryProject(
	base: URL,
	repositoryId: string,
	projectId: string,
	accessToken: string,
	fetchImpl: Fetch,
): Promise<LinkOutcome<undefined>> {
	const answer = await request(
		underBase(
			base,
			`api/v1/repositories/${encodeURIComponent(repositoryId)}/project`,
		),
		{ method: "PUT", body: { project_id: projectId } },
		accessToken,
		fetchImpl,
	);
	return answer?.status === 200 &&
		answer.body?.repository_id === repositoryId &&
		answer.body.project_id === projectId
		? { kind: "ok", value: undefined }
		: refusal(answer);
}

/** 同じrepositoryで既に待っている依頼があれば、serverはそれを返す（依頼したProjectは指したものと違いうる）。 */
export async function requestAssignment(
	base: URL,
	repositoryId: string,
	projectId: string,
	accessToken: string,
	fetchImpl: Fetch,
): Promise<LinkOutcome<{ id: string; projectId: string }>> {
	const answer = await request(
		underBase(
			base,
			`api/v1/repositories/${encodeURIComponent(repositoryId)}/assignment-requests`,
		),
		{ method: "POST", body: { project_id: projectId } },
		accessToken,
		fetchImpl,
	);
	const body = answer?.body;
	const id = body?.id;
	const requestedProjectId = body?.project_id;
	const isRequested =
		(answer?.status === 201 || answer?.status === 200) &&
		body?.repository_id === repositoryId &&
		body?.status === "pending";
	return isRequested && isUuid(id) && isUuid(requestedProjectId)
		? { kind: "ok", value: { id, projectId: requestedProjectId } }
		: refusal(answer);
}
