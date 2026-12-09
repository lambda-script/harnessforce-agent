import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { ISSUE_SESSION_REQUESTS, openResult } from "../src/index.js";

const SESSION_ID = "01990000-0000-7000-8000-000000000005";
const ISSUE_ID = "01990000-0000-7000-8000-000000000009";
const ISSUE = {
	identifier: "ENG-42",
	title: "Fix the login",
	project: { key: "ENG", name: "Engineering" },
};

describe("the GET /api/v1/issues/{identifier} response contract", () => {
	const { response } = ISSUE_SESSION_REQUESTS.get_issue;

	it("accepts an Issue with its Project when closed", () =>
		expect(compileSchema(response)(ISSUE)).toBe(true));

	it("refuses a field the CLI does not read when closed, and lets the server add it when opened", () => {
		const body = { ...ISSUE, links: [] };
		expect(compileSchema(response)(body)).toBe(false);
		expect(compileSchema(openResult(response))(body)).toBe(true);
	});

	it("refuses an Issue without its Project even when opened", () =>
		expect(
			compileSchema(openResult(response))({ ...ISSUE, project: null }),
		).toBe(false));
});

describe("the GET /api/v1/issues search contract", () => {
	const { query, response } = ISSUE_SESSION_REQUESTS.search_issues;

	it("requires the Project with q and sort, and nothing the server refuses with them", () => {
		const check = compileSchema(query);
		const search = {
			project: "ENG",
			q: "-status:resolved,not_planned login",
			sort: "updated",
		};
		expect(check(search)).toBe(true);
		expect(check({ ...search, project: undefined })).toBe(false);
		expect(check({ ...search, query: "login" })).toBe(false);
		expect(check({ ...search, sort: "created" })).toBe(false);
	});

	it("accepts the list items the CLI reads", () => {
		const check = compileSchema(response);
		const item = {
			id: ISSUE_ID,
			identifier: "ENG-42",
			title: "Fix the login",
			updated_at: "2026-12-08T01:00:00.000Z",
		};
		expect(check({ items: [item], next_cursor: null })).toBe(true);
		expect(check({ items: [], next_cursor: "c-2" })).toBe(true);
		expect(check({ items: [{ ...item, title: undefined }] })).toBe(false);
	});
});

describe("the session registration and completion requests", () => {
	it("registers with the Issue, the agent and its session ID, and no repository", () => {
		const { body, statuses, errorCodes } = ISSUE_SESSION_REQUESTS.start_session;
		const check = compileSchema(body);
		const request = {
			issue_identifier: "ENG-42",
			agent: "codex",
			agent_session_id: "s-1",
		};
		expect(check(request)).toBe(true);
		expect(check({ ...request, agent: "cursor" })).toBe(false);
		expect(check({ ...request, repository: "github.com/acme/web" })).toBe(
			false,
		);
		expect(check({ ...request, issue_identifier: "ENG 42" })).toBe(false);
		expect(statuses).toEqual([201, 200]);
		expect(errorCodes).toEqual(
			expect.arrayContaining(["forbidden", "not_found", "conflict"]),
		);
	});

	it("returns the session ID when registered and the completion time when completed", () => {
		expect(
			compileSchema(ISSUE_SESSION_REQUESTS.start_session.response)({
				session_id: SESSION_ID,
			}),
		).toBe(true);
		const { body, response } = ISSUE_SESSION_REQUESTS.complete_session;
		expect(compileSchema(body)({})).toBe(true);
		expect(compileSchema(body)({ session_id: SESSION_ID })).toBe(false);
		expect(
			compileSchema(response)({
				session_id: SESSION_ID,
				completed_at: "2026-12-08T02:00:00.000Z",
			}),
		).toBe(true);
	});
});
