import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	holdSessionStart,
	readSessionAttribution,
} from "../../src/allow/attribution.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import {
	allowRepositories,
	recordSentSession,
	writeAllowCopy,
} from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// correlation.md「Codexのhook」「sessionの作業位置」。
const WORKSPACE = "019f0000-0000-7000-8000-000000000001";
const ENDPOINT = "https://ingest.example.test/base";
const KEY = "hf_ik_secretkeyvalue";
const OTHER = "github.com/acme/other";

function codexSession(
	statusOf: () => number = () => 202,
	managed?: string,
	// falseなら、開始時の判定の記録が無いsession。
	isSessionAllowed = true,
	// worktreeのremote。省くと、rootと同じrepositoryのworktreeになる。
	worktreeRemote = "git@github.com:Acme/Web.git",
) {
	const root = tempDir("hf-codex-root-");
	const worktree = join(root, ".worktrees", "eng-42-login");
	mkdirSync(join(worktree, "src"), { recursive: true });
	const tmp = tempDir("hf-codex-tmp-");
	const treeOf = (cwd: string) =>
		cwd.startsWith(worktree) ? worktree : cwd.startsWith(root) ? root : "";
	const branches = new Map([
		[root, "main"],
		[worktree, "eng-42-login"],
	]);
	// working treeごとのHEADのreflogの出力（`%H\tHEAD@{<秒>}\t%gs`の行）。
	const reflogs = new Map<string, string>();
	const git = async (cwd: string, args: readonly string[]) => {
		const tree = treeOf(cwd);
		if (!tree) return undefined;
		const key = args.join(" ");
		if (key === "rev-parse --is-inside-work-tree") return "true";
		if (key === "rev-parse --show-toplevel") return tree;
		if (args[0] === "reflog") return reflogs.get(tree);
		if (key === "remote") return "origin";
		if (key === "remote get-url origin")
			return tree === worktree ? worktreeRemote : "git@github.com:Acme/Web.git";
		if (key === "symbolic-ref --quiet --short HEAD") return branches.get(tree);
		if (key === "rev-parse --verify --quiet HEAD") return "a".repeat(40);
		return undefined;
	};
	const sent: unknown[] = [];
	const { keychain, timeouts } = fakeKeychain({
		items: {
			[ingestKeyAccount(WORKSPACE)]: KEY,
			[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
		},
	});
	// 開始時に許可したsession。後続のhookは、端末の記録だけを読む。
	const home = tempDir("hf-codex-home-");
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
	// hookを動かさずに終わるtestでは、homeが消えた後に記録の書き込みが失敗する。失敗は`run`の`await`でだけ受ける。
	recorded.catch(() => {});
	const run = async (event: string, input: Record<string, unknown>) => {
		await recorded;
		return runCli(["hook", event], {
			homeDir: home,
			env: {
				HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
				HARNESSFORCE_ENDPOINT: ENDPOINT,
			},
			keychain,
			hookGit: git as never,
			hookTmpDir: tmp,
			...(managed ? { managedDir: managed } : {}),
			readStdin: async () =>
				Buffer.from(
					JSON.stringify({ session_id: "sess-1", cwd: root, ...input }),
				),
			fetch: async (url, init) => {
				sent.push({
					url: String(url),
					authorization: ((init?.headers ?? {}) as Record<string, string>)
						.authorization,
					body: JSON.parse(String(init?.body)),
				});
				return new Response(null, { status: statusOf() });
			},
		});
	};
	// keychainのwithTimeoutの呼び出し回数。利用者用のkeyの送信先の解決は、これを経てkeychainを読む。
	const keychainWithTimeoutCalls = () => timeouts.length;
	return { root, worktree, run, sent, keychainWithTimeoutCalls, home, reflogs };
}

describe("harnessforce hook post-tool-use and stop", () => {
	// session-scope.md「端末での保留」: 送らないと決めたsessionの`Stop`でも、保留に判定を当て直す。
	it("applies the decision again to the holds at the end of a turn of a session it does not send", async () => {
		const s = codexSession(() => 202, undefined, false);
		const key = { agent: "codex", sessionId: "sess-1" } as const;
		await holdSessionStart(
			s.home,
			key,
			{
				result: "not_assigned",
				workspaceId: undefined,
				project: undefined,
				repository: OTHER,
			},
			Date.now(),
		);
		// 別のWorkspaceが割り当てたが、この端末はそのProjectへ同意していない。
		writeAllowCopy(s.home, "ws2", [{ repository: OTHER, project_id: "p2" }]);
		await s.run("stop", { hook_event_name: "Stop" });
		expect((await readSessionAttribution(s.home, key))?.held).toEqual([
			expect.objectContaining({ repository: OTHER, reason: "not_consented" }),
		]);
	});

	it("sends the branch of the worktree a patch edited at the end of the turn", async () => {
		const s = codexSession();
		const patch = [
			"*** Begin Patch",
			`*** Update File: ${join(s.worktree, "src/a.ts")}`,
			"@@",
			"-secret body",
			"+other body",
			"*** End Patch",
		].join("\n");
		const edited = await s.run("post-tool-use", {
			hook_event_name: "PostToolUse",
			tool_name: "apply_patch",
			tool_input: { command: patch },
		});
		expect(edited).toEqual({ code: 0, out: "", err: "" });
		expect(s.sent).toEqual([]);

		const stopped = await s.run("stop", { hook_event_name: "Stop" });

		expect(stopped.code).toBe(0);
		expect(stopped.out).toBe("{}\n");
		expect(s.sent).toEqual([
			{
				url: `${ENDPOINT}/v1/sessions/locations`,
				authorization: `Bearer ${KEY}`,
				body: [
					{
						agent: "codex",
						agent_session_id: "sess-1",
						locations: [
							{ repository: "github.com/acme/web", branch: "eng-42-login" },
							{ repository: "github.com/acme/web", branch: "main" },
						],
					},
				],
			},
		]);
		expect(JSON.stringify(s.sent)).not.toContain("secret body");
		expect(JSON.stringify(s.sent)).not.toContain(s.root);
	});

	// correlation.md「Bashのcommandの先頭のpath」: Codexでは終了コードによらず観測する。commandの残りは送らない。
	it.skipIf(process.platform === "win32")(
		"sends the branch of the worktree a Bash command moved to first, even when it failed",
		async () => {
			const s = codexSession();
			const edited = await s.run("post-tool-use", {
				hook_event_name: "PostToolUse",
				tool_name: "Bash",
				tool_input: {
					command: `cd '${s.worktree}' && echo secret-body > a.ts`,
				},
				tool_response: { exit_code: 1 },
			});
			expect(edited).toEqual({ code: 0, out: "", err: "" });

			await s.run("stop", { hook_event_name: "Stop" });

			expect(s.sent).toEqual([
				{
					url: `${ENDPOINT}/v1/sessions/locations`,
					authorization: `Bearer ${KEY}`,
					body: [
						{
							agent: "codex",
							agent_session_id: "sess-1",
							locations: [
								{ repository: "github.com/acme/web", branch: "eng-42-login" },
								{ repository: "github.com/acme/web", branch: "main" },
							],
						},
					],
				},
			]);
			expect(JSON.stringify(s.sent)).not.toContain("secret-body");
		},
	);

	// correlation.md「sessionの作業位置」: Codexのcommandのworking directoryは`command`に現れず、入力の`cwd`に現れる。
	it("sends the branch of the working directory a Codex Bash command ran in", async () => {
		const s = codexSession();
		await s.run("post-tool-use", {
			hook_event_name: "PostToolUse",
			cwd: s.worktree,
			tool_name: "Bash",
			tool_input: { command: "git commit -m secret-body" },
			tool_response: { exit_code: 0 },
		});

		await s.run("stop", { hook_event_name: "Stop" });

		expect(s.sent).toEqual([
			{
				url: `${ENDPOINT}/v1/sessions/locations`,
				authorization: `Bearer ${KEY}`,
				body: [
					{
						agent: "codex",
						agent_session_id: "sess-1",
						locations: [
							{ repository: "github.com/acme/web", branch: "eng-42-login" },
							{ repository: "github.com/acme/web", branch: "main" },
						],
					},
				],
			},
		]);
		expect(JSON.stringify(s.sent)).not.toContain("secret-body");
		expect(JSON.stringify(s.sent)).not.toContain(s.worktree);
	});

	it("does not send again while the pairs stay the same", async () => {
		const s = codexSession();
		await s.run("stop", {});
		await s.run("stop", {});
		expect(s.sent).toHaveLength(1);
	});

	it("does not read the keychain in a turn whose pairs did not change", async () => {
		const s = codexSession();
		await s.run("stop", {});
		await s.run("stop", {});
		expect(s.sent).toHaveLength(1);
		expect(s.keychainWithTimeoutCalls()).toBe(1);
	});

	it("stops sending for the session after a 401", async () => {
		const s = codexSession(() => 401);
		const first = await s.run("stop", {});
		await s.run("stop", { cwd: s.worktree });
		expect(s.sent).toHaveLength(1);
		expect(first.err).toContain(
			"harnessforce: session location failed (unauthorized)",
		);
	});

	it("writes the failure to stderr and sends again at the next turn", async () => {
		let status = 503;
		const s = codexSession(() => status);
		const failed = await s.run("stop", {});
		status = 202;
		await s.run("stop", {});
		await s.run("stop", {});
		expect(failed.err).toContain(
			"harnessforce: session location failed (HTTP 503)",
		);
		expect(s.sent).toHaveLength(2);
	});

	// correlation.md「Codexのhook」: 送信先とkeyはsession-startと同じく、managed settingsのfileのWorkspace用のkeyを先に選ぶ。
	it("sends with the Workspace key of the managed settings file to that file's endpoint without reading the keychain", async () => {
		const s = codexSession(
			() => 202,
			managedDir({
				env: {
					HARNESSFORCE_INGEST_KEY: "hf_ik_workspacekeyvalue",
					HARNESSFORCE_ENDPOINT: "https://managed.example.test/org",
				},
			}),
		);
		await s.run("stop", {});
		expect(s.keychainWithTimeoutCalls()).toBe(0);
		expect(s.sent).toMatchObject([
			{
				url: "https://managed.example.test/org/v1/sessions/locations",
				authorization: "Bearer hf_ik_workspacekeyvalue",
			},
		]);
	});

	it("sends nothing when the managed settings file has the Workspace key but no endpoint", async () => {
		const s = codexSession(
			() => 202,
			managedDir({
				env: { HARNESSFORCE_INGEST_KEY: "hf_ik_workspacekeyvalue" },
			}),
		);
		const edited = await s.run("post-tool-use", {
			hook_event_name: "PostToolUse",
			tool_name: "apply_patch",
			tool_input: {
				command: [
					"*** Begin Patch",
					`*** Update File: ${join(s.worktree, "src/a.ts")}`,
					"@@",
					"-a",
					"+b",
					"*** End Patch",
				].join("\n"),
			},
		});
		const stopped = await s.run("stop", {});
		expect(edited.code).toBe(0);
		expect(stopped).toMatchObject({ code: 0, out: "{}\n" });
		expect(s.sent).toEqual([]);
		expect(s.keychainWithTimeoutCalls()).toBe(0);
	});

	it("prints the empty object at Stop even for an input it cannot read", async () => {
		const s = codexSession();
		const result = await runCli(["hook", "stop"], {
			readStdin: async () => Buffer.from("not json"),
		});
		expect(result).toEqual({ code: 0, out: "{}\n", err: "" });
		expect(s.sent).toEqual([]);
	});

	// client-collection-control.md「hookの送信」: 作業位置は、開始時に許可したsessionの、許可したrepositoryの分だけ送る。
	// session-scope.md M16: 端末に帰属先の記録が無いsession（別の端末で始めた、記録を消した）は、作業した場所から帰属先を決め、
	// そのrepositoryで登録してから作業位置を送る。
	it("registers a session without a recorded decision where it works, then sends its work", async () => {
		const s = codexSession(() => 202, undefined, false);
		await s.run("stop", {});
		await s.run("stop", {});
		expect(s.sent).toMatchObject([
			{
				url: `${ENDPOINT}/v1/sessions`,
				body: [
					{
						agent: "codex",
						agent_session_id: "sess-1",
						repository: "github.com/acme/web",
						branch: "main",
						source: "hook",
					},
				],
			},
			{
				url: `${ENDPOINT}/v1/sessions/locations`,
				body: [
					{
						locations: [{ repository: "github.com/acme/web", branch: "main" }],
					},
				],
			},
		]);
		expect(
			(s.sent[0] as { body: Record<string, unknown>[] }).body[0],
		).not.toHaveProperty("send_configuration");
	});

	it("leaves out the working tree of a repository that is not assigned", async () => {
		const s = codexSession(
			() => 202,
			undefined,
			true,
			"git@github.com:acme/other.git",
		);
		await s.run("post-tool-use", {
			hook_event_name: "PostToolUse",
			tool_name: "apply_patch",
			tool_input: {
				command: [
					"*** Begin Patch",
					`*** Update File: ${join(s.worktree, "src/a.ts")}`,
					"*** End Patch",
				].join("\n"),
			},
		});
		await s.run("stop", { hook_event_name: "Stop" });
		await s.run("stop", { hook_event_name: "Stop" });
		expect(s.sent).toMatchObject([
			{
				body: [
					{
						locations: [{ repository: "github.com/acme/web", branch: "main" }],
					},
				],
			},
		]);
	});
});
