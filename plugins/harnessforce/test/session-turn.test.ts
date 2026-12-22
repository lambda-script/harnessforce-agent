import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionTurnSchema } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	type Harness,
	type HarnessOptions,
	harness,
	REPO,
	scratchpad,
} from "./support.js";

const isTurn = compileSchema(SessionTurnSchema);

function session(options: HarnessOptions = {}) {
	const h = harness(options);
	const pad = scratchpad();
	const transcript = join(tempDir("hf-transcript-"), "s-1.jsonl");
	const rows: unknown[] = [];
	const write = (...added: unknown[]) => {
		rows.push(...added);
		writeFileSync(transcript, rows.map((r) => JSON.stringify(r)).join("\n"));
	};
	// promptと応答を1組ずつ書き足してから、そのturnの`Stop`を動かす。
	const stop = (promptId: string, input: Record<string, unknown> = {}) => {
		rows.push(
			{
				type: "user",
				promptId,
				message: { role: "user", content: "secret prompt" },
			},
			{
				type: "assistant",
				message: { model: "claude-opus-5-6", usage: { input_tokens: 42000 } },
			},
		);
		write();
		return runHook(
			"stop",
			JSON.stringify({
				session_id: "s-1",
				cwd: REPO.cwd,
				scratchpad_dir: pad,
				transcript_path: transcript,
				prompt_id: promptId,
				context_window: { context_window_size: 200000 },
				...input,
			}),
			h.deps,
		);
	};
	return { h, stop, write };
}

const turns = (h: Harness) => h.bodiesTo("/v1/sessions/turns");
const turn = (promptId: string) => ({
	agent: "claude_code",
	agent_session_id: "s-1",
	turn_id: promptId,
	ended_at: "2026-09-26T00:00:00.000Z",
	context: { used_tokens: 42000, window_tokens: 200000 },
	compactions: [],
	attachments: [],
	usage_limits: [],
});

const userKey = {
	managed: null,
	env: { HARNESSFORCE_ENDPOINT: "https://ingest.example.test" },
};
const found = { kind: "found", key: "hf_ik_ws1_user" } as const;

