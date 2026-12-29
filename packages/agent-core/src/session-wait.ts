import { mkdir, open, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isToken, type SessionWait } from "@harnessforce/semconv";
import { isObject } from "./object.js";

type WaitKind = SessionWait["kind"];

// correlation.md「agentの待ち」の表: hookのeventごとの、終える待ちと始める待ち。Claude CodeとCodexのeventの名前は同じである。
const WAIT_CHANGES = new Map<
	unknown,
	{ ends: readonly WaitKind[]; starts?: WaitKind }
>([
	["PermissionRequest", { ends: [], starts: "permission" }],
	// Claude Codeのplugin。matcherで`permission_prompt`の通知だけを受ける。
	["Notification", { ends: [], starts: "permission" }],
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

// 末尾だけを読む量。これより前に始まった呼び出しは、見つからないものとして扱う。
const TAIL_BYTES = 1024 * 1024;
// subagentの呼び出しは別のfileに書かれるため、確認を出した呼び出しがどれかを親のtranscriptからは決められない。
// Skillはforkするとsubagentで動き、行からは区別できない。
const SUBAGENT_TOOLS = new Set(["Agent", "Task", "Skill"]);

export type PendingToolCall = { toolName: string; askedAt: Date };

async function readTail(path: string): Promise<string> {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const length = Math.min(size, TAIL_BYTES);
		const { buffer, bytesRead } = await file.read(
			Buffer.alloc(length),
			0,
			length,
			size - length,
		);
		return buffer.toString("utf8", 0, bytesRead);
	} finally {
		await file.close();
	}
}

/**
 * correlation.md「agentの待ち」: Claude Codeの`Notification`は、tool名を持たず、許可の確認を出してから数秒後に発火する。
 * transcriptの結果の無い最初の呼び出しを、確認を出した呼び出しとする。確認を出した時刻は、その呼び出しと、直前に
 * 終わった呼び出しの結果の遅い方である。tool名と時刻の他は読まない。決められなければundefined。
 */
export async function pendingToolCall(
	transcriptPath: string,
): Promise<PendingToolCall | undefined> {
	const text = await readTail(transcriptPath).catch(() => "");
	const pending = new Map<unknown, { name: string; at: number }>();
	let lastResultAt = 0;
	for (const line of text.split("\n")) {
		let row: unknown;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isObject(row) || row.isSidechain === true) continue;
		const at = Date.parse(String(row.timestamp));
		const content = isObject(row.message) ? row.message.content : undefined;
		if (Number.isNaN(at)) continue;
		// 利用者の次の入力より前に残った呼び出しは、終わっている。
		if (row.type === "user" && typeof content === "string" && !row.isMeta)
			pending.clear();
		if (!Array.isArray(content)) continue;
		for (const block of content) {
			if (!isObject(block)) continue;
			if (block.type === "tool_use" && typeof block.name === "string")
				pending.set(block.id, { name: block.name, at });
			if (block.type === "tool_result") {
				pending.delete(block.tool_use_id);
				lastResultAt = at;
			}
		}
	}
	const [first] = pending.values();
	if (!first || [...pending.values()].some((c) => SUBAGENT_TOOLS.has(c.name)))
		return undefined;
	return {
		toolName: first.name,
		askedAt: new Date(Math.max(first.at, lastResultAt)),
	};
}
