import { SessionWaitSchema } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import { allowRepositories, recordSentSession } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// correlation.md「agentの待ち」。
const WORKSPACE = "019f0000-0000-7000-8000-000000000001";
const ENDPOINT = "https://ingest.example.test/base";
const KEY = "hf_ik_secretkeyvalue";
const WAITS = `${ENDPOINT}/v1/sessions/waits`;
const BODY = "SECRET-BODY";
const isWait = compileSchema(SessionWaitSchema);

function codexSession({
	status = 202,
	error,
	isSessionAllowed = true,
}: {
	status?: number;
	error?: Error;
	// falseなら、開始時の判定の記録が無いsession。
	isSessionAllowed?: boolean;
} = {}) {
	const tmp = tempDir("hf-codex-tmp-");
	const home = tempDir("hf-codex-home-");
	const { keychain } = fakeKeychain({
		items: {
			[ingestKeyAccount(WORKSPACE)]: KEY,
			[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
		},
	});
	allowRepositories(home, WORKSPACE, ["github.com/acme/web"]);
	const recorded = isSessionAllowed
		? recordSentSession(
				home,
				"codex",
				"sess-1",
				WORKSPACE,
				"github.com/acme/web",
			)
		: Promise.resolve();
	recorded.catch(() => {});
	const sent: { url: string; body: unknown[] }[] = [];
	const fire = async (
		event: string,
		answer: { status?: number; error?: Error } = { status, error },
	) => {
		await recorded;
		const before = sent.length;
		const result = await runCli(["hook", "session-wait"], {
			homeDir: home,
			env: {
				HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
				HARNESSFORCE_ENDPOINT: ENDPOINT,
			},
			keychain,
			hookTmpDir: tmp,
			readStdin: async () =>
				Buffer.from(
					JSON.stringify({
						session_id: "sess-1",
						cwd: home,
						hook_event_name: event,
						tool_name: "Bash",
						tool_input: { command: `${BODY} /home/me/file` },
						prompt: BODY,
					}),
				),
			fetch: async (url, init) => {
				sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
				if (answer.error) throw answer.error;
				return new Response(null, { status: answer.status ?? 202 });
			},
		});
		return { ...result, requests: sent.slice(before) };
	};
	return { fire };
}

const kinds = (requests: { body: unknown[] }[]) =>
	requests.flatMap((request) =>
		(request.body as { kind: string; edge: string }[]).map(
			(item) => `${item.kind} ${item.edge}`,
		),
	);

describe("harnessforce hook session-wait", () => {
	it("sends the start and the end of a permission wait without any content", async () => {
		const s = codexSession();

		const asked = await s.fire("PermissionRequest");
		const finished = await s.fire("PostToolUse");
		const next = await s.fire("PostToolUse");

		expect(asked.requests).toEqual([
			{
				url: WAITS,
				body: [
					{
						agent: "codex",
						agent_session_id: "sess-1",
						occurred_at: expect.any(String),
						kind: "permission",
						edge: "start",
						tool_name: "Bash",
					},
				],
			},
		]);
		expect(kinds(finished.requests)).toEqual(["permission end"]);
		expect(next.requests).toEqual([]);
		const all = [...asked.requests, ...finished.requests];
		expect(all.flatMap((r) => r.body).filter((item) => !isWait(item))).toEqual(
			[],
		);
		expect(JSON.stringify(all)).not.toContain(BODY);
		// 出力は、許可の確認の判定にならない。
		expect(asked).toMatchObject({ code: 0, out: "", err: "" });
	});

	it("starts a turn wait at Stop, answers Codex with JSON and ends it at the next prompt", async () => {
		const s = codexSession();

		const stopped = await s.fire("Stop");
		const prompted = await s.fire("UserPromptSubmit");
		await s.fire("Stop");
		const ended = await s.fire("SessionEnd");

		expect(stopped.out).toBe("{}\n");
		expect(kinds(stopped.requests)).toEqual(["turn start"]);
		expect(prompted.out).toBe("");
		expect(kinds(prompted.requests)).toEqual(["turn end"]);
		expect(kinds(ended.requests)).toEqual(["turn end"]);
	});

	it.each<[string, { status?: number; error?: Error }]>([
		["the connection fails", { error: new TypeError("fetch failed") }],
		["the server answers 500", { status: 500 }],
	])("exits 0 and never resends a wait when %s", async (_name, failure) => {
		const s = codexSession();

		const failed = await s.fire("PermissionRequest", failure);
		const later = await s.fire("PostToolUse", { status: 202 });

		expect(failed.code).toBe(0);
		expect(failed.requests).toHaveLength(1);
		expect(failed.err).toContain("harnessforce: session wait failed");
		expect(kinds(later.requests)).toEqual(["permission end"]);
	});

	it("stops sending for the session after the key is rejected", async () => {
		const s = codexSession();

		const rejected = await s.fire("PermissionRequest", { status: 401 });
		const later = await s.fire("PostToolUse", { status: 202 });

		expect(rejected.requests).toHaveLength(1);
		expect(later.requests).toEqual([]);
	});

	it("sends nothing for a session without the decision of its start", async () => {
		const s = codexSession({ isSessionAllowed: false });

		const asked = await s.fire("PermissionRequest");

		expect(asked.requests).toEqual([]);
		expect(asked.code).toBe(0);
	});
});
