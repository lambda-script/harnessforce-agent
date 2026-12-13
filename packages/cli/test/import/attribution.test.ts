import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createLocator } from "../../src/import/attribution.js";
import { createImportGit } from "../../src/import/repository.js";
import { writeAllowCopy } from "../support/allow.js";
import {
	initializedHome,
	initializedKeychain,
	runImport,
	startImportServer,
} from "./harness.js";

// testのcommitのidentity。git configへ書かず、環境変数で渡す。
const GIT_ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.test",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.test",
};
const git = (dir: string, ...args: string[]) =>
	execFileSync("git", ["-C", dir, ...args], {
		env: GIT_ENV,
		encoding: "utf8",
	}).trim();

// remoteを持ち、mainに1つのcommitを持つrepository。
function repository(remote: string) {
	const dir = tempDir("hf-attr-");
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
	git(dir, "remote", "add", "origin", remote);
	git(dir, "commit", "-q", "--allow-empty", "-m", "first");
	const sha = git(dir, "rev-parse", "HEAD");
	return { dir, sha, short: sha.slice(0, 7) };
}

const importGit = () =>
	createImportGit(process.platform, process.env, process.cwd());

describe("createLocator", () => {
	it("finds the repository of a worktree outside the starting cwd", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const outside = join(tempDir("hf-outside-"), "eng-7");
		git(web.dir, "worktree", "add", "-q", "-b", "eng-7", outside);
		const { locate } = createLocator(importGit());
		expect((await locate(outside))?.repository).toBe("github.com/acme/web");
	});

	// claude-code.md「消したworktree」: `.worktrees/`の下の消したworktreeの行は、親のcheckoutのrepositoryとする。
	it("finds the parent checkout of a deleted worktree, and nothing outside git", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const deleted = join(web.dir, ".worktrees", "eng-8");
		git(web.dir, "worktree", "add", "-q", "-b", "eng-8", deleted);
		git(web.dir, "worktree", "remove", "--force", deleted);
		const plain = join(tempDir("hf-plain-"), "gone");
		const { locate } = createLocator(importGit());
		expect((await locate(deleted))?.repository).toBe("github.com/acme/web");
		expect(await locate(plain)).toBeUndefined();
	});

	it("resolves a short SHA to the full one in the repository, and nothing it does not hold", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const { resolveSha } = createLocator(importGit());
		expect(await resolveSha(web.dir, web.short)).toBe(web.sha);
		expect(await resolveSha(web.dir, "0000000")).toBeUndefined();
	});
});

const row = (value: Record<string, unknown>) =>
	`${JSON.stringify({ sessionId: "s1", version: "2.1.345", ...value })}\n`;

type Step = { cwd: string; branch?: string; commit?: string };

// 開始時点のcwdから、stepsのcwdへ移って作業したsession。commitはR1で記録したBashの結果の形で残す。
function session(startCwd: string, steps: readonly Step[]): string {
	let minute = 0;
	const at = () => `2026-09-20T00:${String(minute++).padStart(2, "0")}:00.000Z`;
	let text = row({
		type: "user",
		cwd: startCwd,
		timestamp: at(),
		promptId: "prompt-1",
		message: { role: "user", content: "SECRET-PROMPT" },
	});
	steps.forEach((step, i) => {
		const id = `toolu_${i}`;
		const branch = step.branch ? { gitBranch: step.branch } : {};
		text += row({
			type: "assistant",
			cwd: step.cwd,
			...branch,
			timestamp: at(),
			message: {
				id: `msg_${i}`,
				model: "claude-opus-5-5",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id,
						name: "Bash",
						input: { command: "SECRET-COMMAND" },
					},
				],
				usage: { input_tokens: 10, output_tokens: 2 },
			},
		});
		const output = step.commit
			? `[${step.branch ?? "detached HEAD"} ${step.commit}] SECRET-SUBJECT\n 1 file changed`
			: "SECRET-OUTPUT";
		text += row({
			type: "user",
			cwd: step.cwd,
			...branch,
			timestamp: at(),
			toolUseResult: { stdout: output, stderr: "" },
			message: {
				role: "user",
				content: [
					{
						tool_use_id: id,
						type: "tool_result",
						content: output,
						is_error: false,
					},
				],
			},
		});
	});
	return text;
}

