import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import { allowRepositories } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// correlation.md「Codexのhook」の`harnessforce hook user-prompt-submit`。SessionStartの送信が失敗していれば最初のpromptで
// 再送し、SessionStartの保存が無ければ代わりの登録を送る。
const WORKSPACE = "019f0000-0000-7000-8000-000000000001";
const ENDPOINT = "https://ingest.example.test/base";
const KEY = "hf_ik_secretkeyvalue";
const STARTED = new Date("2026-11-30T12:00:00Z");
const PROMPTED = new Date("2026-11-30T12:00:30Z");
const REVOKED = "Your ingest key has been revoked. Run `harnessforce login`";

type Sent = { url: string; body: unknown };

function codexSession(
	options: {
		tmp?: string;
		env?: Record<string, string>;
		// falseなら、送信先もkeyも無い端末（`harnessforce login`の値が失われた端末）とする。
		isConfigured?: boolean;
	} = {},
) {
	const tmp = options.tmp ?? tempDir("hf-codex-tmp-");
	const home = tempDir("hf-codex-home-");
	if (options.isConfigured !== false)
		allowRepositories(home, WORKSPACE, ["github.com/acme/web"]);
	const gitCalls: string[] = [];
	const git = async (cwd: string, args: readonly string[]) => {
		gitCalls.push(args.join(" "));
		if (cwd !== "/work/web") return undefined;
		const key = args.join(" ");
		if (key === "rev-parse --is-inside-work-tree") return "true";
		if (key === "remote") return "origin";
		if (key === "remote get-url origin") return "git@github.com:Acme/Web.git";
		if (key === "symbolic-ref --quiet --short HEAD") return "eng-42-login";
		if (key === "rev-parse --verify --quiet HEAD") return "a".repeat(40);
		return undefined;
	};
	const sent: Sent[] = [];
	const { keychain } = fakeKeychain({
		items: {
			[ingestKeyAccount(WORKSPACE)]: KEY,
			[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
		},
	});
	const run = (
		event: "session-start" | "user-prompt-submit",
		request: { status: number; now: Date; cwd?: string },
	) =>
		runCli(["hook", event], {
			homeDir: home,
			env: {
				...(options.isConfigured === false
					? {}
					: {
							HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
							HARNESSFORCE_ENDPOINT: ENDPOINT,
						}),
				...options.env,
			},
			keychain,
			now: () => request.now,
			hookGit: git as never,
			hookTmpDir: tmp,
			readStdin: async () =>
				Buffer.from(
					JSON.stringify({
						session_id: "sess-1",
						cwd: request.cwd ?? "/work/web",
						hook_event_name:
							event === "session-start" ? "SessionStart" : "UserPromptSubmit",
						...(event === "session-start"
							? { source: "startup" }
							: { turn_id: "turn-1", prompt: "secret prompt" }),
					}),
				),
			fetch: async (url, init) => {
				sent.push({
					url: String(url),
					body: JSON.parse(String(init?.body)),
				});
				return new Response(null, { status: request.status });
			},
		});
	const sessionStart = (status: number) =>
		run("session-start", { status, now: STARTED });
	const prompt = (status = 202, cwd?: string) =>
		run("user-prompt-submit", { status, now: PROMPTED, cwd });
	return { sessionStart, prompt, sent, gitCalls };
}

// client-collection-control.md「metadataだけの構成」: 利用者用のkeyで送る端末が名乗る送信の構成。
const SENDS_ALL = {
	otlp: { logs: true, traces: true, metrics: true },
	content: { prompts: true, model_and_tools: true },
	config_and_usage: true,
};
const registration = (
	startedAt: Date,
	extra: Record<string, unknown> = {},
) => ({
	agent: "codex",
	agent_session_id: "sess-1",
	repository: "github.com/acme/web",
	branch: "eng-42-login",
	commit: "a".repeat(40),
	source: "hook",
	started_at: startedAt.toISOString(),
	send_configuration: SENDS_ALL,
	...extra,
});

describe("harnessforce hook user-prompt-submit", () => {
	it("resends the registration SessionStart saved when its send failed, once", async () => {
		const s = codexSession();
		await s.sessionStart(503);

		const first = await s.prompt();
		const second = await s.prompt();

		expect(first).toEqual({ code: 0, out: "", err: "" });
		expect(second).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent.map(({ url }) => url)).toEqual([
			`${ENDPOINT}/v1/sessions`,
			`${ENDPOINT}/v1/sessions`,
		]);
		expect(s.sent[1]?.body).toEqual([registration(STARTED)]);
		expect(JSON.stringify(s.sent)).not.toContain("secret prompt");
	});

	it("registers the session from the prompt's cwd when SessionStart saved nothing", async () => {
		const s = codexSession();

		const result = await s.prompt();

		expect(result).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent).toEqual([
			{ url: `${ENDPOINT}/v1/sessions`, body: [registration(PROMPTED)] },
		]);
	});

	it("names the Issue of HARNESSFORCE_ISSUE in the registration it builds", async () => {
		const s = codexSession({ env: { HARNESSFORCE_ISSUE: "ENG-42" } });

		await s.prompt();

		expect(s.sent[0]?.body).toEqual([
			registration(PROMPTED, { source: "cli", issue_identifier: "ENG-42" }),
		]);
	});

	it("sends nothing after SessionStart registered the session", async () => {
		const s = codexSession();
		await s.sessionStart(202);

		const result = await s.prompt();

		expect(result).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent).toHaveLength(1);
	});

	it("sends nothing after SessionStart was told the key is revoked", async () => {
		const s = codexSession();
		await s.sessionStart(401);

		const result = await s.prompt();

		expect(result).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent).toHaveLength(1);
	});

	it("shows the revoked key message once when its own send is rejected with 401", async () => {
		const s = codexSession();

		const first = await s.prompt(401);
		const second = await s.prompt(401);

		expect(first.code).toBe(0);
		expect(JSON.parse(first.out)).toEqual({ systemMessage: REVOKED });
		expect(second).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent).toHaveLength(1);
	});

	it("prints nothing to stdout when its own send fails for another reason", async () => {
		const s = codexSession();

		const result = await s.prompt(503);

		expect(result.code).toBe(0);
		expect(result.out).toBe("");
		expect(result.err).toContain("harnessforce: session registration failed (");
	});

	// SessionStartのhookが警告するため、UserPromptSubmitは送れない理由を表示しない。
	it("shows no warning when sending is not configured", async () => {
		const s = codexSession({ isConfigured: false });

		const result = await s.prompt();

		expect(result).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent).toEqual([]);
	});

	it("does not call git again after a prompt outside a repository", async () => {
		const s = codexSession();

		await s.prompt(202, "/elsewhere");
		const calls = s.gitCalls.length;
		await s.prompt(202, "/work/web");

		expect(s.sent).toEqual([]);
		expect(s.gitCalls).toHaveLength(calls);
	});

	it.skipIf(process.platform === "win32")(
		"sends nothing when the state directory cannot be used",
		async () => {
			const s = codexSession({ tmp: "/nonexistent/hf-tmp" });

			const result = await s.prompt();

			expect(result).toEqual({ code: 0, out: "", err: "" });
			expect(s.sent).toEqual([]);
		},
	);
});
