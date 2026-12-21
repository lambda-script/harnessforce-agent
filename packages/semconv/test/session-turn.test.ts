import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { SessionTurnSchema } from "../src/schemas/session-turn.js";
import { sessionTurn as t } from "./support/fixtures.js";

const check = compileSchema(SessionTurnSchema);
const turn = (overrides: Record<string, unknown>) =>
	JSON.parse(JSON.stringify({ ...t, ...overrides }));
const [compaction] = t.compactions;
const [attachment] = t.attachments;
const [limit] = t.usage_limits;
const times = <T>(count: number, item: T) =>
	Array.from({ length: count }, () => item);

describe("session turn", () => {
	it("accepts the example", () => expect(check(t)).toBe(true));

	it.each([
		["without context", turn({ context: undefined })],
		[
			"with empty arrays",
			turn({ compactions: [], attachments: [], usage_limits: [] }),
		],
		[
			"a codex compaction without trigger",
			turn({
				agent: "codex",
				compactions: [{ ...compaction, trigger: undefined }],
			}),
		],
		[
			"a manual compaction",
			turn({ compactions: [{ ...compaction, trigger: "manual" }] }),
		],
		["20 compactions", turn({ compactions: times(20, compaction) })],
		["100 attachments", turn({ attachments: times(100, attachment) })],
		["4 usage limits", turn({ usage_limits: times(4, limit) })],
		[
			"pasted text and a file",
			turn({
				attachments: [
					{ kind: "pasted_text", size_bytes: 1200 },
					{ kind: "file", size_bytes: 0 },
				],
			}),
		],
		[
			"0 and 100 percent",
			turn({
				usage_limits: [
					{ ...limit, used_percent: 0 },
					{ ...limit, used_percent: 100 },
				],
			}),
		],
	])("accepts a turn %s", (_, value) => expect(check(value)).toBe(true));

	it.each([
		["a missing turn_id", turn({ turn_id: undefined })],
		["a missing ended_at", turn({ ended_at: undefined })],
		["an offset-less ended_at", turn({ ended_at: "2026-09-26T01:30:00" })],
		["missing compactions", turn({ compactions: undefined })],
		["missing attachments", turn({ attachments: undefined })],
		["missing usage_limits", turn({ usage_limits: undefined })],
		["context without window_tokens", turn({ context: { used_tokens: 1 } })],
		[
			"context with an extra field",
			turn({ context: { ...t.context, percent: 42 } }),
		],
		[
			"negative used_tokens",
			turn({ context: { used_tokens: -1, window_tokens: 1 } }),
		],
		["21 compactions", turn({ compactions: times(21, compaction) })],
		[
			"a compaction trigger other than auto and manual",
			turn({ compactions: [{ ...compaction, trigger: "resume" }] }),
		],
		[
			"a compaction without post_tokens",
			turn({ compactions: [{ ...compaction, post_tokens: undefined }] }),
		],
		[
			"a compaction summary",
			turn({ compactions: [{ ...compaction, summary: "…" }] }),
		],
		["101 attachments", turn({ attachments: times(101, attachment) })],
		[
			"an unknown attachment kind",
			turn({ attachments: [{ kind: "video", size_bytes: 1 }] }),
		],
		[
			"an attachment file name",
			turn({ attachments: [{ ...attachment, name: "a.png" }] }),
		],
		[
			"an attachment path",
			turn({ attachments: [{ ...attachment, path: "/tmp/a.png" }] }),
		],
		[
			"attachment content",
			turn({ attachments: [{ ...attachment, content: "aGk=" }] }),
		],
		[
			"a fractional size",
			turn({ attachments: [{ ...attachment, size_bytes: 1.5 }] }),
		],
		["5 usage limits", turn({ usage_limits: times(5, limit) })],
		[
			"a 0-minute window",
			turn({ usage_limits: [{ ...limit, window_minutes: 0 }] }),
		],
		[
			"a percent over 100",
			turn({ usage_limits: [{ ...limit, used_percent: 100.1 }] }),
		],
		[
			"a negative percent",
			turn({ usage_limits: [{ ...limit, used_percent: -1 }] }),
		],
		[
			"a limit without resets_at",
			turn({ usage_limits: [{ ...limit, resets_at: undefined }] }),
		],
		["a prompt", turn({ prompt: "fix the build" })],
		["a response", turn({ response: "done" })],
		["a path", turn({ path: "/home/ada/web" })],
	])("rejects %s", (_, value) => expect(check(value)).toBe(false));
});
