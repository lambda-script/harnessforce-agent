import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import {
	openResult,
	REPOSITORY_LINK_COMMON_ERROR_CODES,
	REPOSITORY_LINK_REQUESTS,
	RepositoryStatusResponseSchema,
} from "../src/index.js";

const PROJECT = {
	id: "01990000-0000-7000-8000-000000000002",
	key: "API",
	name: "API",
};
const REPOSITORY_ID = "01990000-0000-7000-8000-000000000003";

const notImported = {
	repository: "github.com/acme/web",
	imported: false,
	repository_id: null,
	project: null,
	pending_request: null,
	declined_request: null,
	install_url: "https://github.com/organizations/Acme/settings/installations",
};
const pending = {
	repository: "github.com/acme/api",
	imported: true,
	repository_id: REPOSITORY_ID,
	project: null,
	pending_request: {
		id: "01990000-0000-7000-8000-000000000004",
		project: PROJECT,
		requested_at: "2026-12-08T01:00:00.000Z",
		requested_by_me: true,
	},
	declined_request: null,
	install_url: null,
};
const declined = {
	...pending,
	pending_request: null,
	declined_request: {
		project: { key: "API", name: "API" },
		requested_at: "2026-12-08T01:00:00.000Z",
		declined_at: "2026-12-08T02:00:00.000Z",
	},
};

describe("the GET /api/v1/cli/repository-status response contract", () => {
	it.each([
		["a repository that is not imported", notImported],
		["a pending request", pending],
		["a declined request", declined],
		[
			"an assigned repository",
			{ ...pending, pending_request: null, project: PROJECT },
		],
	])("accepts %s when closed", (_, body) =>
		expect(compileSchema(RepositoryStatusResponseSchema)(body)).toBe(true),
	);

	it("refuses a field the CLI does not read when closed, and lets the server add it when opened", () => {
		const body = { ...pending, workspace: "acme" };
		expect(compileSchema(RepositoryStatusResponseSchema)(body)).toBe(false);
		expect(
			compileSchema(openResult(RepositoryStatusResponseSchema))(body),
		).toBe(true);
	});

	it.each([
		["a missing install_url", { ...pending, install_url: undefined }],
		["a non-boolean imported", { ...pending, imported: "yes" }],
		[
			"a pending request without requested_by_me",
			{
				...pending,
				pending_request: {
					...pending.pending_request,
					requested_by_me: undefined,
				},
			},
		],
	])("refuses %s even when opened", (_, body) =>
		expect(
			compileSchema(openResult(RepositoryStatusResponseSchema))(
				JSON.parse(JSON.stringify(body)),
			),
		).toBe(false),
	);
});

describe("the repository link requests", () => {
	it("accepts the repository as owner/name or with the GitHub host and nothing else", () => {
		const check = compileSchema(
			REPOSITORY_LINK_REQUESTS.repository_status.query,
		);
		expect(check({ repository: "Acme/api" })).toBe(true);
		expect(check({ repository: "github.com/acme/api" })).toBe(true);
		expect(check({ repository: "gitlab.com/acme/api" })).toBe(false);
		expect(check({ repository: "acme" })).toBe(false);
		expect(check({ repository: "acme/api", workspace: "x" })).toBe(false);
	});

	it("requires the project of an assignment request and of an assignment", () => {
		for (const name of [
			"request_assignment",
			"set_repository_project",
		] as const) {
			const check = compileSchema(REPOSITORY_LINK_REQUESTS[name].body);
			expect(check({ project_id: PROJECT.id })).toBe(true);
			expect(check({})).toBe(false);
			expect(check({ project_id: "API" })).toBe(false);
		}
	});

	it("takes a project key and name, and returns the project", () => {
		const { body, response } = REPOSITORY_LINK_REQUESTS.create_project;
		expect(compileSchema(body)({ key: "API", name: "API" })).toBe(true);
		expect(compileSchema(body)({ key: "api", name: "API" })).toBe(false);
		expect(compileSchema(body)({ key: "API", name: "" })).toBe(false);
		expect(compileSchema(response)(PROJECT)).toBe(true);
	});

	it("returns a pending request with 201 when created and 200 when it was already waiting", () => {
		const { statuses, response, errorCodes } =
			REPOSITORY_LINK_REQUESTS.request_assignment;
		expect(statuses).toEqual([201, 200]);
		expect(
			compileSchema(response)({
				id: pending.pending_request.id,
				repository_id: REPOSITORY_ID,
				project_id: PROJECT.id,
				status: "pending",
				requested_at: "2026-12-08T01:00:00.000Z",
			}),
		).toBe(true);
		expect(errorCodes).toContain("conflict");
	});
});

