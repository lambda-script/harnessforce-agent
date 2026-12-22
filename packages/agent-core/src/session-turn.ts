import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
	isInstant,
	isToken,
	MAX_TURN_ATTACHMENTS,
	MAX_TURN_COMPACTIONS,
	MAX_TURN_USAGE_LIMITS,
	type SessionTurn,
	type TurnAttachment,
	type TurnCompaction,
	type TurnUsageLimit,
} from "@harnessforce/semconv";
import { type Destination, postItems, type SendOutcome } from "./ingest.js";
import { isObject } from "./object.js";
import type { Fetch } from "./types.js";

// catch-layers.md「Context、圧縮、添付」: turnの数と大きさだけを作る。会話の記録の本文、添付のfile名とpathは読んでも持たない。

export type TurnSource = {
	sessionId: string;
	turnId: string;
	endedAt: string;
	// このsessionで前のturnを記録した時刻。これより後の圧縮を、このturnに数える。
	since?: string | undefined;
};

type Row = Record<string, unknown>;
type Agent = SessionTurn["agent"];

const objectOf = (value: unknown): Row => (isObject(value) ? value : {});
const count = (value: unknown) =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: undefined;
const instantOf = (value: unknown) =>
	typeof value === "string" && isInstant(value) ? value : undefined;
const isAfter = (instant: string, since: string) =>
	Date.parse(instant) > Date.parse(since);
const blocksOf = (content: unknown): Row[] =>
	Array.isArray(content) ? content.filter(isObject) : [];
const base64Bytes = (data: string) => Buffer.byteLength(data, "base64");

// 読めない行は読み飛ばす。fileを開けない、または途中で読めなくなった場合はfalseを返す。
async function eachRow(
	path: string,
	visit: (row: Row) => void,
): Promise<boolean> {
	try {
		const lines = createInterface({
			input: createReadStream(path, { encoding: "utf8" }),
			crlfDelay: Number.POSITIVE_INFINITY,
		});
		for await (const line of lines) {
			let row: unknown;
			try {
				row = JSON.parse(line);
			} catch {
				continue;
			}
			if (isObject(row)) visit(row);
		}
		return true;
	} catch {
		return false;
	}
}

type Turn = {
	context: SessionTurn["context"];
	compactions: TurnCompaction[];
	attachments: TurnAttachment[];
	usageLimits?: TurnUsageLimit[];
};

const turnOf = (
	agent: Agent,
	source: TurnSource,
	{ context, compactions, attachments, usageLimits = [] }: Turn,
): SessionTurn => ({
	agent,
	agent_session_id: source.sessionId,
	turn_id: source.turnId,
	ended_at: source.endedAt,
	...(context ? { context } : {}),
	// 上限を超える分は、圧縮は古いものから、添付は後のものから落とす。
	compactions: compactions.slice(-MAX_TURN_COMPACTIONS),
	attachments: attachments.slice(0, MAX_TURN_ATTACHMENTS),
	usage_limits: usageLimits.slice(0, MAX_TURN_USAGE_LIMITS),
});

// Claude Code 2.1.354の実物の記録で観測した、貼った長い文の形。開始と終了のtagは同じidを持つ。
const PASTED =
	/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g;

function promptAttachments(content: unknown): TurnAttachment[] {
	const texts = typeof content === "string" ? [content] : [];
	const attachments: TurnAttachment[] = [];
	for (const block of blocksOf(content)) {
		if (block.type === "text" && typeof block.text === "string") {
			texts.push(block.text);
			continue;
		}
		const source = objectOf(block.source);
		if (typeof source.data !== "string") continue;
		if (block.type !== "image" && block.type !== "document") continue;
		attachments.push({
			kind: block.type === "image" ? "image" : "file",
			size_bytes:
				source.type === "base64"
					? base64Bytes(source.data)
					: Buffer.byteLength(source.data),
		});
	}
	const pasted = texts.flatMap((text) =>
		[...text.matchAll(PASTED)].map(
			(match): TurnAttachment => ({
				kind: "pasted_text",
				size_bytes: Buffer.byteLength(match[2] ?? ""),
			}),
		),
	);
	return [...pasted, ...attachments];
}

