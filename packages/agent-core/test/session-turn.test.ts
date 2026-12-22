import { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionTurnSchema } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import {
	queueTurn,
	readClaudeTurn,
	readCodexTurn,
	sendPendingTurns,
	type TurnSource,
} from "../src/session-turn.js";

const isTurn = compileSchema(SessionTurnSchema);

const jsonl = (rows: unknown[]) => {
	const path = join(tempDir("hf-turn-"), "record.jsonl");
	return writeFile(
		path,
		rows.map((row) => JSON.stringify(row)).join("\n"),
	).then(() => path);
};

const source = (overrides: Partial<TurnSource> = {}): TurnSource => ({
	sessionId: "s-1",
	turnId: "p-2",
	endedAt: "2026-09-26T02:00:00.000Z",
	...overrides,
});

// 次の形は、Claude Code 2.1.354の実物のtranscriptで観測したものである。
const at = (minute: number) =>
	`2026-09-26T01:${String(minute).padStart(2, "0")}:00.000Z`;
const prompt = (promptId: string, content: unknown, minute = 0) => ({
	type: "user",
	promptId,
	timestamp: at(minute),
	message: { role: "user", content },
});
const response = (usage: Record<string, number>, minute = 1) => ({
	type: "assistant",
	timestamp: at(minute),
	message: { id: `m-${minute}`, model: "claude-opus-5-6", usage, content: [] },
});
const compaction = (minute: number, trigger = "auto") => ({
	type: "system",
	subtype: "compact_boundary",
	timestamp: at(minute),
	compactMetadata: { trigger, preTokens: 190000, postTokens: 3000 },
});
const usage = {
	input_tokens: 1000,
	cache_read_input_tokens: 200,
	cache_creation_input_tokens: 30,
	output_tokens: 5,
};
const image = {
	type: "image",
	source: {
		type: "base64",
		media_type: "image/png",
		data: Buffer.alloc(100).toString("base64"),
	},
};
const fileAttachment = (content: unknown) => ({
	type: "attachment",
	attachment: {
		type: "file",
		filename: "/secret/dir/notes.txt",
		displayPath: "notes.txt",
		content,
	},
});
const textFile = fileAttachment({
	type: "text",
	file: { filePath: "/secret/dir/notes.txt", content: "secret body" },
});