type Assigned = Record<string, readonly string[]>;

async function setupWorkspaces(assigned: Assigned, transcript: string) {
	let current = assigned;
	const hf = await startImportServer({
		repositories: (_cursor, accessToken) => {
			const workspaceId = accessToken.replace(/^hf_at_(ws\d)_.*$/, "$1");
			return {
				status: 200,
				body: {
					items: (current[workspaceId] ?? []).map((repository) => ({
						repository,
						project_id: `p-${workspaceId}`,
						project_key: workspaceId.toUpperCase(),
					})),
					next_cursor: null,
				},
			};
		},
	});
	const home = initializedHome(
		{
			HARNESSFORCE_URL: hf.appUrl,
			HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
			HARNESSFORCE_WORKSPACE_ID: "ws1",
		},
		{ s1: transcript },
	);
	// 両方のWorkspaceへloginした端末。loginが書いた許可の写しを両方に持つ。
	writeAllowCopy(home.home, "ws2", []);
	const keychain = initializedKeychain(hf.origin, ["ws1", "ws2"]);
	const run = (env: Record<string, string> = {}) =>
		runImport({
			homeDir: home.home,
			keychain: keychain.keychain,
			importGit: importGit(),
			env,
		});
	const sentTo = (workspaceId: string) =>
		hf.requests.filter(
			(r) =>
				r.path.startsWith("POST /ingest/") &&
				r.headers.authorization === `Bearer hf_ik_${workspaceId}_user`,
		);
	const assign = (next: Assigned) => {
		current = next;
	};
	return { hf, run, sentTo, assign };
}

const WEB = "github.com/acme/web";
const API = "github.com/acme/api";