// `@`で指したfile。画像は元の大きさを持つ。大きさの分からない形（directoryの一覧など）は数えない。
function fileAttachment(attachment: Row): TurnAttachment | undefined {
	if (attachment.type !== "file") return undefined;
	const content = objectOf(attachment.content);
	const file = objectOf(content.file);
	const size =
		count(file.originalSize) ??
		(typeof file.content === "string"
			? Buffer.byteLength(file.content)
			: undefined);
	return size === undefined
		? undefined
		: { kind: content.type === "image" ? "image" : "file", size_bytes: size };
}

function claudeCompaction(row: Row): TurnCompaction | undefined {
	const metadata = objectOf(row.compactMetadata);
	const occurredAt = instantOf(row.timestamp);
	const pre = count(metadata.preTokens);
	const post = count(metadata.postTokens);
	const { trigger } = metadata;
	if (!occurredAt || pre === undefined || post === undefined) return undefined;
	return {
		occurred_at: occurredAt,
		pre_tokens: pre,
		post_tokens: post,
		...(trigger === "auto" || trigger === "manual" ? { trigger } : {}),
	};
}

// terminal-view.mdと同じく、直近の応答の入力、cache read、cache writeの和をcontextの量とする。
function claudeUsedTokens(message: Row): number | undefined {
	const usage = objectOf(message.usage);
	const input = count(usage.input_tokens);
	if (input === undefined || message.model === "<synthetic>") return undefined;
	return (
		input +
		(count(usage.cache_read_input_tokens) ?? 0) +
		(count(usage.cache_creation_input_tokens) ?? 0)
	);
}

// `async`の`Stop`は、最後の応答がtranscriptへ書かれる前に動くことがある。書き込みは通常は数百ms以内に終わる。
const WRITE_WAIT_MS = 2000;
const WRITE_POLL_MS = 100;

/**
 * Claude Codeのtranscriptから、`turnId`（prompt ID）のturnを読む。窓の大きさはtranscriptに無いため、`Stop`の入力の
 * `context_window.context_window_size`を受け取る。`finalText`（`Stop`の入力の`last_assistant_message`）を渡すと、
 * その応答が書かれるまで待ち、書かれなければある分を読む。記録を読めない、turnが無い場合はundefinedを返す。
 */
export async function readClaudeTurn(
	path: string,
	source: TurnSource,
	windowTokens: number | undefined,
	finalText?: string,
	// Claude Codeの消費率はtranscriptに無く、`status-line`が残した値を受け取る。
	usageLimits?: TurnUsageLimit[],
): Promise<SessionTurn | undefined> {
	const deadline = Date.now() + WRITE_WAIT_MS;
	for (;;) {
		const read = await scanClaudeTurn(path, source, windowTokens, finalText);
		if (!finalText || read.isFinalWritten || Date.now() >= deadline)
			return (
				read.turn && {
					...read.turn,
					usage_limits: (usageLimits ?? []).slice(0, MAX_TURN_USAGE_LIMITS),
				}
			);
		await sleep(WRITE_POLL_MS);
	}
}

async function scanClaudeTurn(
	path: string,
	source: TurnSource,
	windowTokens: number | undefined,
	finalText: string | undefined,
): Promise<{ turn: SessionTurn | undefined; isFinalWritten: boolean }> {
	const { since } = source;
	// Claude Code 2.1.354の`last_assistant_message`は、最後のtext blockをtrimした値である。
	const expected = finalText?.trim();
	let isFinalWritten = false;
	let isStarted = false;
	let isAnswered = false;
	let used: number | undefined;
	let compactions: TurnCompaction[] = [];
	const attachments: TurnAttachment[] = [];
	const isRead = await eachRow(path, (row) => {
		// subagentの記録は、本体のcontextではない。
		if (row.isSidechain === true) return;
		const message = objectOf(row.message);
		if (row.type === "system" && row.subtype === "compact_boundary") {
			const compaction = claudeCompaction(row);
			if (compaction && (!since || isAfter(compaction.occurred_at, since)))
				compactions.push(compaction);
		} else if (row.type === "assistant") {
			if (isStarted) {
				isAnswered = true;
				used = claudeUsedTokens(message) ?? used;
				isFinalWritten ||= blocksOf(message.content).some(
					(b) => typeof b.text === "string" && b.text.trim() === expected,
				);
			}
			// 前のturnを記録した時刻が無ければ、前の応答より後の圧縮だけをこのturnに数える。
			else if (!since) compactions = [];
		} else if (row.type === "user" && row.promptId === source.turnId) {
			isStarted = true;
			if (row.isMeta === true || row.isCompactSummary === true) return;
			if (blocksOf(message.content).some((b) => b.type === "tool_result"))
				return;
			attachments.push(...promptAttachments(message.content));
		} else if (row.type === "attachment" && isStarted && !isAnswered) {
			// 応答の後のfileの行は、利用者の添付ではない。
			const attachment = fileAttachment(objectOf(row.attachment));
			if (attachment) attachments.push(attachment);
		}
	});
	if (!isRead || !isStarted) return { turn: undefined, isFinalWritten };
	const turn = turnOf("claude_code", source, {
		context:
			used === undefined || windowTokens === undefined
				? undefined
				: { used_tokens: used, window_tokens: windowTokens },
		compactions,
		attachments,
	});
	return { turn, isFinalWritten };
}