describe("turn from a Claude Code transcript", () => {
	it("takes the context after the last response of the turn and the window of the hook", async () => {
		const path = await jsonl([
			prompt("p-1", "first"),
			response({ input_tokens: 9 }),
			prompt("p-2", "second", 2),
			response(usage, 3),
			response({ ...usage, input_tokens: 2000 }, 4),
			{ ...response({ input_tokens: 1 }, 5), isSidechain: true },
		]);

		const turn = await readClaudeTurn(path, source(), 1_000_000);

		expect(turn).toEqual({
			agent: "claude_code",
			agent_session_id: "s-1",
			turn_id: "p-2",
			ended_at: "2026-09-26T02:00:00.000Z",
			context: { used_tokens: 2230, window_tokens: 1_000_000 },
			compactions: [],
			attachments: [],
			usage_limits: [],
		});
		expect(isTurn(turn)).toBe(true);
	});

	it.each([
		["the hook has no window", undefined, [response(usage)]],
		["the turn has no response", 200000, []],
		["the response has no usage", 200000, [response({})]],
	])("omits the context when %s", async (_, window, rows) => {
		const path = await jsonl([prompt("p-2", "go"), ...rows]);

		const turn = await readClaudeTurn(path, source(), window);

		expect(turn?.context).toBeUndefined();
		expect(turn?.compactions).toEqual([]);
	});

	it("reports the compactions since the last turn that ended, including a manual one between the turns", async () => {
		const path = await jsonl([
			prompt("p-1", "first"),
			compaction(1),
			response(usage, 2),
			compaction(3, "manual"),
			prompt("compact", "<command-name>/compact</command-name>", 4),
			prompt("p-2", "second", 5),
			compaction(6),
		]);

		const turn = await readClaudeTurn(path, source(), undefined);

		expect(turn?.compactions).toEqual([
			{
				occurred_at: at(3),
				pre_tokens: 190000,
				post_tokens: 3000,
				trigger: "manual",
			},
			{
				occurred_at: at(6),
				pre_tokens: 190000,
				post_tokens: 3000,
				trigger: "auto",
			},
		]);
	});

	it("reports the compactions after the time the previous turn was recorded", async () => {
		const path = await jsonl([
			prompt("p-1", "first"),
			compaction(1),
			response(usage, 2),
			compaction(3),
			prompt("p-2", "second", 5),
			compaction(6),
		]);

		const turn = await readClaudeTurn(
			path,
			source({ since: at(3) }),
			undefined,
		);

		expect(turn?.compactions.map((c) => c.occurred_at)).toEqual([at(6)]);
	});

	it("leaves out a compaction whose token counts cannot be read", async () => {
		const path = await jsonl([
			prompt("p-2", "go"),
			{ ...compaction(1), compactMetadata: { trigger: "auto" } },
		]);

		const turn = await readClaudeTurn(path, source(), undefined);

		expect(turn?.compactions).toEqual([]);
	});

	it("sends the kind and size of each attachment of the prompt, without contents, names or paths", async () => {
		const pasted = "貼った本文\nsecond";
		const path = await jsonl([
			prompt("p-2", [
				{
					type: "text",
					text: `look\n\n<pasted_content id="2ce5">\n${pasted}\n</pasted_content id="2ce5">\n`,
				},
				image,
				{
					type: "document",
					source: { type: "text", media_type: "text/plain", data: "doc body" },
					title: "secret-title.txt",
				},
			]),
			textFile,
			fileAttachment({
				type: "image",
				file: { base64: "aGVsbG8=", originalSize: 69 },
			}),
			response(usage),
		]);

		const turn = await readClaudeTurn(path, source(), 200000);

		expect(turn?.attachments).toEqual([
			{ kind: "pasted_text", size_bytes: Buffer.byteLength(pasted) },
			{ kind: "image", size_bytes: 100 },
			{ kind: "file", size_bytes: 8 },
			{ kind: "file", size_bytes: 11 },
			{ kind: "image", size_bytes: 69 },
		]);
		expect(isTurn(turn)).toBe(true);
		expect(JSON.stringify(turn)).not.toMatch(
			/secret|notes|body|貼った|look|second/,
		);
	});

	it("does not count the output of tools, meta rows, or files attached again after a response", async () => {
		const path = await jsonl([
			prompt("p-2", "go"),
			response(usage),
			prompt("p-2", [
				{ type: "tool_result", tool_use_id: "t", content: [image] },
			]),
			{ ...prompt("p-2", [image]), isMeta: true },
			textFile,
		]);

		const turn = await readClaudeTurn(path, source(), 200000);

		expect(turn?.attachments).toEqual([]);
	});

	it("keeps the schema's limits", async () => {
		const path = await jsonl([
			prompt(
				"p-2",
				Array.from({ length: 101 }, () => image),
			),
			...Array.from({ length: 21 }, (_, i) => compaction(i + 1)),
		]);

		const turn = await readClaudeTurn(path, source(), undefined);

		expect(turn?.attachments).toHaveLength(100);
		expect(turn?.compactions).toHaveLength(20);
		expect(turn?.compactions.at(-1)?.occurred_at).toBe(at(21));
		expect(isTurn(turn)).toBe(true);
	});

	it.each([
		["the record does not have the turn", [prompt("p-1", "other")]],
		["the record is not JSON", ["x"]],
	])("returns nothing when %s", async (_, rows) => {
		const path = await jsonl(rows);

		expect(await readClaudeTurn(path, source(), 200000)).toBeUndefined();
	});

	it("returns nothing when the record cannot be read", async () => {
		const path = join(tempDir("hf-turn-"), "missing.jsonl");

		expect(await readClaudeTurn(path, source(), 200000)).toBeUndefined();
	});
});

// 次の形は、Codex 0.172.0の実物のrolloutで観測したものである。
const event = (type: string, payload: object = {}, minute = 0) => ({
	type: "event_msg",
	timestamp: at(minute),
	payload: { type, ...payload },
});
const started = (turnId: string, minute = 0) =>
	event("task_started", { turn_id: turnId }, minute);
const completed = (turnId: string, minute = 0) =>
	event("task_complete", { turn_id: turnId }, minute);
const tokenCount = (last: Record<string, number>, minute = 1) =>
	event(
		"token_count",
		{ info: { last_token_usage: last, model_context_window: 258400 } },
		minute,
	);
