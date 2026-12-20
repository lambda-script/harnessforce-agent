import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { openResult, SESSION_RESEND_REQUESTS } from "../src/index.js";

// apps/webの`serializeSession`が返す要素の形。CLIが読むのは`agent`と`agent_session_id`だけ。
const SERVED_SESSION = {
	session_id: "01990000-0000-7000-8000-000000000005",
	agent: "claude_code",
	agent_session_id: "b340cdf9-2d6e-5010-8480-a35a3befab17",
	status: "completed",
	model: "claude-opus-5-5",
	started_at: "2026-12-08T01:00:00.000Z",
	ended_at: "2026-12-08T02:00:00.000Z",
	input_tokens: 10,
	output_tokens: 20,
	cache_read_tokens: null,
	cache_write_tokens: null,
	cost_usd: 0.1,
	cost_estimated: false,
	api_request_count: 3,
	api_error_count: 0,
	tool_call_count: 5,
	tool_failure_count: 1,
	repository: "github.com/acme/web",
	branch: "main",
	issues: [{ identifier: "ENG-42", state: "confirmed", confidence: null }],
};
const READ_SESSION = {
	agent: SERVED_SESSION.agent,
	agent_session_id: SERVED_SESSION.agent_session_id,
};

describe("the GET /api/v1/sessions query contract", () => {
	const check = compileSchema(SESSION_RESEND_REQUESTS.list_sessions.query);
	const query = {
		from: "2026-11-20T00:00:00.000Z",
		to: "2026-12-20T07:50:41.123+09:00",
		limit: "100",
		cursor: "WyIyMDI2LTEyLTA4VDAxOjAwOjAwLjAwMFoiXQ",
	};

	it("accepts the range, the page size and the cursor the server reads, each optional", () => {
		expect(check(query)).toBe(true);
		expect(check({})).toBe(true);
		expect(check({ from: "2026-11-20T00:00Z" })).toBe(true);
	});

	it("refuses what the server refuses: a limit out of 1 to 100, a time without an offset, an unknown name", () => {
		expect(check({ ...query, limit: "101" })).toBe(false);
		expect(check({ ...query, limit: "0" })).toBe(false);
		expect(check({ ...query, limit: "050" })).toBe(false);
		expect(check({ ...query, from: "2026-11-20T00:00:00" })).toBe(false);
		expect(check({ ...query, to: "2026-11-20T00:00:00.0001Z" })).toBe(false);
		expect(check({ ...query, cursor: "" })).toBe(false);
		expect(check({ ...query, agent: "codex" })).toBe(false);
	});
});

describe("the GET /api/v1/sessions response contract", () => {
	const { response, statuses, errorCodes } =
		SESSION_RESEND_REQUESTS.list_sessions;

	it("accepts the page of the agent and its session ID when closed", () => {
		const check = compileSchema(response);
		expect(check({ items: [READ_SESSION], next_cursor: "c-2" })).toBe(true);
		expect(check({ items: [], next_cursor: null })).toBe(true);
		expect(
			check({
				items: [{ ...READ_SESSION, agent: "gemini_cli" }],
				next_cursor: null,
			}),
		).toBe(true);
		expect(statuses).toEqual([200]);
		expect(errorCodes).toEqual(["invalid_request", "not_found"]);
	});

	it("refuses the fields the CLI does not read when closed, and lets the server return them when opened", () => {
		const page = { items: [SERVED_SESSION], next_cursor: null };
		expect(compileSchema(response)(page)).toBe(false);
		expect(compileSchema(openResult(response))(page)).toBe(true);
	});

	it("refuses a session without the agent or its session ID, and a page without the cursor, even when opened", () => {
		const check = compileSchema(openResult(response));
		const { agent: _agent, ...withoutAgent } = SERVED_SESSION;
		const { agent_session_id: _id, ...withoutId } = SERVED_SESSION;
		expect(check({ items: [withoutAgent], next_cursor: null })).toBe(false);
		expect(check({ items: [withoutId], next_cursor: null })).toBe(false);
		expect(
			check({
				items: [{ ...SERVED_SESSION, agent_session_id: null }],
				next_cursor: null,
			}),
		).toBe(false);
		expect(check({ items: [SERVED_SESSION] })).toBe(false);
		expect(check({ next_cursor: null })).toBe(false);
	});
});