// 圧縮の直後の`token_count`は入力が0で、圧縮後の推定を`total_tokens`に持つ。
function codexUsedTokens(usage: Row): number | undefined {
	const input = count(usage.input_tokens);
	if (input === undefined) return undefined;
	const used = input + (count(usage.cache_write_input_tokens) ?? 0);
	return used > 0 ? used : count(usage.total_tokens);
}

// catch-layers.md「Weekly limit」: `primary`と`secondary`が窓ごとの値。`resets_at`はUnix時刻の秒。
function codexUsageLimit(value: unknown): TurnUsageLimit[] {
	const window = objectOf(value);
	const minutes = count(window.window_minutes);
	const used = window.used_percent;
	const resetsAt = count(window.resets_at);
	if (!minutes || typeof used !== "number" || !(used >= 0) || !resetsAt)
		return [];
	const reset = new Date(resetsAt * 1000);
	if (Number.isNaN(reset.getTime()) || !isInstant(reset.toISOString()))
		return [];
	return [
		{
			window_minutes: minutes,
			// Codexは枠を超えた分を100より大きい値で示すことがある。schemaの上限へそろえる。
			used_percent: Math.min(used, 100),
			resets_at: reset.toISOString(),
		},
	];
}

// 特定のmodelだけの枠は`limit_id`が別の値になる。窓の長さだけでは利用者の枠と区別できないため、数えない。
function codexUsageLimits(rateLimits: Row): TurnUsageLimit[] {
	const id = rateLimits.limit_id;
	if (typeof id === "string" && id !== "codex") return [];
	return [rateLimits.primary, rateLimits.secondary].flatMap(codexUsageLimit);
}

function codexImages(content: unknown): TurnAttachment[] {
	return blocksOf(content).flatMap((block) => {
		if (block.type !== "input_image" || typeof block.image_url !== "string")
			return [];
		const data = /^data:[^,]*;base64,(.*)$/.exec(block.image_url)?.[1];
		return data === undefined
			? []
			: [{ kind: "image" as const, size_bytes: base64Bytes(data) }];
	});
}

/**
 * Codexのrolloutから、`turnId`のturnを読む。圧縮の行は前後のtokenを持たないため、直前と直後の`token_count`から取る。
 * 記録を読めない、turnが無い場合はundefinedを返す。
 */
