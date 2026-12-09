import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
	REPOSITORY_LINK_REQUESTS,
	type RepositoryLinkRequestName,
} from "@harnessforce/semconv";
import { storedToken } from "@harnessforce/test-support/api-token";
import { compileSchema } from "@harnessforce/test-support/validator";
import { onTestFinished } from "vitest";
import { TOKEN_EXPIRY } from "../run/read-api.js";

// client-collection-control.md「serverのAPI」: S5の応答を模したHarnessforce。1つのWorkspaceとApiTokenの持ち主1人を持つ。
// CLIの要求（queryとbody）と、返す応答を`REPOSITORY_LINK_REQUESTS`の契約で検査し、外れたら500で答えて記録する。

export type Role = "owner" | "admin" | "member" | "viewer";

export type FakeRepository = {
	id: string;
	// 正規化した現在の名前（`github.com/<owner>/<name>`）。
	name: string;
	aliases?: string[];
	imported: boolean;
	projectId?: string;
};

export type FakeProject = { id: string; key: string; name: string };

type AssignmentRequest = {
	id: string;
	repositoryId: string;
	projectId: string;
	status: "pending" | "assigned" | "declined";
	requestedAt: string;
	declinedAt?: string;
	isMine: boolean;
};

const ADMINS: readonly Role[] = ["owner", "admin"];

const validators = Object.fromEntries(
	Object.entries(REPOSITORY_LINK_REQUESTS).map(([name, contract]) => [
		name,
		{
			query: contract.query ? compileSchema(contract.query) : undefined,
			body: contract.body ? compileSchema(contract.body) : undefined,
			response: compileSchema(contract.response),
		},
	]),
) as Record<
	RepositoryLinkRequestName,
	{
		query: ((value: unknown) => boolean) | undefined;
		body: ((value: unknown) => boolean) | undefined;
		response: (value: unknown) => boolean;
	}
>;

