import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storedToken } from "@harnessforce/test-support/api-token";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { readSessionAttribution } from "../../src/allow/attribution.js";
import { writeSessionDecision } from "../../src/allow/records.js";
import type { CliDeps } from "../../src/main.js";
import {
	issueBody,
	type Reply,
	startReadApi,
	TOKEN_EXPIRY,
} from "../run/read-api.js";
import { allowRepositories, fakeGit } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// client-collection-control.md「CLIで記録する」: record-sessionのskillと道案内が起動する`harnessforce session`。

const WEB = "github.com/acme/web";
const DIRS = {
	"/work/web": "git@github.com:acme/web.git",
	"/work/other": "git@github.com:acme/other.git",
};
const SESSION_ID = "01990000-0000-7000-8000-000000000005";
const AGENT_SESSION_ID = "3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d";
const ENG_ISSUE = (id: string): Reply => ({
	status: 200,
	body: { ...issueBody(id), project: { key: "ENG", name: "Eng" } },
});

type ApiOptions = Parameters<typeof startReadApi>[0];

// sessionを、そのWorkspaceとProjectのrepositoryで始めて送ったことを記録する（帰属先）。
const countedIn = (
	home: string,
	agent: "claude_code" | "codex",
	workspaceId: string,
	project: { id: string; key: string },
) =>
	writeSessionDecision(
		home,
		agent,
		AGENT_SESSION_ID,
		{
			result: "send",
			workspaceId,
			project,
			repository: "github.com/acme/elsewhere",
		},
		Date.now(),
	);

async function setup(options: ApiOptions = {}, deps: Partial<CliDeps> = {}) {
	const api = await startReadApi({ issue: ENG_ISSUE, ...options });
	const home = tempDir("hf-session-home-");
	allowRepositories(home, "ws1", [
		{ repository: WEB, project_id: "p1", project_key: "ENG" },
	]);
	const run = (argv: string[], cwd = "/work/web") =>
		runCli(["session", ...argv], {
			env: { HARNESSFORCE_URL: api.base },
			git: fakeGit(DIRS) as never,
			hookGit: fakeGit(DIRS) as never,
			homeDir: home,
			cwd,
			keychain: fakeKeychain({
				items: {
					"ws1:api-token": storedToken("ws1", "token", TOKEN_EXPIRY),
					"ws1:url-origin": new URL(api.base).origin,
				},
			}).keychain,
			...deps,
		});
	const posts = () =>
		api.requests
			.filter((r) => r.method === "POST" && r.url.includes("/api/v1/"))
			.map((r) => ({ url: r.url, body: r.body }));
	return { api, run, posts, home };
}

const startArgs = (issue = "ENG-42", agentSessionId = AGENT_SESSION_ID) => [
	"start",
	"--issue",
	issue,
	"--agent",
	"claude_code",
	"--agent-session-id",
	agentSessionId,
	"--json",
];

const registered: ApiOptions = {
	post: (path) =>
		path === "/sessions"
			? { status: 201, body: { session_id: SESSION_ID } }
			: {
					status: 200,
					body: {
						session_id: SESSION_ID,
						completed_at: "2026-12-09T01:00:00.000Z",
					},
				},
};

