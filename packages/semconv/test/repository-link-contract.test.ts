import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import {
	openResult,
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
