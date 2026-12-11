import { describe, expect, it } from "vitest";
import {
	sessionContext,
	sessionContextLevelOf,
	sessionContextLine,
} from "../src/session-context.js";
import {
	linkingGuide,
	usingHarnessforceBody,
} from "../src/using-harnessforce.js";

const ID = "3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d";
const STATUS =
	"harnessforce: sending this session to Project WEB without content.";

// correlation.md「session context」: pluginのhookとCodexのhookが、同じ行と同じ形のJSONで session IDをagentのcontextへ渡す。
describe("session context", () => {
	it("is the line the record-session skill reads", () =>
		expect(sessionContextLine("sess-1")).toBe(
			"harnessforce agent_session_id: sess-1",
		));

	it("is the SessionStart additionalContext object", () =>
		expect(sessionContext("sess-1", "full")).toEqual({
			hookSpecificOutput: {
				hookEventName: "SessionStart",
				additionalContext: `harnessforce agent_session_id: sess-1\n\n${usingHarnessforceBody}`,
			},
		}));
});

// client-collection-control.md「session contextの量」。
describe("session context levels", () => {
	const contextOf = (...args: Parameters<typeof sessionContext>) =>
		sessionContext(...args).hookSpecificOutput?.additionalContext;

	it("injects nothing for none", () =>
		expect(sessionContext(ID, "none", STATUS)).toEqual({}));

	it("injects the session ID line, the status line and the linking guide for minimal", () =>
		expect(contextOf(ID, "minimal", STATUS)).toBe(
			`harnessforce agent_session_id: ${ID}\n${STATUS}\n\n${linkingGuide}`,
		));

	it("leaves out a status line it does not have", () =>
		expect(contextOf(ID, "minimal")).toBe(
			`harnessforce agent_session_id: ${ID}\n\n${linkingGuide}`,
		));

	it("injects the session ID line and the full text for full, without a status line", () =>
		expect(contextOf(ID, "full", STATUS)).toBe(
			`harnessforce agent_session_id: ${ID}\n\n${usingHarnessforceBody}`,
		));

	// specの例と同じ形で、道案内を1 KiB以下に保つ（大きさは送信の状態の行の長さで変わる）。
	it("keeps minimal far smaller than full", () => {
		const minimal = Buffer.byteLength(contextOf(ID, "minimal", STATUS) ?? "");
		const full = Buffer.byteLength(contextOf(ID, "full") ?? "");
		expect(minimal).toBeLessThanOrEqual(
			67 + 1 + Buffer.byteLength(STATUS) + 2 + 1024,
		);
		expect(full).toBe(67 + 2 + Buffer.byteLength(usingHarnessforceBody));
	});

	it.each([
		["none", "none"],
		["minimal", "minimal"],
		["full", "full"],
		// issue #241: 選んでいない、知らない値はcontextを注入しない。送るかの判定が送らない側へ倒すのと揃える。
		[undefined, "none"],
		["off", "none"],
		[true, "none"],
	])("reads %j as %s", (value, level) =>
		expect(sessionContextLevelOf(value)).toBe(level),
	);
});