describe("harnessforce session start", () => {
	// agent-coverage.md「Grok Build」: 端末の選択はClaude Codeのものを使い、記録する値は`grok_build`にする。
	it("records a Grok Build session as grok_build", async () => {
		const { run, posts } = await setup(registered);
		const result = await run([
			"start",
			"--issue",
			"ENG-42",
			"--agent",
			"grok_build",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"--json",
		]);
		expect(result.code).toBe(0);
		expect(posts()).toEqual([
			{
				url: "/api/v1/sessions",
				body: {
					issue_identifier: "ENG-42",
					agent: "grok_build",
					agent_session_id: AGENT_SESSION_ID,
				},
			},
		]);
	});

	// agent-coverage.md「Antigravity」: 端末の選択はClaude Codeのものを使い、記録する値は`antigravity`にする。
	it("records an Antigravity session as antigravity", async () => {
		const { run, posts } = await setup(registered);
		const result = await run([
			"start",
			"--issue",
			"ENG-42",
			"--agent",
			"antigravity",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"--json",
		]);
		expect(result.code).toBe(0);
		expect(posts()).toEqual([
			{
				url: "/api/v1/sessions",
				body: {
					issue_identifier: "ENG-42",
					agent: "antigravity",
					agent_session_id: AGENT_SESSION_ID,
				},
			},
		]);
	});

	it("registers the session with the Issue, the agent and its session ID, and nothing else", async () => {
		const { run, posts } = await setup(registered);
		const result = await run(startArgs());
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toEqual({
			result: "started",
			session_id: SESSION_ID,
			issue: "ENG-42",
		});
		expect(posts()).toEqual([
			{
				url: "/api/v1/sessions",
				body: {
					issue_identifier: "ENG-42",
					agent: "claude_code",
					agent_session_id: AGENT_SESSION_ID,
				},
			},
		]);
	});

	it("tells the agent the command that completes the Session", async () => {
		const { run } = await setup(registered);
		const args = startArgs().filter((arg) => arg !== "--json");
		expect((await run(args)).out).toBe(
			`Linked this session to Issue ENG-42 (Session ${SESSION_ID}).\nWhen the work ends, run \`harnessforce session complete --session-id ${SESSION_ID}\`\n`,
		);
	});

	// 判定と比べる関数は`check --issue`と同じ。送らないrepositoryでは、Issueも解決しない。
	it("records nothing from a repository this machine does not send", async () => {
		const { api, run } = await setup(registered);
		const result = await run(startArgs(), "/work/other");
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out)).toMatchObject({
			result: "not_assigned",
			next_command: "harnessforce link",
		});
		expect(api.requests).toEqual([]);
	});

	it("records nothing for an Issue of another Project", async () => {
		const { run, posts } = await setup({
			...registered,
			issue: (id) => ({
				status: 200,
				body: { ...issueBody(id), project: { key: "OPS", name: "Ops" } },
			}),
		});
		const result = await run(startArgs("OPS-1"));
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out).result).toBe("issue_project_mismatch");
		expect(posts()).toEqual([]);
	});

	// session-scope.md「Issueを名指す入口」: 帰属先と同じWorkspaceの別のProjectでは名指さず、別のWorkspaceでは止めない。
	it("answers outside_session_scope in another Project of the Workspace the session is counted in", async () => {
		const { run, posts, home } = await setup(registered);
		await countedIn(home, "claude_code", "ws1", { id: "p2", key: "OPS" });
		const result = await run(startArgs());
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out)).toMatchObject({
			result: "outside_session_scope",
		});
		expect(posts()).toEqual([]);
	});

	it("registers in the Workspace of the repository when the session is counted in another Workspace", async () => {
		const { run, posts, home } = await setup(registered);
		await countedIn(home, "claude_code", "ws2", { id: "p9", key: "ACME" });
		const result = await run(startArgs());
		expect(result.code).toBe(0);
		expect(posts()).toHaveLength(1);
	});

	it("registers in the Project the session is counted in", async () => {
		const { run, home } = await setup(registered);
		await countedIn(home, "claude_code", "ws1", { id: "p1", key: "ENG" });
		expect((await run(startArgs())).code).toBe(0);
	});

	it("counts a session that has no attribution yet in the repository it names the Issue from", async () => {
		const { run, home } = await setup(registered);
		expect((await run(startArgs())).code).toBe(0);
		expect(
			(
				await readSessionAttribution(home, {
					agent: "claude_code",
					sessionId: AGENT_SESSION_ID,
				})
			)?.attribution,
		).toEqual({
			workspaceId: "ws1",
			project: { id: "p1", key: "ENG" },
			repository: WEB,
		});
	});

	it("answers issue_not_found for an Issue the Workspace does not have", async () => {
		const { run, posts } = await setup({ ...registered, issue: undefined });
		const result = await run(startArgs("ENG-404"));
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out).result).toBe("issue_not_found");
		expect(posts()).toEqual([]);
	});

	// Red Flagsの「conflictの後に呼び直さない」を、skillを読めないagentでも守る。
	it.each([
		[409, "conflict"],
		[403, "forbidden"],
	])(
		"answers %s with %s and does not ask Harnessforce again in the same session",
		async (status, result) => {
			const { run, posts } = await setup({
				post: () => ({ status, body: { code: result, message: "" } }),
			});
			const first = await run(startArgs());
			expect(first.code).toBe(6);
			expect(JSON.parse(first.out).result).toBe(result);
			const again = await run(startArgs("ENG-43"));
			expect(JSON.parse(again.out).result).toBe(result);
			expect(posts()).toHaveLength(1);
			// 別のsessionは記録の対象が違う。
			await run(startArgs("ENG-42", "another-session"));
			expect(posts()).toHaveLength(2);
		},
	);

	// 応答の値は端末へ出し、agentが実行するcommandの文にも入るため、契約の形でなければ受け取らない。
	it("does not print a session_id that is not a UUID", async () => {
		const { run } = await setup({
			post: () => ({
				status: 201,
				body: { session_id: "x`; rm -rf ~`" },
			}),
		});
		const result = await run(startArgs());
		expect(result.code).toBe(1);
		expect(result.out).toBe("");
	});

	it("says how to log in when this machine has no API token", async () => {
		const { run } = await setup(registered, {
			keychain: fakeKeychain({ items: {} }).keychain,
		});
		const result = await run(startArgs());
		expect(result.code).toBe(1);
		expect(result.err).toContain("harnessforce login");
	});

	// 組織が配ったWorkspace用のkeyの端末は、この仕様の判定の対象外で、CLIのApiTokenも持たない。
	it("answers organization_managed on a machine with a distributed Workspace key", async () => {
		const managedDir = tempDir("hf-session-managed-");
		writeFileSync(
			join(managedDir, "managed-settings.json"),
			JSON.stringify({ env: { HARNESSFORCE_INGEST_KEY: "hf_ik_org" } }),
		);
		const { api, run } = await setup(registered, { managedDir });
		for (const args of [
			startArgs(),
			["candidates", "--agent-session-id", AGENT_SESSION_ID, "login", "--json"],
			["complete", "--session-id", SESSION_ID, "--json"],
		]) {
			const result = await run(args);
			expect(result.code).toBe(6);
			expect(JSON.parse(result.out).result).toBe("organization_managed");
		}
		expect(api.requests).toEqual([]);
	});
});