describe("harnessforce import attribution", () => {
	// M7: gitの外で始め、割り当てのあるrepositoryへ移ってcommitしたsession。
	it("attributes a session started outside git to the first repository it worked in", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const start = tempDir("hf-start-");
		const t = await setupWorkspaces(
			{ ws1: [WEB] },
			session(start, [{ cwd: web.dir, branch: "main", commit: web.short }]),
		);
		expect((await t.run()).code).toBe(0);
		const [imported, locations] = t.sentTo("ws1");
		expect(imported?.path).toBe("POST /ingest/v1/imports/sessions");
		expect(imported?.body).toEqual([
			expect.objectContaining({
				agent_session_id: "s1",
				repository: WEB,
				branch: "main",
				started_at: "2026-09-20T00:00:00.000Z",
			}),
		]);
		expect(locations?.body).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s1",
				locations: [{ repository: WEB, branch: "main" }],
				commits: [
					{
						repository: WEB,
						sha: web.sha,
						observed_at: "2026-09-20T00:02:00.000Z",
					},
				],
			},
		]);
		expect(t.sentTo("ws2")).toEqual([]);
		expect(JSON.stringify(t.hf.requests)).not.toContain("SECRET");
	});

	// 作業だけを送ったWorkspaceは、取り込みが0件でも割り当て済みのrepositoryで作業を受けている。割り当てを促す案内を出さない。
	it("does not ask to assign repositories in a workspace that received work but no cost", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const api = repository("git@github.com:Acme/Api.git");
		const other = repository("git@github.com:Acme/Other.git");
		const t = await setupWorkspaces(
			{ ws1: [WEB], ws2: [API] },
			session(web.dir, [
				{ cwd: api.dir, branch: "api-2", commit: api.short },
				{ cwd: other.dir, branch: "main", commit: other.short },
			]),
		);
		const result = await t.run();
		expect(result).toMatchObject({ code: 0, err: "" });
		expect(result.out).toContain(
			"Workspace ws2:\n" +
				"Sessions imported: 0\n" +
				"Repositories:\n" +
				`  ${API}: workspace ws2, project WS2: work linked, cost counted under another repository 1\n` +
				"  github.com/acme/other: not sent: not assigned to a project 1\n",
		);
		expect(result.out).not.toContain("assign it to a project");
	});

	// M19: 開始時点のrepositoryはws1、途中で移ったrepositoryはws2が割り当てている。
	it("sends the cost to the attributed workspace and a registration with the evidence to the other", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const api = repository("git@github.com:Acme/Api.git");
		const t = await setupWorkspaces(
			{ ws1: [WEB], ws2: [API] },
			session(web.dir, [
				{ cwd: web.dir, branch: "eng-1" },
				{ cwd: api.dir, branch: "api-2", commit: api.short },
			]),
		);
		const result = await t.run();
		expect(result).toMatchObject({ code: 0, err: "" });
		expect(result.out).toBe(
			"Workspace ws1:\n" +
				"Sessions imported: 1\n" +
				"Repositories:\n" +
				`  ${WEB}: workspace ws1, project WS1: imported 1\n` +
				"Workspace ws2:\n" +
				"Sessions imported: 0\n" +
				"Repositories:\n" +
				`  ${API}: workspace ws2, project WS2: work linked, cost counted under another repository 1\n`,
		);
		// 帰属先では、登録のbranchだけで作業しcommitも無いため、作業位置の要素を送らない。
		const ws1 = t.sentTo("ws1");
		expect(ws1.map((r) => r.path)).toEqual([
			"POST /ingest/v1/imports/sessions",
		]);
		expect(ws1[0]?.body).toEqual([
			expect.objectContaining({ repository: WEB, branch: "eng-1" }),
		]);
		const ws2 = t.sentTo("ws2");
		expect(ws2.map((r) => r.path)).toEqual([
			"POST /ingest/v1/sessions",
			"POST /ingest/v1/sessions/locations",
		]);
		expect(ws2[0]?.body).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s1",
				source: "import",
				repository: API,
				branch: "api-2",
				started_at: "2026-09-20T00:00:00.000Z",
			},
		]);
		expect(ws2[1]?.body).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s1",
				locations: [{ repository: API, branch: "api-2" }],
				commits: [
					{
						repository: API,
						sha: api.sha,
						observed_at: "2026-09-20T00:04:00.000Z",
					},
				],
			},
		]);
		// 費用もmodelも、もう一方のWorkspaceのrepositoryの名前も、別のWorkspaceへ渡さない。
		expect(JSON.stringify(ws1)).not.toContain(API);
		expect(JSON.stringify(ws2)).not.toContain(WEB);
		expect(JSON.stringify(ws2)).not.toContain("tokens");
	});

	// M30: 2つのWorkspaceが割り当てていて紐付けの無いrepositoryだけで作業したsession。
	it("sends nothing of a session only in a repository two workspaces assigned, and counts it", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const t = await setupWorkspaces(
			{ ws1: [WEB], ws2: [WEB] },
			session(web.dir, [{ cwd: web.dir, branch: "main", commit: web.short }]),
		);
		const result = await t.run();
		expect(result.code).toBe(0);
		expect(t.sentTo("ws1")).toEqual([]);
		expect(t.sentTo("ws2")).toEqual([]);
		const each =
			"Sessions imported: 0\n" +
			"Sessions not imported: only in repositories that are not sent 1\n" +
			"Repositories:\n" +
			`  ${WEB}: not sent: assigned by more than one workspace and not linked 1\n`;
		expect(result.out).toBe(`Workspace ws1:\n${each}Workspace ws2:\n${each}`);
	});

	// M31: Projectに割り当てていないrepositoryで作業したsessionは送らず、割り当てた後のimportで送る。
	it("sends a session of an unassigned repository after the repository is assigned", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const t = await setupWorkspaces(
			{ ws1: [] },
			session(web.dir, [{ cwd: web.dir, branch: "main", commit: web.short }]),
		);
		const before = await t.run();
		expect(before.out).toContain(
			`  ${WEB}: not sent: not assigned to a project 1\n`,
		);
		expect(t.sentTo("ws1")).toEqual([]);
		t.assign({ ws1: [WEB] });
		const after = await t.run();
		expect(after.out).toContain(
			`  ${WEB}: workspace ws1, project WS1: imported 1\n`,
		);
		expect(t.sentTo("ws1").map((r) => r.path)).toEqual([
			"POST /ingest/v1/imports/sessions",
			"POST /ingest/v1/sessions/locations",
		]);
	});

	// 開始時点のrepositoryが後から割り当てられ、帰属先が変わったsession。費用は2つのWorkspaceに数えない。
	it("keeps the cost in the workspace it was first sent to when the attribution changes later", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const api = repository("git@github.com:Acme/Api.git");
		const t = await setupWorkspaces(
			{ ws1: [], ws2: [API] },
			session(web.dir, [
				{ cwd: web.dir, branch: "eng-1" },
				{ cwd: api.dir, branch: "api-2", commit: api.short },
			]),
		);
		expect((await t.run()).code).toBe(0);
		expect(t.sentTo("ws2").map((r) => r.path)).toEqual([
			"POST /ingest/v1/imports/sessions",
			"POST /ingest/v1/sessions/locations",
		]);
		t.assign({ ws1: [WEB], ws2: [API] });
		const before = t.hf.requests.length;
		expect((await t.run()).code).toBe(0);
		const second = t.hf.requests.slice(before);
		const ws1 = second.filter(
			(r) => r.headers.authorization === "Bearer hf_ik_ws1_user",
		);
		// 新しい帰属先には、登録と作業の証拠だけを送る。
		expect(ws1.map((r) => r.path)).toEqual([
			"POST /ingest/v1/sessions",
			"POST /ingest/v1/sessions/locations",
		]);
		expect(
			second.filter((r) => r.path === "POST /ingest/v1/imports/sessions"),
		).toEqual([]);
		expect(JSON.stringify(ws1)).not.toContain("tokens");
	});

	it("shows the breakdown in Japanese where the locale is Japanese", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const api = repository("git@github.com:Acme/Api.git");
		const t = await setupWorkspaces(
			{ ws1: [WEB] },
			session(web.dir, [
				{ cwd: web.dir, branch: "main" },
				{ cwd: api.dir, branch: "api-2" },
			]),
		);
		expect((await t.run({ LANG: "ja_JP.UTF-8" })).out).toBe(
			"Workspace ws1:\n" +
				"取り込んだsession: 1\n" +
				"repositoryごとの内訳:\n" +
				`  ${API}: 送らない: Projectに割り当てていない 1\n` +
				`  ${WEB}: Workspace ws1、Project WS1: 取り込み 1\n` +
				"Workspace ws2:\n" +
				"取り込んだsession: 0\n" +
				"Projectに割り当てたGitHubのrepositoryがありません。GitHub Appを接続し、HarnessforceでrepositoryをProjectに割り当ててから、`harnessforce import`でsessionを取り込んでください\n" +
				"repositoryごとの内訳:\n" +
				`  ${API}: 送らない: Projectに割り当てていない 1\n`,
		);
	});
});