export async function readCodexTurn(
	path: string,
	source: TurnSource,
): Promise<SessionTurn | undefined> {
	const { since } = source;
	let isStarted = false;
	let isEnded = false;
	let context: SessionTurn["context"];
	let usageLimits: TurnUsageLimit[] = [];
	let lastUsed: number | undefined;
	let open: { occurredAt: string; pre: number } | undefined;
	let compactions: TurnCompaction[] = [];
	const attachments: TurnAttachment[] = [];
	const isRead = await eachRow(path, (row) => {
		if (isEnded) return;
		const payload = objectOf(row.payload);
		if (row.type === "compacted") {
			const occurredAt = instantOf(row.timestamp);
			open =
				occurredAt &&
				lastUsed !== undefined &&
				(!since || isAfter(occurredAt, since))
					? { occurredAt, pre: lastUsed }
					: undefined;
		} else if (row.type === "response_item") {
			if (isStarted && payload.type === "message" && payload.role === "user")
				attachments.push(...codexImages(payload.content));
		} else if (row.type !== "event_msg") return;
		else if (payload.type === "task_started") {
			if (payload.turn_id === source.turnId) isStarted = true;
		} else if (payload.type === "task_complete") {
			if (isStarted) isEnded = true;
			else if (!since) compactions = [];
		} else if (payload.type === "token_count") {
			// `info`が無い`token_count`も`rate_limits`を持つ。
			const limits = codexUsageLimits(objectOf(payload.rate_limits));
			if (isStarted && limits.length > 0) usageLimits = limits;
			const info = objectOf(payload.info);
			const used = codexUsedTokens(objectOf(info.last_token_usage));
			if (used === undefined) return;
			lastUsed = used;
			if (open)
				compactions.push({
					occurred_at: open.occurredAt,
					pre_tokens: open.pre,
					post_tokens: used,
				});
			open = undefined;
			const window = count(info.model_context_window);
			if (isStarted && window !== undefined)
				context = { used_tokens: used, window_tokens: window };
		}
	});
	if (!isRead || !isStarted) return undefined;
	return turnOf("codex", source, {
		context,
		compactions,
		attachments,
		usageLimits,
	});
}

// ingest-api.md「汎用ingest API」: `/v1/sessions/turns`の1 requestの上限。送れていないturnもここまで持つ。
const MAX_PENDING_TURNS = 100;

type TurnState = {
	turnId: string;
	since?: string | undefined;
	endedAt: string;
	pending: SessionTurn[];
};

async function readState(path: string): Promise<TurnState | undefined> {
	try {
		const value: unknown = JSON.parse(await readFile(path, "utf8"));
		return isObject(value) &&
			typeof value.turnId === "string" &&
			isToken(value.turnId) &&
			typeof value.endedAt === "string" &&
			Array.isArray(value.pending)
			? (value as TurnState)
			: undefined;
	} catch {
		return undefined;
	}
}

const writeState = (path: string, state: TurnState) =>
	writeFile(path, JSON.stringify(state), { mode: 0o600 });

/**
 * turnを読み、送っていないturnの列へ足す。同じturnの`Stop`がもう一度来た場合は、同じ起点から読み直して置き換える。
 */
export async function queueTurn(
	statePath: string,
	source: TurnSource,
	read: (source: TurnSource) => Promise<SessionTurn | undefined>,
): Promise<void> {
	const before = await readState(statePath);
	const since =
		before?.turnId === source.turnId ? before.since : before?.endedAt;
	const turn = await read({ ...source, since });
	if (!turn) return;
	// `read`が待つ間に、別の`Stop`が列を書き換えることがある。
	const state = await readState(statePath);
	const others = (state?.pending ?? []).filter(
		(pending) => pending.turn_id !== turn.turn_id,
	);
	await writeState(statePath, {
		turnId: source.turnId,
		since,
		endedAt: source.endedAt,
		pending: [...others, turn].slice(-MAX_PENDING_TURNS),
	});
}

/** 利用枠の消費率を送らない端末のturn。 */
export const withoutUsageLimits = (turn: SessionTurn): SessionTurn => ({
	...turn,
	usage_limits: [],
});

/** 送っていないturnをまとめて送る。受け付けられなければ残し、次の`Stop`が送る。 */
export async function sendPendingTurns(
	statePath: string,
	destination: Destination,
	fetchImpl: Fetch,
	// 列に積んだ後で送らないと選んだ場合にも、消費率を端末から出さない。
	{ isSendingUsageLimits = true } = {},
): Promise<SendOutcome | undefined> {
	const state = await readState(statePath);
	if (!state || state.pending.length === 0) return undefined;
	const outcome = await postItems(
		destination,
		"v1/sessions/turns",
		isSendingUsageLimits
			? state.pending
			: state.pending.map(withoutUsageLimits),
		fetchImpl,
	);
	if (outcome.kind !== "accepted") return outcome;
	// 送る間に積まれたturnは残す。
	const sent = new Set(state.pending.map((turn) => JSON.stringify(turn)));
	const latest = (await readState(statePath)) ?? state;
	await writeState(statePath, {
		...latest,
		pending: latest.pending.filter((turn) => !sent.has(JSON.stringify(turn))),
	});
	return outcome;
}