describe("harnessforce session candidates", () => {
	// 既定の更新日時は語の順と同じ並びになる古い値。`updated`で個別に新しくする。
	const listed = (
		byWord: Record<string, string[]>,
		seen: URLSearchParams[] = [],
		updated: Record<string, string> = {},
	): ApiOptions => ({
		list: (_query, params) => {
			seen.push(params);
			const word = (params.get("q") ?? "").split(" ").at(-1) ?? "";
			return {
				status: 200,
				body: {
					items: (byWord[word] ?? []).map((identifier) => ({
						id: SESSION_ID,
						...issueBody(identifier),
						updated_at: updated[identifier] ?? "2026-12-01T00:00:00.000Z",
					})),
					next_cursor: null,
				},
			};
		},
	});

	it("searches the open Issues of the repository's Project per word and returns up to 5 without duplicates, most recently updated first", async () => {
		const seen: URLSearchParams[] = [];
		const { run } = await setup(
			listed(
				{
					login: ["ENG-1", "ENG-2", "ENG-3"],
					timeout: ["ENG-2", "ENG-4", "ENG-5", "ENG-6"],
				},
				seen,
				{
					"ENG-6": "2026-12-08T00:00:00.000Z",
					"ENG-5": "2026-12-07T00:00:00.000Z",
					"ENG-2": "2026-12-06T00:00:00.000Z",
					"ENG-4": "2026-12-05T00:00:00.000Z",
				},
			),
		);
		const result = await run([
			"candidates",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"login",
			"timeout",
			"--json",
		]);
		expect(result.code).toBe(0);
		expect(
			JSON.parse(result.out).candidates.map(
				(c: { identifier: string }) => c.identifier,
			),
		).toEqual(["ENG-6", "ENG-5", "ENG-2", "ENG-4", "ENG-1"]);
		expect(seen.map((params) => Object.fromEntries(params))).toEqual([
			{
				project: "ENG",
				q: "-status:resolved,not_planned login",
				sort: "updated",
			},
			{
				project: "ENG",
				q: "-status:resolved,not_planned timeout",
				sort: "updated",
			},
		]);
	});

	it("does not search in another Project of the Workspace the session is counted in, whichever agent started it", async () => {
		const seen: URLSearchParams[] = [];
		const { run, home } = await setup(listed({ login: ["ENG-1"] }, seen));
		await countedIn(home, "codex", "ws1", { id: "p2", key: "OPS" });
		const result = await run([
			"candidates",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"login",
			"--json",
		]);
		expect(JSON.parse(result.out)).toMatchObject({
			result: "outside_session_scope",
		});
		expect(seen).toEqual([]);
	});

	it("tells the agent to ask once and the command to run after the user chooses", async () => {
		const { run } = await setup(listed({ login: ["ENG-1"] }));
		const result = await run([
			"candidates",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"login",
		]);
		expect(result.out).toBe(
			[
				"Open Issues that may match this work:",
				"  ENG-1  Title of ENG-1",
				`Ask the user once in this session whether to link the work to an existing Issue. If they choose one, run \`harnessforce session start --issue <identifier> --agent <claude_code|codex> --agent-session-id ${AGENT_SESSION_ID}\``,
				"",
			].join("\n"),
		);
	});

	it("answers already_asked to the second call in the same session", async () => {
		const { run, api } = await setup(listed({ login: ["ENG-1"] }));
		const args = [
			"candidates",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"login",
			"--json",
		];
		await run(args);
		const searches = api.requests.length;
		const again = await run(args);
		expect(again.code).toBe(6);
		expect(JSON.parse(again.out).result).toBe("already_asked");
		expect(api.requests).toHaveLength(searches);
	});

	// 0件では利用者に聞く対象が無い。示していないので、別の語で探し直せる。
	it("does not ask, and lets the agent search again, when no Issue matched", async () => {
		const { run, api } = await setup(listed({}));
		const args = [
			"candidates",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"login",
		];
		const first = await run(args);
		expect(first.code).toBe(0);
		expect(first.out).toBe(
			"No open Issue matched these words. Continue the work without linking it, or search again with other words.\n",
		);
		const searches = api.requests.length;
		expect((await run(args)).code).toBe(0);
		expect(api.requests.length).toBeGreaterThan(searches);
	});

	it.each([
		[["login", "status:open"]],
		[["-login"]],
		[["login", "OR"]],
		[['"login']],
		[["a", "b", "c", "d"]],
		[[]],
	])("refuses the words %j", async (words) => {
		const result = await runCli([
			"session",
			"candidates",
			"--agent-session-id",
			AGENT_SESSION_ID,
			...words,
		]);
		expect(result.code).toBe(2);
	});
});

