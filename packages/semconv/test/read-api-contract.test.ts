import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { openResult, WorkspaceResponseSchema } from "../src/index.js";

const response = {
	session_import_days: 14,
	content: {
		prompts: true,
		model_and_tools: false,
		visibility: "all_members",
		retention_days: 14,
	},
};

describe("the GET /api/v1/workspace response contract", () => {
	it("accepts the response when closed", () =>
		expect(compileSchema(WorkspaceResponseSchema)(response)).toBe(true));

	it("refuses a field the agent does not read when closed", () =>
		expect(
			compileSchema(WorkspaceResponseSchema)({ ...response, plan: "free" }),
		).toBe(false));

	it("lets the server add fields when opened", () => {
		const check = compileSchema(openResult(WorkspaceResponseSchema));
		expect(
			check({
				...response,
				plan: "free",
				content: { ...response.content, extra: 1 },
			}),
		).toBe(true);
	});

	it.each([
		["a missing session_import_days", { content: response.content }],
		["a zero session_import_days", { ...response, session_import_days: 0 }],
		["a missing content", { session_import_days: 14 }],
		[
			"an unknown retention_days",
			{ ...response, content: { ...response.content, retention_days: 10 } },
		],
		[
			"an unknown visibility",
			{ ...response, content: { ...response.content, visibility: "all" } },
		],
	])("refuses %s even when opened", (_, body) =>
		expect(compileSchema(openResult(WorkspaceResponseSchema))(body)).toBe(
			false,
		),
	);
});
