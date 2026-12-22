import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isToken, type SessionWait } from "@harnessforce/semconv";

type WaitKind = SessionWait["kind"];

// correlation.md「agentの待ち」の表: hookのeventごとの、終える待ちと始める待ち。Claude CodeとCodexのeventの名前は同じである。
const WAIT_CHANGES = new Map<
	unknown,
	{ ends: readonly WaitKind[]; starts?: WaitKind }
>([
	["PermissionRequest", { ends: [], starts: "permission" }],
	["PostToolUse", { ends: ["permission"] }],
	["PostToolUseFailure", { ends: ["permission"] }],
	["UserPromptSubmit", { ends: ["permission", "turn"] }],
	["Stop", { ends: ["permission"], starts: "turn" }],
	["SessionEnd", { ends: ["permission", "turn"] }],
]);

export type WaitSource = {
	agent: SessionWait["agent"];
	sessionId: string;
	// hookの入力の`tool_name`。`permission`の始まりだけが持つ。
	toolName: unknown;
	// 開いている待ちの印のfile。
	markOf: (kind: WaitKind) => string;
	// hookが発火した瞬間。
	now: Date;
};

// 消せた呼び出しだけがtrueになるため、並行して動くhookが同じ待ちの終わりを2回送らない。
const take = (mark: string) =>
	unlink(mark).then(
		() => true,
		() => false,
	);

const put = (mark: string) =>
	mkdir(dirname(mark), { recursive: true })
		.then(() => writeFile(mark, "", { mode: 0o600 }))
		.then(
			() => true,
			() => false,
		);

/**
 * eventで終わる待ちと始まる待ちを、送る要素にする。開いている待ちは端末の印で覚え、終わりは開いている待ちにだけ返す。
 * 印は送る前に作る。送れなくても再送せず、後のhookが終わりを送る。
 */
export async function recordWaits(
	event: unknown,
	{ agent, sessionId, toolName, markOf, now }: WaitSource,
): Promise<SessionWait[]> {
	const change = WAIT_CHANGES.get(event);
	if (!change) return [];
	const common = {
		agent,
		agent_session_id: sessionId,
		occurred_at: now.toISOString(),
	};
	const waits: SessionWait[] = [];
	for (const kind of change.ends)
		if (await take(markOf(kind))) waits.push({ ...common, kind, edge: "end" });
	const { starts } = change;
	if (starts && (await put(markOf(starts))))
		waits.push(
			starts === "permission" &&
				typeof toolName === "string" &&
				isToken(toolName)
				? { ...common, kind: starts, edge: "start", tool_name: toolName }
				: { ...common, kind: starts, edge: "start" },
		);
	return waits;
}
