import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionWaitSchema } from "@harnessforce/semconv";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	type Harness,
	type HarnessOptions,
	harness,
	pluginData,
	REPO,
	scratchpad,
} from "./support.js";

const isWait = compileSchema(SessionWaitSchema);
const WAITS = "https://ingest.example.test/v1/sessions/waits";
const BODY = "SECRET-BODY";

// 許可の確認を出したtoolの呼び出しと、その結果の行。
const ASKED_AT = "2026-09-25T23:59:54.000Z";
const toolUse = (id: string, name: string, timestamp: string) => ({
	type: "assistant",
	timestamp,
	message: {
		content: [{ type: "tool_use", id, name, input: { command: BODY } }],
	},
});
const toolResult = (id: string, timestamp: string) => ({
	type: "user",
	timestamp,
	message: {
		content: [{ type: "tool_result", tool_use_id: id, content: BODY }],
	},
});

// correlation.md「agentの待ち」。同じdata directoryとscratchpadを共有する、1つのsessionのhook。
function session(options: HarnessOptions = {}) {
	const data = pluginData();
	const pad = scratchpad();
	const transcript = join(pad, "transcript.jsonl");
	const write = (...rows: object[]) =>
		writeFileSync(
			transcript,
			`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
		);
	write(toolUse("toolu_1", "Bash", ASKED_AT));
	const fire = async (
		event: string,
		extra: HarnessOptions = {},
		arg = "session-wait",
	): Promise<Harness> => {
		const h = harness({
			...options,
			...extra,
			env: { CLAUDE_PLUGIN_DATA: data, ...options.env, ...extra.env },
		});
		await runHook(
			arg,
			JSON.stringify({
				session_id: "s-1",
				cwd: REPO.cwd,
				scratchpad_dir: pad,
				hook_event_name: event,
				// `Notification`の入力はtool名を持たず、transcriptのpathを持つ。
				...(event === "Notification"
					? {
							notification_type: "permission_prompt",
							message: BODY,
							transcript_path: transcript,
						}
					: { tool_name: "Bash" }),
				tool_input: { command: `${BODY} /home/me/file` },
				prompt: BODY,
				last_assistant_message: BODY,
			}),
			h.deps,
		);
		return h;
	};
	return { data, pad, fire, write };
}

const item = (kind: string, edge: string, extra: object = {}) => ({
	agent: "claude_code",
	agent_session_id: "s-1",
	occurred_at: "2026-09-26T00:00:00.000Z",
	kind,
	edge,
	...extra,
});

const sent = (h: Harness) => h.bodiesTo("/v1/sessions/waits");

describe("session waits of the Claude Code plugin", () => {
	it("sends the start of a permission wait and one end at the first tool result, without any content", async () => {
		const s = session();

		const asked = await s.fire("Notification");
		const finished = await s.fire("PostToolUse");
		const next = await s.fire("PostToolUse");

		expect(sent(asked)).toEqual([
			[
				item("permission", "start", {
					tool_name: "Bash",
					occurred_at: ASKED_AT,
				}),
			],
		]);
		expect(sent(finished)).toEqual([[item("permission", "end")]]);
		expect(next.requests).toEqual([]);
		expect(asked.requests[0]?.url).toBe(WAITS);
		for (const h of [asked, finished]) {
			const body = String(h.requests[0]?.init.body);
			expect(body).not.toContain(BODY);
			expect(body).not.toContain("/home/me");
			expect(
				sent(h)
					.flat()
					.filter((wait) => !isWait(wait)),
			).toEqual([]);
			expect(h.out()).toBe("");
		}
	});

	// 通知は確認を出してから数秒後に発火するため、開始の時刻はtranscriptから取る。
	it("starts the wait when the earlier calls of the same response have ended", async () => {
		const s = session();
		const earlier = "2026-09-25T23:59:58.000Z";
		s.write(
			toolUse("toolu_1", "Read", ASKED_AT),
			toolUse("toolu_2", "Edit", ASKED_AT),
			toolResult("toolu_1", earlier),
		);

		const asked = await s.fire("Notification");

		expect(sent(asked)).toEqual([
			[
				item("permission", "start", {
					tool_name: "Edit",
					occurred_at: earlier,
				}),
			],
		]);
	});

	it.each<[string, object[]]>([
		// subagentの呼び出しは別のfileにあり、Agentの開始の時刻は待ちの開始ではない。
		["a subagent is running", [toolUse("toolu_1", "Agent", ASKED_AT)]],
		// forkするskillもsubagentで動き、確認を出した呼び出しは親のtranscriptに無い。
		["a skill is running", [toolUse("toolu_1", "Skill", ASKED_AT)]],
		[
			"no call is open",
			[toolUse("toolu_1", "Bash", ASKED_AT), toolResult("toolu_1", ASKED_AT)],
		],
		["the transcript has no readable row", []],
	])("starts the wait at the notification when %s", async (_name, rows) => {
		const s = session();
		s.write(...rows);

		const asked = await s.fire("Notification");

		expect(sent(asked)).toEqual([[item("permission", "start")]]);
	});

	it("starts a turn wait at Stop and ends it at the next prompt", async () => {
		const s = session();

		const stopped = await s.fire("Stop");
		const prompted = await s.fire("UserPromptSubmit");

		expect(sent(stopped)).toEqual([[item("turn", "start")]]);
		expect(sent(prompted)).toEqual([[item("turn", "end")]]);
	});

	it("ends the open waits at SessionEnd", async () => {
		const s = session();
		await s.fire("Stop");

		const ended = await s.fire("SessionEnd", {}, "session-end");

		expect(sent(ended)).toEqual([[item("turn", "end")]]);
		expect(ended.out()).toBe("");
	});

	it("sends nothing at a prompt or a tool result without an open wait", async () => {
		const s = session({ userKey: { kind: "found", key: "hf_ik_ws1_user" } });
		for (const event of ["UserPromptSubmit", "PostToolUse", "SessionEnd"]) {
			const h = await s.fire(event);
			expect(h.requests).toEqual([]);
			// 送るものが無ければ、CLIも起動しない。
			expect(h.userKeyReads()).toBe(0);
		}
	});

	it.each<[string, HarnessOptions]>([
		["the connection fails", { fetchError: new TypeError("fetch failed") }],
		["the server answers 500", { status: 500 }],
	])("never resends a wait when %s", async (_name, failure) => {
		const s = session();

		const failed = await s.fire("Notification", failure);
		const later = await s.fire("PostToolUse");

		expect(failed.requests).toHaveLength(1);
		expect(failed.err()).toContain("harnessforce: session wait failed");
		expect(failed.out()).toBe("");
		expect(sent(later)).toEqual([[item("permission", "end")]]);
	});

	it("stops sending for the session after the key is rejected", async () => {
		const s = session();

		const rejected = await s.fire("Notification", { status: 401 });
		const later = await s.fire("PostToolUse");

		expect(rejected.requests).toHaveLength(1);
		expect(rejected.out()).toBe("");
		expect(later.requests).toEqual([]);
	});

	it("sends with the key the CLI allows, for a machine that sends no configuration", async () => {
		const s = session({
			managed: null,
			env: { HARNESSFORCE_ENDPOINT: "https://ingest.example.test" },
			userKey: {
				kind: "found",
				key: "hf_ik_ws1_user",
				omitsConfigAndUsage: true,
			},
		});

		const asked = await s.fire("Notification");

		expect(asked.requests[0]?.url).toBe(WAITS);
		expect(asked.allowRequests).toEqual([
			{ cwd: REPO.cwd, sessionId: "s-1", starts: false },
		]);
	});

	it("sends nothing for a session the CLI does not allow", async () => {
		const s = session({
			managed: null,
			env: { HARNESSFORCE_ENDPOINT: "https://ingest.example.test" },
			userKey: { kind: "notAllowed" },
		});

		const asked = await s.fire("Notification");

		expect(asked.requests).toEqual([]);
	});

	it("sends no end when SessionEnd has used its budget", async () => {
		const s = session();
		await s.fire("Stop");
		const data = s.data;
		const late = harness({ env: { CLAUDE_PLUGIN_DATA: data } });
		late.deps.processStartMs = late.deps.now().getTime() - 1000;

		await runHook(
			"session-end",
			JSON.stringify({ session_id: "s-1", cwd: REPO.cwd }),
			late.deps,
		);

		expect(late.requests).toEqual([]);
	});

	it("records and sends nothing without a plugin data directory", async () => {
		const h = harness();
		await runHook(
			"session-wait",
			JSON.stringify({
				session_id: "s-1",
				cwd: REPO.cwd,
				hook_event_name: "PermissionRequest",
			}),
			h.deps,
		);
		expect(h.requests).toEqual([]);
	});

	it("keeps its marks where the usage files are removed after their retention", async () => {
		const s = session();
		await s.fire("Stop");
		expect(readdirSync(join(s.data, "usage"))).toEqual(["s-1.wait-turn"]);
	});
});