const compacted = (minute: number) => ({
	type: "compacted",
	timestamp: at(minute),
	payload: { message: "secret summary", replacement_history: [] },
});
const userMessage = (content: unknown[]) => ({
	type: "response_item",
	timestamp: at(0),
	payload: { type: "message", role: "user", content },
});
const inputImage = {
	type: "input_image",
	image_url: `data:image/png;base64,${Buffer.alloc(64).toString("base64")}`,
};

// `async`の`Stop`は、最後の応答がtranscriptへ書かれる前に動くことがある（Claude Code 2.1.354の対話で観測した）。
describe("turn whose last response is not written yet", () => {
	const answer = (text: string, inputTokens: number) => ({
		type: "assistant",
		message: {
			model: "claude-opus-5-6",
			usage: { input_tokens: inputTokens },
			content: [{ type: "text", text }],
		},
	});
	const writtenLater = async (before: unknown[], after: unknown[]) => {
		const path = await jsonl(before);
		const lines = [...before, ...after].map((row) => JSON.stringify(row));
		setTimeout(() => writeFileSync(path, lines.join("\n")), 100);
		return path;
	};

	it.each([
		["the only response", [prompt("p-2", "hi")]],
		["a later response", [prompt("p-2", "hi"), answer("looking", 1000)]],
	])("waits for %s of the turn", async (_, before) => {
		const path = await writtenLater(before, [answer("done\n", 5000)]);

		const turn = await readClaudeTurn(path, source(), 200000, "done");

		expect(turn?.context).toEqual({
			used_tokens: 5000,
			window_tokens: 200000,
		});
	});

	it("reads what is there when the response is never written", async () => {
		const path = await jsonl([prompt("p-2", "hi"), answer("looking", 1000)]);

		const turn = await readClaudeTurn(path, source(), 200000, "done");

		expect(turn?.context?.used_tokens).toBe(1000);
	});
});