describe("session turn from the Claude Code Stop hook", () => {
	it("sends the numbers of the turn with the Workspace key", async () => {
		const s = session();

		await s.stop("p-1");

		expect(turns(s.h)).toEqual([[turn("p-1")]]);
		expect(turns(s.h).flat().every(isTurn)).toBe(true);
		expect(JSON.stringify(turns(s.h))).not.toContain("secret");
		expect(s.h.out()).toBe("");
	});

	// `async`の`Stop`が先に動いても、入力の`last_assistant_message`が書かれるまで待つ。
	it("sends the context of a response written after Stop starts", async () => {
		const s = session();
		const late = {
			type: "assistant",
			message: {
				model: "claude-opus-5-6",
				usage: { input_tokens: 50000 },
				content: [{ type: "text", text: "final answer" }],
			},
		};
		setTimeout(() => s.write(late), 100);

		await s.stop("p-1", { last_assistant_message: "final answer" });

		expect(turns(s.h).flat()).toMatchObject([
			{ context: { used_tokens: 50000 } },
		]);
	});

	// catch-layers.md「Context、圧縮、添付」: 本文を送らない設定の人からも送る。
	it("sends with a user key of a device that sends neither content nor config and usage", async () => {
		const s = session({
			...userKey,
			userKey: {
				...found,
				omitsConfigAndUsage: true,
				sendConfiguration: {
					otlp: { logs: false, traces: false, metrics: false },
					content: { prompts: false, model_and_tools: false },
					config_and_usage: false,
				},
			},
		});

		await s.stop("p-1");

		expect(turns(s.h)).toEqual([[turn("p-1")]]);
		expect(s.h.allowRequests).toEqual([
			{ cwd: REPO.cwd, sessionId: "s-1", starts: false },
		]);
	});

	// catch-layers.md「Weekly limit」: `harnessforce status-line`が残した窓を、sessionのturnに載せる。
	const limit = {
		window_minutes: 300,
		used_percent: 12,
		resets_at: "2026-09-26T03:00:00.000Z",
	};
	function homeWithLimits(config?: string) {
		const home = tempDir("hf-home-");
		const dir = join(home, ".harnessforce");
		mkdirSync(join(dir, "claude-rate-limits"), { recursive: true });
		writeFileSync(
			join(dir, "claude-rate-limits", "s-1.json"),
			JSON.stringify([limit]),
		);
		if (config !== undefined) writeFileSync(join(dir, "config.json"), config);
		return home;
	}

	it("sends the usage limits the status line kept for this session", async () => {
		const s = session({ homeDir: homeWithLimits() });

		await s.stop("p-1");

		expect(turns(s.h)).toEqual([[{ ...turn("p-1"), usage_limits: [limit] }]]);
		expect(turns(s.h).flat().every(isTurn)).toBe(true);
	});

	it.each([
		["turned them off", JSON.stringify({ send_usage_limits: false })],
		["has a config that cannot be read", "{"],
	])("sends no usage limits from a machine that %s", async (_, config) => {
		const s = session({ homeDir: homeWithLimits(config) });

		await s.stop("p-1");

		expect(turns(s.h)).toEqual([[turn("p-1")]]);
	});

	it("drops the usage limits of a waiting turn after they are turned off", async () => {
		let status = 503;
		const home = homeWithLimits();
		const s = session({ homeDir: home, statusFor: () => status });

		await s.stop("p-1");
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify({ send_usage_limits: false }),
		);
		status = 200;
		await s.stop("p-2");

		expect(turns(s.h).at(-1)).toEqual([turn("p-1"), turn("p-2")]);
	});

	it("does not keep the usage limits of a turn ended while they were off", async () => {
		let status = 503;
		const home = homeWithLimits(JSON.stringify({ send_usage_limits: false }));
		const s = session({ homeDir: home, statusFor: () => status });

		await s.stop("p-1");
		writeFileSync(join(home, ".harnessforce", "config.json"), "{}");
		status = 200;
		await s.stop("p-2");

		expect(turns(s.h).at(-1)).toEqual([
			turn("p-1"),
			{ ...turn("p-2"), usage_limits: [limit] },
		]);
	});

	it("sends from a cloud session without a key", async () => {
		const s = session({
			managed: null,
			env: { CLAUDE_CODE_REMOTE: "true" },
			cloudIngest: "https://ingest.example.test",
		});

		await s.stop("p-1");

		expect(turns(s.h)).toEqual([[turn("p-1")]]);
		const [request] = s.h.requests.filter((r) =>
			r.url.endsWith("/v1/sessions/turns"),
		);
		expect(request?.init.headers).not.toHaveProperty("authorization");
	});

	it("sends nothing for a session that is not allowed", async () => {
		const s = session({
			...userKey,
			userKey: { kind: "notAllowed", message: "not allowed" },
		});

		await s.stop("p-1");

		expect(turns(s.h)).toEqual([]);
	});

	it("sends a turn that could not be sent together with the next one", async () => {
		let status = 503;
		const s = session({ statusFor: () => status });

		await s.stop("p-1");
		status = 200;
		await s.stop("p-2");

		expect(turns(s.h)).toEqual([[turn("p-1")], [turn("p-1"), turn("p-2")]]);
		expect(s.h.err()).toContain("session turn failed (HTTP 503)");
	});

	it("stops sending for the session after a 401", async () => {
		const s = session({ status: 401 });

		await s.stop("p-1");
		await s.stop("p-2");

		expect(turns(s.h)).toHaveLength(1);
	});

	it.each([
		["no prompt id", { prompt_id: undefined }],
		["no transcript", { transcript_path: undefined }],
		["a relative transcript path", { transcript_path: "s-1.jsonl" }],
	])("sends nothing when the input has %s", async (_, input) => {
		const s = session();

		await s.stop("p-1", input);

		expect(turns(s.h)).toEqual([]);
	});

	// `claude -p`のStopの入力はscratchpad_dirを持たない。
	it("sends the turn once when there is no scratchpad to keep it in", async () => {
		let status = 503;
		const s = session({ statusFor: () => status });

		await s.stop("p-1", { scratchpad_dir: undefined });
		status = 200;
		await s.stop("p-2", { scratchpad_dir: undefined });

		expect(turns(s.h)).toEqual([[turn("p-1")], [turn("p-2")]]);
		expect(s.h.err()).toContain("session turn failed (HTTP 503)");
	});

	it.each([
		["no context_window", undefined],
		["a window that is not a count", { context_window_size: "200000" }],
	])("omits the context when the input has %s", async (_, contextWindow) => {
		const s = session();

		await s.stop("p-1", { context_window: contextWindow });

		const { context, ...rest } = turn("p-1");
		expect(turns(s.h)).toEqual([[rest]]);
	});
});