describe("harnessforce session complete", () => {
	it("records the completion of the Session", async () => {
		const { run, posts } = await setup(registered);
		const result = await run([
			"complete",
			"--session-id",
			SESSION_ID,
			"--json",
		]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toEqual({
			result: "completed",
			session_id: SESSION_ID,
			completed_at: "2026-12-09T01:00:00.000Z",
		});
		expect(posts()).toEqual([
			{ url: `/api/v1/sessions/${SESSION_ID}/complete`, body: {} },
		]);
	});

	it("answers conflict for a Session another user recorded", async () => {
		const { run } = await setup({
			post: () => ({ status: 409, body: { code: "conflict", message: "" } }),
		});
		const result = await run([
			"complete",
			"--session-id",
			SESSION_ID,
			"--json",
		]);
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out).result).toBe("conflict");
	});

	// 作業の途中でcwdが送らないrepositoryへ移っても、登録を送ったWorkspaceへ完了を送る。
	it("completes in the Workspace that start recorded the Session in, wherever it runs", async () => {
		const { run, posts } = await setup(registered);
		await run(startArgs());
		const result = await run(
			["complete", "--session-id", SESSION_ID, "--json"],
			"/work/other",
		);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out).result).toBe("completed");
		expect(posts()).toHaveLength(2);
	});

	it("decides by the directory for a Session this machine did not register", async () => {
		const { run, posts } = await setup(registered);
		const result = await run(
			["complete", "--session-id", SESSION_ID, "--json"],
			"/work/other",
		);
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out).result).toBe("not_assigned");
		expect(posts()).toEqual([]);
	});

	it("refuses a session ID that is not a Session's", async () =>
		expect(
			(await runCli(["session", "complete", "--session-id", "s-1"])).code,
		).toBe(2));
});

describe("harnessforce session records", () => {
	it("removes the records older than 30 days", async () => {
		const { run, home } = await setup(registered);
		const dir = join(home, ".harnessforce", "sessions");
		mkdirSync(dir, { recursive: true });
		const old = join(dir, "old.json");
		writeFileSync(old, "{}");
		const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
		utimesSync(old, longAgo, longAgo);
		await run(startArgs());
		expect(existsSync(old)).toBe(false);
	});
});