describe("turn from a Codex rollout", () => {
	it("takes the context of the last token_count and the model's window", async () => {
		const path = await jsonl([
			started("p-1"),
			tokenCount({ input_tokens: 9 }),
			completed("p-1"),
			started("p-2"),
			userMessage([
				{ type: "input_text", text: '<image name=[Image #1] path="a.png">' },
				inputImage,
				{ type: "input_text", text: "secret prompt" },
			]),
			tokenCount({ input_tokens: 5000, cached_input_tokens: 100 }),
			tokenCount({ input_tokens: 7000, cache_write_input_tokens: 50 }),
			completed("p-2"),
		]);

		const turn = await readCodexTurn(path, source());

		expect(turn).toEqual({
			agent: "codex",
			agent_session_id: "s-1",
			turn_id: "p-2",
			ended_at: "2026-09-26T02:00:00.000Z",
			context: { used_tokens: 7050, window_tokens: 258400 },
			compactions: [],
			attachments: [{ kind: "image", size_bytes: 64 }],
			usage_limits: [],
		});
		expect(isTurn(turn)).toBe(true);
	});

	it("reports a compaction with the tokens before and after it, without a trigger", async () => {
		const path = await jsonl([
			started("p-1"),
			tokenCount({ input_tokens: 4000 }),
			completed("p-1"),
			started("p-2"),
			tokenCount({ input_tokens: 5000 }, 2),
			compacted(3),
			tokenCount({ input_tokens: 0, total_tokens: 6073 }, 4),
		]);

		const turn = await readCodexTurn(path, source());

		expect(turn?.compactions).toEqual([
			{ occurred_at: at(3), pre_tokens: 5000, post_tokens: 6073 },
		]);
		expect(turn?.context?.used_tokens).toBe(6073);
		expect(isTurn(turn)).toBe(true);
		expect(JSON.stringify(turn)).not.toContain("secret");
	});

	it("leaves out a compaction that no token_count follows", async () => {
		const path = await jsonl([
			started("p-2"),
			tokenCount({ input_tokens: 5000 }),
			compacted(3),
		]);

		expect((await readCodexTurn(path, source()))?.compactions).toEqual([]);
	});

	it("omits the context when there is no window", async () => {
		const path = await jsonl([
			started("p-2"),
			event("token_count", {
				info: { last_token_usage: { input_tokens: 1 } },
			}),
			event("token_count", { info: null }),
		]);

		expect((await readCodexTurn(path, source()))?.context).toBeUndefined();
	});

	const windowOf = (
		used: number,
		minutes: number,
		resetsAt = 1_790_000_000,
	) => ({
		used_percent: used,
		window_minutes: minutes,
		resets_at: resetsAt,
	});
	const rateLimits = (rate_limits: unknown) =>
		event("token_count", { info: null, rate_limits });
	const limitsOf = async (rows: unknown[]) => {
		const path = await jsonl([started("p-2"), ...rows]);
		const turn = await readCodexTurn(path, source());
		expect(isTurn(turn)).toBe(true);
		return turn?.usage_limits;
	};
	const resetsAt = "2026-09-21T14:13:20.000Z";

	it("takes each window's used percentage and reset from the last rate_limits of the turn", async () => {
		expect(
			await limitsOf([
				rateLimits({ primary: windowOf(1, 300) }),
				rateLimits({
					limit_id: "codex",
					primary: windowOf(12.5, 300),
					secondary: windowOf(40, 10080),
				}),
				// rate_limitsの無いtoken_countは、前の値を消さない。
				rateLimits(null),
			]),
		).toEqual([
			{ window_minutes: 300, used_percent: 12.5, resets_at: resetsAt },
			{ window_minutes: 10080, used_percent: 40, resets_at: resetsAt },
		]);
	});

	it("reports a window used beyond its allowance as 100 percent", async () => {
		expect(
			await limitsOf([rateLimits({ primary: windowOf(104, 300) })]),
		).toEqual([
			{ window_minutes: 300, used_percent: 100, resets_at: resetsAt },
		]);
	});

	it.each([
		["no rate_limits", undefined],
		["a window without its length", { primary: { used_percent: 1 } }],
		["a window without a reset", { primary: windowOf(1, 300, null as never) }],
		["a negative percentage", { primary: windowOf(-1, 300) }],
		["a length of zero", { primary: windowOf(1, 0) }],
		["a reset no date can hold", { primary: windowOf(1, 300, 1e13) }],
		["a reset after the year 9999", { primary: windowOf(1, 300, 1e12) }],
		[
			"the limit of one model",
			{ limit_id: "codex_other", primary: windowOf(1, 300) },
		],
	])("leaves out the usage for %s", async (_, value) => {
		expect(await limitsOf([rateLimits(value)])).toEqual([]);
	});

	it("does not take the usage of an earlier turn", async () => {
		const path = await jsonl([
			started("p-1"),
			rateLimits({ primary: windowOf(1, 300) }),
			completed("p-1"),
			started("p-2"),
		]);

		expect((await readCodexTurn(path, source()))?.usage_limits).toEqual([]);
	});

	it("returns nothing when the rollout does not have the turn", async () => {
		const path = await jsonl([started("p-1")]);

		expect(await readCodexTurn(path, source())).toBeUndefined();
	});
});

