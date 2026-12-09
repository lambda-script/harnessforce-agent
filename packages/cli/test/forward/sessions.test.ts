import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { Decision } from "../../src/allow/decide.js";
import { writeSessionDecision } from "../../src/allow/records.js";
import { verdictOf } from "../../src/forward/sessions.js";

// client-collection-control.md「sessionへの振り分け」: subagentを送るのは、親の判定が`send`で、
// 同じWorkspaceとProjectの場合だけ。hook側の同じ判定は`subagent-start.test.ts`が守る。

const send = (workspaceId: string, projectId: string): Decision => ({
	result: "send",
	workspaceId,
	project: { id: projectId },
	repository: "github.com/acme/web",
});

const notSent: Decision = {
	result: "not_assigned",
	workspaceId: "ws1",
	project: undefined,
	repository: undefined,
};

async function verdictOfSubagent(parent: Decision, child: Decision) {
	const home = tempDir("hf-forward-sessions-");
	await writeSessionDecision(home, "codex", "parent", parent, 0);
	await writeSessionDecision(home, "codex", "child", child, 0, {
		parentSessionId: "parent",
	});
	return verdictOf(home, "child");
}

describe("verdictOf: the records of a subagent", () => {
	it("sends them when the parent sends to the same Workspace and Project", async () => {
		expect(
			await verdictOfSubagent(send("ws1", "p1"), send("ws1", "p1")),
		).toEqual({ kind: "send", workspaceId: "ws1" });
	});

	it.each([
		["the parent does not send", notSent, send("ws1", "p1")],
		[
			"the parent sends to another Workspace",
			send("ws2", "p1"),
			send("ws1", "p1"),
		],
		[
			"the parent sends to another Project",
			send("ws1", "p2"),
			send("ws1", "p1"),
		],
	])("drops them when %s", async (_name, parent, child) => {
		expect(await verdictOfSubagent(parent, child)).toEqual({ kind: "drop" });
	});

	it("drops them when the record of the parent is missing", async () => {
		const home = tempDir("hf-forward-sessions-");
		await writeSessionDecision(home, "codex", "child", send("ws1", "p1"), 0, {
			parentSessionId: "parent",
		});
		expect(await verdictOf(home, "child")).toEqual({ kind: "drop" });
	});
});