// 本体（lambda-script/harnessforce）の受け入れの判定を写したもの。契約の判定がこれと同じ受け入れと拒否になることを固定する。
// 写し元: parseCliRepositoryName（entities/repository-assignment-request.ts）、normalizeProjectText（entities/project-values.ts）、
// z.uuid()（zod 4）。
const serverAcceptsRepository = (raw: string): boolean => {
	const segments = raw.trim().split("/");
	const ownerAndName =
		segments.length === 3 && segments[0]?.toLowerCase() === "github.com"
			? segments.slice(1)
			: segments;
	return (
		ownerAndName.length === 2 &&
		!ownerAndName.some(
			(segment) => !/^[A-Za-z0-9._-]+$/.test(segment) || /^\.+$/.test(segment),
		)
	);
};
const serverAcceptsProjectName = (name: string): boolean => {
	const normalized = name.trim();
	return normalized.length > 0 && [...normalized].length <= 100;
};
const serverAcceptsUuid = (id: string): boolean =>
	/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/.test(
		id,
	);

describe("the repository link requests accept what the server accepts", () => {
	it.each([
		"acme/api",
		"Acme/Api",
		"github.com/acme/api",
		"GitHub.com/acme/api",
		" acme/api",
		"acme/api\n",
		"\u00a0acme/api\u3000",
		"\ufeffacme/api",
		"github.com/github.com/api",
		"github.com/api",
		"./api",
		"acme/.",
		"acme/..",
		"../api",
		"acme/.. ",
		"acme/.api",
		"acme/api.",
		"acme/a b",
		"acme /api",
		"acme/ api",
		"\u0085acme/api",
		"acme/api/extra",
		"gitlab.com/acme/api",
		"github.com/acme/api/extra",
		"acme",
		"",
		" ",
		"/api",
		"acme/",
	])("takes repository %j as the server does", (repository) => {
		const check = compileSchema(
			REPOSITORY_LINK_REQUESTS.repository_status.query,
		);
		expect(check({ repository })).toBe(serverAcceptsRepository(repository));
	});

	it.each([
		"API",
		" API ",
		"\n\tAPI\n",
		"\ufeffAPI\ufeff",
		"\u0085API",
		"a b",
		"a\u3000b",
		"",
		" ",
		"\u3000\u00a0",
		"x".repeat(100),
		`  ${"x".repeat(100)}  `,
		"x".repeat(101),
		`${"x".repeat(98)}  x`,
		`${"x".repeat(99)}  x`,
		"\u{1F600}".repeat(100),
		`  ${"\u{1F600}".repeat(100)}  `,
		"\u{1F600}".repeat(101),
		`x${" ".repeat(98)}x`,
		`x${" ".repeat(99)}x`,
	])("takes the Project name %j as the server does", (name) => {
		const check = compileSchema(REPOSITORY_LINK_REQUESTS.create_project.body);
		expect(check({ key: "API", name })).toBe(serverAcceptsProjectName(name));
	});

	it.each([
		"01990000-0000-7000-8000-000000000003",
		"01990000-0000-7000-8000-00000000000A",
		"01990000-0000-7000-B000-00000000000a",
		"019900AB-0000-7000-8000-000000000003",
		"00000000-0000-0000-0000-000000000000",
		"ffffffff-ffff-ffff-ffff-ffffffffffff",
		"FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
		"01990000-0000-0000-8000-000000000003",
		"01990000-0000-9000-8000-000000000003",
		"01990000-0000-7000-7000-000000000003",
		"01990000-0000-7000-8000-00000000000",
		"01990000-0000-7000-8000-00000000000g",
		" 01990000-0000-7000-8000-000000000003",
		"01990000-0000-7000-8000-000000000003\n",
		"API",
	])("takes the project_id %j as the server does", (project_id) => {
		for (const name of [
			"request_assignment",
			"set_repository_project",
		] as const) {
			const check = compileSchema(REPOSITORY_LINK_REQUESTS[name].body);
			expect(check({ project_id })).toBe(serverAcceptsUuid(project_id));
		}
	});

	it("keeps the ids the server returns in lower case", () => {
		const check = compileSchema(
			REPOSITORY_LINK_REQUESTS.create_project.response,
		);
		expect(
			check({ ...PROJECT, id: "01990000-0000-7000-8000-00000000000A" }),
		).toBe(false);
	});
});

describe("the error codes of the repository link requests", () => {
	it("lets every request return the codes the server returns on any path", () => {
		// `internal`は想定しない失敗、`not_found`はWorkspaceが無い場合（tenancy.workspaceNotFound、404）。
		expect(REPOSITORY_LINK_COMMON_ERROR_CODES).toContain("internal");
		for (const request of Object.values(REPOSITORY_LINK_REQUESTS))
			expect(request.errorCodes).toContain("not_found");
	});
});
