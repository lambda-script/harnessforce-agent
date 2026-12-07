import type { Decision } from "../allow/decide.js";
import { readSessionRecord } from "../allow/records.js";

// client-collection-control.md「sessionへの振り分け」: hookが記録したsessionの判定を読み、recordのsessionを送るかを決める。

export type Verdict = { kind: "send"; workspaceId: string } | { kind: "drop" };

const projectOf = (decision: Decision) =>
	decision.project?.id ?? decision.project?.key;

const sendTo = (decision: Decision): string | undefined =>
	decision.result === "send" ? decision.workspaceId : undefined;

/**
 * sessionのrecordを送るか。hookの記録がまだ無ければundefinedで、呼び出し側は決まるまで保持する。
 * subagentを送るのは、親の判定が`send`で、subagentの判定が`send`で親と同じWorkspaceとProjectになる場合だけである。
 */
export async function verdictOf(
	homeDir: string,
	sessionId: string,
): Promise<Verdict | undefined> {
	const record = await readSessionRecord(homeDir, "codex", sessionId);
	if (!record) return undefined;
	const workspaceId = sendTo(record.decision);
	if (workspaceId === undefined) return { kind: "drop" };
	const { parentSessionId } = record.link;
	if (parentSessionId === undefined) return { kind: "send", workspaceId };
	const parent = await readSessionRecord(homeDir, "codex", parentSessionId);
	const isSameScope =
		parent !== undefined &&
		sendTo(parent.decision) === workspaceId &&
		projectOf(parent.decision) === projectOf(record.decision);
	return isSameScope ? { kind: "send", workspaceId } : { kind: "drop" };
}
