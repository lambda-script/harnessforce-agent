import { describe, expect, it } from "vitest";
import { collectionLimits } from "../../src/shared/collection-limits.js";

// client-collection-control.md「止められないもの」「欠けるもの」: 端末で見つかったagentとOSに当てはまる行だけを示す。

const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

describe("collectionLimits", () => {
	it("shows only the Claude Code rows on a machine with Claude Code alone", () => {
		const limits = collectionLimits(["claude_code"], "linux");
		expect(ids(limits.not_stoppable)).toEqual([
			"agent_process_moved",
			"claude_code_resumed_elsewhere",
			"claude_code_identity",
		]);
		expect(limits.missing).toEqual([]);
	});

	it("shows the Codex rows, and the Windows row only on Windows", () => {
		const linux = collectionLimits(["codex"], "linux");
		expect(ids(linux.not_stoppable)).toEqual(["agent_process_moved"]);
		expect(ids(linux.missing)).not.toContain("codex_windows_before_first_hook");
		expect(ids(linux.missing)).toContain("codex_forwarder_down");
		expect(ids(collectionLimits(["codex"], "win32").missing)).toContain(
			"codex_windows_before_first_hook",
		);
	});

	it("shows nothing when no agent is found", () => {
		expect(collectionLimits([], "darwin")).toEqual({
			not_stoppable: [],
			missing: [],
		});
	});
});