describe("pending turns", () => {
	const destination = {
		ingestBase: new URL("https://ingest.example.test"),
		key: "hf_ik_ws1_secret",
		keyKind: "workspace" as const,
	};
	const statePath = () => join(tempDir("hf-turn-state-"), "turns.json");
	const read = (turnSource: TurnSource) =>
		Promise.resolve({
			agent: "claude_code" as const,
			agent_session_id: turnSource.sessionId,
			turn_id: turnSource.turnId,
			ended_at: turnSource.endedAt,
			compactions: [],
			attachments: [],
			usage_limits: [],
		});
	const server = (status: () => number) => {
		const bodies: { turn_id: string }[][] = [];
		return {
			bodies,
			fetch: async (url: URL, init: RequestInit) => {
				expect(url.pathname).toBe("/v1/sessions/turns");
				bodies.push(JSON.parse(String(init.body)));
				return new Response(null, { status: status() });
			},
		};
	};
	const ids = (bodies: { turn_id: string }[][]) =>
		bodies.map((body) => body.map((turn) => turn.turn_id));

	it("sends each turn once when the ingest accepts it", async () => {
		const path = statePath();
		const s = server(() => 200);
		for (const turnId of ["p-1", "p-2"]) {
			await queueTurn(path, source({ turnId }), read);
			await sendPendingTurns(path, destination, s.fetch);
		}
		await sendPendingTurns(path, destination, s.fetch);

		expect(ids(s.bodies)).toEqual([["p-1"], ["p-2"]]);
	});

	it.each([
		[500, "failed"],
		[401, "unauthorized"],
	])(
		"keeps a turn the ingest answered %i and sends it with the next one",
		async (failure, kind) => {
			const path = statePath();
			let status = failure;
			const s = server(() => status);
			await queueTurn(path, source({ turnId: "p-1" }), read);
			expect((await sendPendingTurns(path, destination, s.fetch))?.kind).toBe(
				kind,
			);
			status = 200;
			await queueTurn(path, source({ turnId: "p-2" }), read);
			await sendPendingTurns(path, destination, s.fetch);

			expect(ids(s.bodies)).toEqual([["p-1"], ["p-1", "p-2"]]);
		},
	);

	it("leaves the usage out of the turns it sends on a machine that does not send it", async () => {
		const path = statePath();
		const s = server(() => 200);
		await queueTurn(path, source({ turnId: "p-1" }), async (turnSource) => ({
			...(await read(turnSource)),
			usage_limits: [
				{ window_minutes: 300, used_percent: 1, resets_at: at(1) },
			],
		}));
		await sendPendingTurns(path, destination, s.fetch, {
			isSendingUsageLimits: false,
		});
		await sendPendingTurns(path, destination, s.fetch);

		expect(s.bodies).toMatchObject([[{ turn_id: "p-1", usage_limits: [] }]]);
		expect(s.bodies).toHaveLength(1);
	});

	it("keeps a turn queued while earlier turns are being sent", async () => {
		const path = statePath();
		const s = server(() => 200);
		await queueTurn(path, source({ turnId: "p-1" }), read);
		await sendPendingTurns(path, destination, async (url, init) => {
			await queueTurn(path, source({ turnId: "p-2" }), read);
			return s.fetch(url, init);
		});
		await sendPendingTurns(path, destination, s.fetch);

		expect(ids(s.bodies)).toEqual([["p-1"], ["p-2"]]);
	});

	it("keeps a turn queued while another turn is being read", async () => {
		const path = statePath();
		const s = server(() => 200);
		await queueTurn(path, source({ turnId: "p-1" }), async (turnSource) => {
			await queueTurn(path, source({ turnId: "p-2" }), read);
			return read(turnSource);
		});
		await sendPendingTurns(path, destination, s.fetch);

		expect(ids(s.bodies)).toEqual([["p-2", "p-1"]]);
	});

	it("keeps one element per turn when Stop fires again, from the same starting time", async () => {
		const path = statePath();
		const sinces: (string | undefined)[] = [];
		const spy = (turnSource: TurnSource) => {
			sinces.push(turnSource.since);
			return read(turnSource);
		};
		const s = server(() => 500);
		await queueTurn(path, source({ turnId: "p-1", endedAt: at(1) }), spy);
		await queueTurn(path, source({ turnId: "p-2", endedAt: at(2) }), spy);
		await queueTurn(path, source({ turnId: "p-2", endedAt: at(3) }), spy);
		await sendPendingTurns(path, destination, s.fetch);

		expect(sinces).toEqual([undefined, at(1), at(1)]);
		expect(s.bodies[0]).toHaveLength(2);
		expect(s.bodies[0]?.[1]).toMatchObject({ ended_at: at(3) });
	});

	it("keeps at most 100 turns, dropping the oldest", async () => {
		const path = statePath();
		const s = server(() => 200);
		for (let i = 0; i < 101; i += 1)
			await queueTurn(path, source({ turnId: `p-${i}` }), read);
		await sendPendingTurns(path, destination, s.fetch);

		expect(s.bodies[0]).toHaveLength(100);
		expect(s.bodies[0]?.[0]?.turn_id).toBe("p-1");
	});

	it("starts over when the state file is broken", async () => {
		const path = statePath();
		await writeFile(path, "not json");
		await queueTurn(path, source(), read);

		expect(JSON.parse(await readFile(path, "utf8")).pending).toHaveLength(1);
	});

	it("records nothing for a turn that cannot be read", async () => {
		const path = statePath();
		const s = server(() => 200);
		await queueTurn(path, source(), async () => undefined);

		expect(await sendPendingTurns(path, destination, s.fetch)).toBeUndefined();
		expect(s.bodies).toEqual([]);
	});
});