export async function startLinkServer(
	options: {
		role?: Role;
		workspaceName?: string;
		repositories?: FakeRepository[];
		projects?: FakeProject[];
		requests?: Omit<AssignmentRequest, "id">[];
	} = {},
) {
	const state = {
		role: options.role ?? "owner",
		repositories: options.repositories ?? [],
		projects: options.projects ?? [],
		requests: (options.requests ?? []).map((request) => ({
			id: randomUUID(),
			...request,
		})),
		// 契約から外れた要求と応答。testの終わりに空であることを確かめる。
		violations: [] as string[],
		calls: [] as { method: string; path: string; body?: unknown }[],
		// 503で答える要求。`/api/v1/onboarding`のようなpathか、`repository-status:<owner>/<name>`。
		unavailable: [] as string[],
	};
	const findRepository = (name: string) => {
		const wanted =
			`github.com/${name.replace(/^github\.com\//i, "")}`.toLowerCase();
		return state.repositories.find(
			(r) => r.name === wanted || (r.aliases ?? []).includes(wanted),
		);
	};
	const project = (id: string | undefined) =>
		state.projects.find((p) => p.id === id);
	const pendingOf = (repositoryId: string) =>
		state.requests.find(
			(r) => r.repositoryId === repositoryId && r.status === "pending",
		);
	const now = () => new Date().toISOString();

	const statusBody = (repository: FakeRepository | undefined, name: string) => {
		if (!repository?.imported)
			return {
				repository: repository?.name ?? `github.com/${name.toLowerCase()}`,
				imported: false,
				repository_id: null,
				project: null,
				pending_request: null,
				declined_request: null,
				install_url: `https://github.com/apps/harnessforce/installations/new`,
			};
		const assigned = project(repository.projectId);
		const pending = pendingOf(repository.id);
		const mine = state.requests
			.filter((r) => r.repositoryId === repository.id && r.isMine)
			.at(-1);
		const declined =
			!assigned && !pending && mine?.status === "declined" && mine.declinedAt
				? mine
				: undefined;
		const declinedProject = declined && project(declined.projectId);
		return {
			repository: repository.name,
			imported: true,
			repository_id: repository.id,
			project: assigned ?? null,
			pending_request:
				pending && project(pending.projectId)
					? {
							id: pending.id,
							project: project(pending.projectId),
							requested_at: pending.requestedAt,
							requested_by_me: pending.isMine,
						}
					: null,
			declined_request:
				declined && declinedProject
					? {
							project: { key: declinedProject.key, name: declinedProject.name },
							requested_at: declined.requestedAt,
							declined_at: declined.declinedAt,
						}
					: null,
			install_url: null,
		};
	};
	const assign = (repository: FakeRepository, projectId: string) => {
		repository.projectId = projectId;
		for (const request of state.requests)
			if (
				request.repositoryId === repository.id &&
				request.status === "pending"
			)
				request.status = "assigned";
	};

	type Reply = { status: number; body?: unknown };
	const error = (status: number, code: string): Reply => ({
		status,
		body: { code, message: code },
	});
	const isAdmin = () => ADMINS.includes(state.role);

	function handle(
		method: string,
		url: URL,
		body: unknown,
	): { name?: RepositoryLinkRequestName; reply: Reply } {
		const path = url.pathname;
		if (path === "/.well-known/oauth-authorization-server")
			return {
				reply: {
					status: 200,
					body: {
						issuer: base,
						authorization_endpoint: `${base}/oauth/authorize`,
						token_endpoint: `${base}/oauth/token`,
					},
				},
			};
		if (method === "POST" && path === "/oauth/token")
			return {
				reply: {
					status: 200,
					body: JSON.parse(storedToken("ws1", "refreshed", TOKEN_EXPIRY)),
				},
			};
		if (method === "GET" && path === "/api/v1/onboarding") {
			if (state.unavailable.includes(path))
				return { reply: error(503, "unavailable") };
			return {
				reply: {
					status: 200,
					body: {
						workspace_name: options.workspaceName ?? "Acme",
						role: state.role,
						has_seat: true,
						steps: [],
					},
				},
			};
		}
		if (method === "GET" && path === "/api/v1/repositories")
			return {
				reply: {
					status: 200,
					body: {
						items: state.repositories.flatMap((r) => {
							const p = project(r.projectId);
							if (!r.imported || !p) return [];
							return [r.name, ...(r.aliases ?? [])].map((name) => ({
								repository: name,
								project_id: p.id,
								project_key: p.key,
							}));
						}),
						next_cursor: null,
					},
				},
			};
		if (method === "GET" && path === "/api/v1/projects")
			return {
				reply: {
					status: 200,
					body: {
						items: state.projects.map((p) => ({
							...p,
							progress: null,
							created_at: now(),
						})),
						next_cursor: null,
					},
				},
			};
		if (method === "GET" && path === "/api/v1/cli/repository-status") {
			const name = url.searchParams.get("repository") ?? "";
			if (state.unavailable.includes(`repository-status:${name}`))
				return { reply: error(503, "unavailable") };
			if (state.role === "viewer")
				return { name: "repository_status", reply: error(403, "forbidden") };
			return {
				name: "repository_status",
				reply: { status: 200, body: statusBody(findRepository(name), name) },
			};
		}
		if (method === "POST" && path === "/api/v1/projects") {
			if (!isAdmin())
				return { name: "create_project", reply: error(403, "forbidden") };
			const { key, name } = body as { key: string; name: string };
			if (state.projects.some((p) => p.key === key))
				return { name: "create_project", reply: error(409, "conflict") };
			const created = { id: randomUUID(), key, name };
			state.projects.push(created);
			return { name: "create_project", reply: { status: 201, body: created } };
		}
		const match =
			/^\/api\/v1\/repositories\/([^/]+)\/(project|assignment-requests)$/.exec(
				path,
			);
		if (match) {
			const [, id, kind] = match;
			const repository = state.repositories.find((r) => r.id === id);
			const { project_id: projectId } = body as { project_id: string };
			if (kind === "project" && method === "PUT") {
				if (!isAdmin())
					return {
						name: "set_repository_project",
						reply: error(403, "forbidden"),
					};
				if (!repository || !project(projectId))
					return {
						name: "set_repository_project",
						reply: error(404, "not_found"),
					};
				assign(repository, projectId);
				return {
					name: "set_repository_project",
					reply: {
						status: 200,
						body: { repository_id: repository.id, project_id: projectId },
					},
				};
			}
			if (kind === "assignment-requests" && method === "POST") {
				if (state.role === "viewer")
					return { name: "request_assignment", reply: error(403, "forbidden") };
				if (!repository || !project(projectId))
					return { name: "request_assignment", reply: error(404, "not_found") };
				if (repository.projectId)
					return { name: "request_assignment", reply: error(409, "conflict") };
				const waiting = pendingOf(repository.id);
				const request = waiting ?? {
					id: randomUUID(),
					repositoryId: repository.id,
					projectId,
					status: "pending" as const,
					requestedAt: now(),
					isMine: true,
				};
				if (!waiting) state.requests.push(request);
				return {
					name: "request_assignment",
					reply: {
						status: waiting ? 200 : 201,
						body: {
							id: request.id,
							repository_id: repository.id,
							project_id: request.projectId,
							status: "pending",
							requested_at: request.requestedAt,
						},
					},
				};
			}
		}
		return { reply: error(404, "not_found") };
	}

	const server = createServer(async (req, res) => {
		let text = "";
		for await (const chunk of req) text += chunk;
		const body = text === "" ? undefined : (JSON.parse(text) as unknown);
		const url = new URL(req.url ?? "/", "http://link.test");
		const method = req.method ?? "GET";
		state.calls.push({
			method,
			path: url.pathname,
			...(body === undefined ? {} : { body }),
		});
		const { name, reply } = handle(method, url, body);
		if (name) {
			const check = validators[name];
			const query = Object.fromEntries(url.searchParams);
			if (check.query && !check.query(query))
				state.violations.push(`${name} query ${JSON.stringify(query)}`);
			if (check.body && !check.body(body))
				state.violations.push(`${name} body ${JSON.stringify(body)}`);
			if (reply.status < 300 && !check.response(reply.body))
				state.violations.push(`${name} response ${JSON.stringify(reply.body)}`);
		}
		res
			.writeHead(reply.status, { "content-type": "application/json" })
			.end(reply.body === undefined ? undefined : JSON.stringify(reply.body));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return { base, state };
}
