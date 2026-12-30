import {
	type CapturedRequest,
	type Receiver,
	type Reply,
	type Responder,
	startReceiver,
} from "./receiver.js";

// client-collection-control.md「送信の実物の回帰test」: 手元の受け口の上で、Harnessforceの`apps/web`（loginとRead API）と
// ingestを演じる。CLIとhookを本物の宛先と同じ経路で動かし、端末から出た要求をWorkspaceごとに取り出す。

// `GET /api/v1/repositories`の1要素。Projectの欄を省くと、S0をdeployする前のserverの応答になる。
export type FakeRepository = {
	repository: string;
	project_id?: string;
	project_key?: string;
};

export type FakeIssue = { identifier: string; projectKey: string };

export type FakeWorkspace = {
	id: string;
	repositories: FakeRepository[];
	issues?: FakeIssue[];
	// Workspaceが保存する本文の区分。
	content?: { prompts: boolean; modelAndTools: boolean };
	// trueの間、このWorkspaceのRead APIとingestは401を返す（失効したkeyとApiToken）。
	isRevoked?: boolean;
	// trueの間、このWorkspaceの`GET /api/v1/repositories`は503を返す（serverの障害）。
	isListUnavailable?: boolean;
};

export type FakeHarnessforce = {
	receiver: Receiver;
	// `apps/web`のbase URLとingestのendpoint。どちらも同じ受け口を指す。
	url: string;
	ingestEndpoint: string;
	workspace(id: string): FakeWorkspace;
	// loginのauthorization codeに使う値。`POST /api/v1/cli/credentials`は、codeが指すWorkspaceのkeyを発行する。
	loginCode(workspaceId: string): string;
	ingestKey(workspaceId: string): string;
	// ingest（`/v1/`）へ届いた要求のうち、そのWorkspaceのkeyを付けたもの。
	ingestRequests(workspaceId: string): CapturedRequest[];
	// ingestへ届いたすべての要求。keyの無いものを含む。
	allIngestRequests(): CapturedRequest[];
	close(): Promise<void>;
};

const FAR_FUTURE = "2099-01-01T00:00:00Z";
const INGEST_PREFIX = "/v1/";
const CODE_PREFIX = "egress-code-";

const json = (status: number, body: unknown): Reply => ({
	status,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

const keyOf = (workspaceId: string) => `hf_ik_${workspaceId}_egress`;
const accessTokenOf = (workspaceId: string) => `hf_at_${workspaceId}_egress`;

const bearerOf = (request: CapturedRequest): string | undefined =>
	/^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];

function credentialsReply(
	request: CapturedRequest,
	workspaces: ReadonlyMap<string, FakeWorkspace>,
	ingestEndpoint: string,
): Reply {
	const code = (JSON.parse(request.body) as { code?: unknown }).code;
	const id =
		typeof code === "string" && code.startsWith(CODE_PREFIX)
			? code.slice(CODE_PREFIX.length)
			: undefined;
	const workspace = id === undefined ? undefined : workspaces.get(id);
	if (!workspace) return json(400, { code: "invalid_grant" });
	return json(201, {
		workspace_id: workspace.id,
		ingest_key: keyOf(workspace.id),
		ingest_endpoint: ingestEndpoint,
		access_token: accessTokenOf(workspace.id),
		access_token_expires_at: FAR_FUTURE,
		refresh_token: `hf_rt_${workspace.id}_egress`,
		refresh_token_expires_at: FAR_FUTURE,
		content: contentOf(workspace),
	});
}

const contentOf = (workspace: FakeWorkspace) => ({
	prompts: workspace.content?.prompts ?? false,
	model_and_tools: workspace.content?.modelAndTools ?? false,
	visibility: "all_members",
	retention_days: 30,
});

function readApiReply(
	request: CapturedRequest,
	workspace: FakeWorkspace,
): Reply | undefined {
	const { pathname } = new URL(request.path, "http://egress.invalid");
	if (pathname === "/api/v1/repositories")
		return workspace.isListUnavailable
			? json(503, { code: "unavailable" })
			: json(200, { items: workspace.repositories, next_cursor: null });
	if (pathname === "/api/v1/workspace")
		return json(200, {
			session_import_days: 30,
			content: contentOf(workspace),
		});
	if (pathname === "/api/v1/issues")
		return json(200, { items: [], next_cursor: null });
	const identifier = /^\/api\/v1\/issues\/([^/]+)$/.exec(pathname)?.[1];
	if (identifier === undefined) return undefined;
	const issue = workspace.issues?.find(
		(item) => item.identifier === decodeURIComponent(identifier),
	);
	return issue
		? json(200, {
				identifier: issue.identifier,
				title: "Egress fixture issue",
				project: { key: issue.projectKey, name: issue.projectKey },
			})
		: json(404, { code: "not_found" });
}

export async function startFakeHarnessforce(
	initial: readonly FakeWorkspace[],
	// 有効なkeyの付いたingestへの要求に答える。省けば、既定の応答（200の空のJSON object）で答える。
	options: { ingest?: Responder } = {},
): Promise<FakeHarnessforce> {
	const receiver = await startReceiver();
	const workspaces = new Map(initial.map((item) => [item.id, item]));
	const byToken = (prefix: (id: string) => string, token: string | undefined) =>
		[...workspaces.values()].find((item) => prefix(item.id) === token);

	receiver.respond((request) => {
		if (request.path.startsWith(INGEST_PREFIX)) {
			if (request.path.startsWith("/v1/client-status")) return undefined;
			const workspace = byToken(keyOf, bearerOf(request));
			return !workspace || workspace.isRevoked
				? json(401, { code: "unauthorized" })
				: options.ingest?.(request);
		}
		// `harnessforce login`が最初に読むauthorization server metadata（RFC 8414）。
		if (request.path === "/.well-known/oauth-authorization-server")
			return json(200, {
				issuer: receiver.url,
				authorization_endpoint: `${receiver.url}/oauth/authorize`,
				token_endpoint: `${receiver.url}/oauth/token`,
			});
		// 発行したApiTokenは期限が遠く、refreshされるのは失効した後だけである。失効したtokenは交換できない。
		if (request.path === "/oauth/token")
			return json(400, { error: "invalid_grant" });
		if (request.path === "/api/v1/cli/credentials")
			return credentialsReply(request, workspaces, receiver.url);
		if (request.path === "/api/v1/cli/credentials/revoke") return undefined;
		if (!request.path.startsWith("/api/v1/")) return undefined;
		const workspace = byToken(accessTokenOf, bearerOf(request));
		if (!workspace || workspace.isRevoked)
			return json(401, { code: "unauthorized" });
		return readApiReply(request, workspace);
	});

	const allIngestRequests = () =>
		receiver.requests.filter(
			(request) =>
				request.path.startsWith(INGEST_PREFIX) &&
				!request.path.startsWith("/v1/client-status"),
		);
	return {
		receiver,
		url: receiver.url,
		ingestEndpoint: receiver.url,
		workspace: (id) => {
			const workspace = workspaces.get(id);
			if (!workspace) throw new Error(`unknown fake workspace: ${id}`);
			return workspace;
		},
		loginCode: (workspaceId) => `${CODE_PREFIX}${workspaceId}`,
		ingestKey: keyOf,
		ingestRequests: (workspaceId) =>
			allIngestRequests().filter(
				(request) => bearerOf(request) === keyOf(workspaceId),
			),
		allIngestRequests,
		close: receiver.close,
	};
}