// 開始時点のcwdを消したworktreeの行を持つsession（M8）は、親のcheckoutのrepositoryで送る。
describe("harnessforce import of a deleted worktree", () => {
	it("attributes the rows of a deleted worktree to the parent checkout", async () => {
		const web = repository("git@github.com:Acme/Web.git");
		const deleted = join(web.dir, ".worktrees", "eng-8");
		git(web.dir, "worktree", "add", "-q", "-b", "eng-8", deleted);
		git(deleted, "commit", "-q", "--allow-empty", "-m", "work");
		const sha = git(deleted, "rev-parse", "HEAD");
		git(web.dir, "worktree", "remove", "--force", deleted);
		mkdirSync(join(web.dir, ".worktrees"), { recursive: true });
		const t = await setupWorkspaces(
			{ ws1: [WEB] },
			session(deleted, [
				{ cwd: deleted, branch: "eng-8", commit: sha.slice(0, 7) },
			]),
		);
		expect((await t.run()).code).toBe(0);
		const [imported, locations] = t.sentTo("ws1");
		expect(imported?.body).toEqual([
			expect.objectContaining({ repository: WEB }),
		]);
		expect(locations?.body).toEqual([
			expect.objectContaining({
				commits: [expect.objectContaining({ repository: WEB, sha })],
			}),
		]);
	});
});
