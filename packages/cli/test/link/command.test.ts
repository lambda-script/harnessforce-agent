import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storedToken } from "@harnessforce/test-support/api-token";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { holdSessionStart } from "../../src/allow/attribution.js";
import {
	LINK_POLL_MS,
	LINK_WAIT_LIMIT_MS,
	parseLinkArgs,
	projectKeyOf,
} from "../../src/link/command.js";
import type { CliDeps } from "../../src/main.js";
import { TOKEN_EXPIRY } from "../run/read-api.js";
import {
	fakeGit,
	mergeDeviceConfig,
	SELECTED,
	writeAllowCopy,
} from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import {
	type FakeProject,
	type FakeRepository,
	type Role,
	startLinkServer,
} from "./server.js";

// client-collection-control.md「repositoryの紐付け」「serverのAPI」「端末の紐付けが変わる時」: `harnessforce link`と、
// それが書く端末の記録を読む`check`と`status`。serverはS5の応答を模し、要求と応答を契約で検査する。

const WEB = "github.com/acme/web";
const UPSTREAM = "github.com/acme/app";
const FORK = "github.com/me/app";
const DIRS = {
	"/work/web": "git@github.com:acme/web.git",
	"/work/gitlab": "git@gitlab.com:acme/web.git",
};
// forkの`origin`と`upstream`を答えるgit。
const forkGit = async (cwd: string, args: readonly string[]) => {
	if (cwd !== "/work/fork") return fakeGit(DIRS)(cwd, args);
	if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree")
		return "true";
	if (args[0] === "rev-parse") return "a".repeat(40);
	if (args[0] === "remote" && args.length === 1) return "origin\nupstream";
	if (args[0] === "remote" && args.at(-1) === "origin")
		return "git@github.com:me/app.git";
	if (args[0] === "remote" && args.at(-1) === "upstream")
		return "git@github.com:acme/app.git";
	if (args[0] === "symbolic-ref") return "main";
	return undefined;
};

const ENG: FakeProject = { id: randomUUID(), key: "ENG", name: "Engineering" };
const OPS: FakeProject = { id: randomUUID(), key: "OPS", name: "Operations" };

const repo = (
	name: string,
	extra: Partial<FakeRepository> = {},
): FakeRepository => ({ id: randomUUID(), name, imported: true, ...extra });

type Server = Awaited<ReturnType<typeof startLinkServer>>;

// 端末: 構成を選び、両方のagentを対象にし、どのProjectにも同意していない。
function machine(
	workspaces: { id: string; server: Server }[],
	config: Record<string, unknown> = {},
) {
	const home = tempDir("hf-link-home-");
	mergeDeviceConfig(home, {
		...SELECTED,
		logged_in_workspaces: workspaces.map((w) => w.id),
		workspace_id: workspaces[0]?.id,
		include_projects: Object.fromEntries(workspaces.map((w) => [w.id, []])),
		...config,
	});
	const items: Record<string, string> = {};
	for (const { id, server } of workspaces) {
		items[`${id}:api-token`] = storedToken(id, "token", TOKEN_EXPIRY);
		items[`${id}:url-origin`] = server.base;
		items[`${id}:ingest-key`] = `hf_ik_${id}`;
		items[`${id}:ingest-origin`] = "https://ingest.example.test";
		writeAllowCopy(home, id, copyOf(server));
	}
	const { keychain } = fakeKeychain({ items });
	// sleepで進む時計。待つ間の上限を、実際に待たずに確かめる。
	let nowMs = Date.parse("2026-12-09T00:00:00.000Z");
	const clock = {
		now: () => new Date(nowMs),
		sleep: async (ms: number) => {
			nowMs += ms;
		},
	};
	const [first] = workspaces;
	const run = (argv: string[], deps: Partial<CliDeps> = {}) =>
		runCli(argv, {
			env: {
				HARNESSFORCE_URL: first?.server.base ?? "https://app.example.test",
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
			},
			git: forkGit as never,
			hookGit: forkGit as never,
			importGit: forkGit as never,
			homeDir: home,
			cwd: "/work/web",
			keychain,
			...clock,
			...deps,
		});
	const check = async (cwd = "/work/web") =>
		JSON.parse((await run(["check", "--json"], { cwd })).out) as {
			result: string;
			workspace: string | null;
			project: string | null;
		};
	const readConfig = () =>
		JSON.parse(
			readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
		) as {
			links: Record<string, Record<string, unknown>>;
			include_projects: unknown;
		};
	return { home, run, check, config: readConfig };
}

// serverの`GET /api/v1/repositories`と同じ写し。
const copyOf = ({ state }: Server) =>
	state.repositories.flatMap((r) => {
		const project = state.projects.find((p) => p.id === r.projectId);
		return r.imported && project
			? [
					{
						repository: r.name,
						project_id: project.id,
						project_key: project.key,
					},
				]
			: [];
	});

async function oneWorkspace(
	options: Parameters<typeof startLinkServer>[0] = {},
	config: Record<string, unknown> = {},
) {
	const server = await startLinkServer({ projects: [ENG, OPS], ...options });
	return { server, ...machine([{ id: "ws1", server }], config) };
}

const answers = (...values: string[]) => {
	const asked: string[] = [];
	return {
		asked,
		ask: async (question: string) => {
			asked.push(question);
			return values.shift();
		},
	};
};

describe("parseLinkArgs", () => {
	it("reads every option", () =>
		expect(
			parseLinkArgs([
				"--project",
				"ENG",
				"--workspace",
				"ws1",
				"--yes",
				"--create-project",
				"Web",
				"--repository",
				"acme/web",
			]),
		).toEqual({
			project: "ENG",
			workspace: "ws1",
			yes: true,
			createProject: "Web",
			repository: WEB,
			remove: false,
		}));

	it.each([
		[["--project"], '"--project" needs a value'],
		[
			["--project", "A", "--project", "B"],
			'"--project" was given more than once',
		],
		[["--yes", "--yes"], '"--yes" was given more than once'],
		[["--remove", "--project", "ENG"], '"--remove" does not take "--project"'],
		[["--create-project", " "], '"--create-project" needs a name'],
		[["web"], 'unexpected argument "web"'],
		[
			["--repository", "notaslug"],
			'"--repository" needs a GitHub repository as <owner>/<name>, not "notaslug"',
		],
		[
			["--repository", "gitlab.com/foo/bar"],
			'"--repository" needs a GitHub repository as <owner>/<name>, not "gitlab.com/foo/bar"',
		],
		[["--force"], 'unknown option "--force"'],
	])("refuses %j", (argv, error) =>
		expect(parseLinkArgs(argv)).toEqual({ error }),
	);

	it.each([[["--force"]], [["--repository", "notaslug"]]])(
		"answers bad arguments %j with the usage and exit code 2",
		async (argv) => {
			const result = await runCli(["link", ...argv]);
			expect(result.code).toBe(2);
			expect(result.err).toContain("harnessforce link: ");
			expect(result.err).toContain("Usage: harnessforce link");
		},
	);
});

describe("projectKeyOf", () => {
	it.each([
		["web", "WEB"],
		["Web app", "WEBAPP"],
		["2026 platform team", "PLATFORMTE"],
		["x", undefined],
		["日本語", undefined],
	])("makes a key from %s", (name, key) =>
		expect(projectKeyOf(name)).toBe(key),
	);
});

describe("harnessforce link: an assigned repository", () => {
	// session-scope.md「端末での保留」: 紐付けの後に保留へ判定を当て直し、保留から送った件数を示す。
	it("applies the decision again to the work held for the repository and says how much was sent", async () => {
		const { run, home } = await oneWorkspace({
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-1" },
			{
				result: "not_consented",
				workspaceId: "ws1",
				project: { id: ENG.id },
				repository: WEB,
			},
			Date.parse("2026-12-09T00:00:00.000Z"),
		);
		const result = await run(["link"]);
		expect(result.code).toBe(0);
		expect(result.out.split("\n").slice(-3)).toEqual([
			"Sent 0 items of work held on this machine for acme/web; 1 item still held",
			"Run `harnessforce import` to bring in work of acme/web whose records remain on this machine, including the cost of sessions sent from holds",
			"",
		]);
	});

	it("says how much held work was sent in Japanese where the locale is Japanese", async () => {
		const { server, run, home } = await oneWorkspace({
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		await holdSessionStart(
			home,
			{ agent: "claude_code", sessionId: "s-1" },
			{
				result: "not_consented",
				workspaceId: "ws1",
				project: { id: ENG.id },
				repository: WEB,
			},
			Date.parse("2026-12-09T00:00:00.000Z"),
		);
		const result = await run(["link"], {
			env: {
				HARNESSFORCE_URL: server.base,
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
				LANG: "ja_JP.UTF-8",
			},
		});
		expect(result.code).toBe(0);
		expect(result.out.split("\n").slice(-3)).toEqual([
			"この端末で保留していたacme/webの作業を0件送りました。1件はまだ保留しています",
			"`harnessforce import`を実行すると、記録が端末に残る期間のacme/webの作業を、保留から送ったsessionの費用も含めて取り込めます",
			"",
		]);
	});

	it("records the link and the consent, then sends", async () => {
		const { server, run, check, config } = await oneWorkspace({
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		expect((await check()).result).toBe("not_consented");
		const result = await run(["link"]);
		expect(result).toMatchObject({ code: 0, err: "" });
		expect(result.out).toBe(
			[
				"acme/web is assigned to Project ENG (Engineering)",
				"harnessforce check: send: sending to Project ENG.",
				"Run `harnessforce import` to bring in work of acme/web whose records remain on this machine, including the cost of sessions sent from holds",
				"",
			].join("\n"),
		);
		expect(config().links).toEqual({
			[WEB]: { workspace_id: "ws1", project_id: ENG.id },
		});
		expect(config().include_projects).toEqual({ ws1: [ENG.id] });
		expect(await check()).toMatchObject({ result: "send", project: "ENG" });
		// 割り当て済みのrepositoryには、状態の読み取りのほか、書き込みを送らない。
		expect(
			server.state.calls.filter((c) => c.method !== "GET").map((c) => c.path),
		).toEqual([]);
		expect(server.state.violations).toEqual([]);
	});

	it("keeps the consent of all Projects on a machine from before this spec", async () => {
		const { run, config } = await oneWorkspace(
			{ repositories: [repo(WEB, { projectId: ENG.id })] },
			{ include_projects: { ws1: "all" } },
		);
		await run(["link"]);
		expect(config().include_projects).toEqual({ ws1: "all" });
	});

	it("refuses another Project given with --project and records nothing", async () => {
		const { run, config } = await oneWorkspace({
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		const result = await run(["link", "--project", "OPS"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"acme/web is assigned to Project ENG, not OPS",
		);
		expect(config().links).toBeUndefined();
	});

	it("links a repository outside this directory with --repository", async () => {
		const { run, config } = await oneWorkspace({
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		const result = await run(["link", "--repository", "Acme/Web"], {
			cwd: "/nonexistent",
		});
		expect(result.code).toBe(0);
		expect(Object.keys(config().links)).toEqual([WEB]);
		expect(result.out).toContain("harnessforce check: send");
	});
});

describe("harnessforce link: a repository not assigned to a Project", () => {
	it("lets an Owner assign it to a Project given with --project", async () => {
		const { server, run, check } = await oneWorkspace({
			repositories: [repo(WEB)],
		});
		const result = await run(["link", "--project", "ENG"]);
		expect(result.code).toBe(0);
		expect(result.out).toContain("Assigned acme/web to Project ENG");
		expect(result.out).toContain("harnessforce check: send");
		expect(server.state.repositories[0]?.projectId).toBe(ENG.id);
		expect(await check()).toMatchObject({ result: "send", project: "ENG" });
		expect(server.state.violations).toEqual([]);
	});

	it("lets an Admin choose the Project from the list", async () => {
		const { server, run } = await oneWorkspace({
			role: "admin",
			repositories: [repo(WEB)],
		});
		const { ask, asked } = answers("OPS");
		const result = await run(["link"], { ask });
		expect(result.code).toBe(0);
		expect(asked[0]).toContain(
			"  ENG  Engineering\n  OPS  Operations\n  new  Create a new Project",
		);
		expect(server.state.repositories[0]?.projectId).toBe(OPS.id);
	});

	it("creates a Project only when asked, named after the repository by default", async () => {
		const { server, run, check } = await oneWorkspace({
			repositories: [repo(WEB)],
		});
		const { ask } = answers("new", "", "");
		const result = await run(["link"], { ask });
		expect(result.code).toBe(0);
		expect(result.out).toContain("Created Project WEB (web)");
		const created = server.state.projects.find((p) => p.key === "WEB");
		expect(server.state.repositories[0]?.projectId).toBe(created?.id);
		expect(await check()).toMatchObject({ result: "send", project: "WEB" });
		expect(server.state.violations).toEqual([]);
	});

	it("creates a Project with --create-project and the key from --project", async () => {
		const { server, run } = await oneWorkspace({ repositories: [repo(WEB)] });
		const result = await run([
			"link",
			"--create-project",
			"Web app",
			"--project",
			"WA",
		]);
		expect(result.code).toBe(0);
		expect(server.state.projects.at(-1)).toMatchObject({
			key: "WA",
			name: "Web app",
		});
		expect(server.state.violations).toEqual([]);
	});

	it("does not create a Project whose key is taken", async () => {
		const { server, run, config } = await oneWorkspace({
			repositories: [repo(WEB)],
		});
		const result = await run(["link", "--create-project", "Eng"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain("A Project with that key already exists");
		expect(server.state.repositories[0]?.projectId).toBeUndefined();
		expect(config().links).toBeUndefined();
	});

	it("names --project when it cannot ask", async () => {
		const { server, run } = await oneWorkspace({ repositories: [repo(WEB)] });
		const result = await run(["link"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"Choose a Project with `--project <key>`, or create one with `--create-project <name>`. Projects:\n  ENG  Engineering\n  OPS  Operations\n  new  Create a new Project",
		);
		expect(server.state.calls.some((c) => c.method === "PUT")).toBe(false);
	});

	it("sends a Member's request, waits, and sends after an Admin assigns it, without another command", async () => {
		const { server, run, check, config } = await oneWorkspace({
			role: "member",
			repositories: [repo(WEB)],
		});
		const result = await run(["link", "--project", "ENG"]);
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			"Asked the Owners and Admins to add acme/web to Project ENG",
		);
		expect(result.out).toContain(
			"harnessforce check: assignment_requested: the request to assign this repository to a Project is waiting for an Owner or Admin.",
		);
		const requestId = server.state.requests[0]?.id;
		expect(config().links[WEB]).toEqual({
			workspace_id: "ws1",
			project_id: ENG.id,
			assignment_request_id: requestId,
		});
		expect(config().include_projects).toEqual({ ws1: [ENG.id] });
		expect(server.state.calls.some((c) => c.method === "PUT")).toBe(false);
		// Adminが依頼どおりに割り当てる。次の写しの更新（背景の取得）から送り、依頼のidを消す。
		server.state.repositories[0] = {
			...(server.state.repositories[0] as FakeRepository),
			projectId: ENG.id,
		};
		expect((await check()).result).toBe("assignment_requested");
		await run(["allow", "--refresh"]);
		expect(await check()).toMatchObject({ result: "send", project: "ENG" });
		expect(config().links[WEB]).toEqual({
			workspace_id: "ws1",
			project_id: ENG.id,
		});
		expect(server.state.violations).toEqual([]);
	});

	it("does not create a Project for a Member and offers no new item", async () => {
		const { server, run } = await oneWorkspace({
			role: "member",
			repositories: [repo(WEB)],
		});
		const { ask, asked } = answers("ENG");
		await run(["link"], { ask });
		expect(asked[0]).not.toContain("new");
		expect(server.state.requests).toHaveLength(1);
	});

	it("waits for the request already sent when a Member asks for another Project", async () => {
		const repository = repo(WEB);
		const { server, run, check, config } = await oneWorkspace({
			role: "member",
			repositories: [repository],
			requests: [
				{
					repositoryId: repository.id,
					projectId: OPS.id,
					status: "pending",
					requestedAt: "2026-12-08T00:00:00.000Z",
					isMine: false,
				},
			],
		});
		const result = await run(["link", "--project", "ENG"]);
		expect(result.out).toContain(
			"A request to add acme/web to another Project is already waiting, so no new request was made. This machine does not send it to that Project unless you agree",
		);
		// 利用者が選んでいないProjectへは同意しない。割り当てられても、もう一度`link`するまで送らない。
		expect(config().include_projects).toEqual({ ws1: [] });
		expect((await check()).result).toBe("assignment_requested");
		(server.state.repositories[0] as FakeRepository).projectId = OPS.id;
		await run(["allow", "--refresh"]);
		expect(await check()).toMatchObject({
			result: "not_consented",
			project: "OPS",
		});
	});

	it("does not send when an Admin assigns it to another Project than the request", async () => {
		const { server, run, check } = await oneWorkspace({
			role: "member",
			repositories: [repo(WEB)],
		});
		await run(["link", "--project", "ENG"]);
		(server.state.repositories[0] as FakeRepository).projectId = OPS.id;
		await run(["allow", "--refresh"]);
		expect(await check()).toMatchObject({
			result: "not_consented",
			project: "OPS",
		});
		const status = await run(["check"]);
		expect(status.out).toContain("Next: harnessforce link");
	});

	it("shows a declined request in status, forgets it, and checks the next row", async () => {
		const { server, run, check, config } = await oneWorkspace({
			role: "member",
			repositories: [repo(WEB)],
		});
		await run(["link", "--project", "ENG"]);
		const request = server.state.requests[0];
		if (!request) throw new Error("no request");
		request.status = "declined";
		request.declinedAt = "2026-12-09T03:00:00.000Z";
		expect((await check()).result).toBe("assignment_requested");
		const status = await run(["status"]);
		expect(status.out).toContain(
			"Your request to add it to Project ENG was declined at 2026-12-09T03:00:00.000Z. Run `harnessforce link` to ask again, or ask an Owner or Admin",
		);
		expect(config().links[WEB]?.assignment_request_id).toBeUndefined();
		expect((await check()).result).toBe("not_assigned");
		// もう一度`link`すると、新しい依頼を作る。
		await run(["link", "--project", "ENG"]);
		expect(
			server.state.requests.filter((r) => r.status === "pending"),
		).toHaveLength(1);
		expect((await check()).result).toBe("assignment_requested");
		expect(server.state.violations).toEqual([]);
	});

	it("forgets a request that is no longer waiting though it was not declined", async () => {
		const { server, run, check } = await oneWorkspace({
			role: "member",
			repositories: [repo(WEB)],
		});
		await run(["link", "--project", "ENG"]);
		// 依頼したProjectの削除を受け付けた（`declined_request`として返らない）。
		server.state.requests.splice(0);
		const status = await run(["status"]);
		expect(status.out).toContain(
			"The request this machine sent for it is no longer waiting",
		);
		expect((await check()).result).toBe("not_assigned");
	});
});

describe("harnessforce link: a repository the GitHub App has not imported", () => {
	it("opens the page to add it, waits for the import, then assigns it", async () => {
		const repository = repo(WEB, { imported: false });
		const { server, run, check } = await oneWorkspace({
			repositories: [repository],
		});
		const opened: string[] = [];
		let polls = 0;
		const result = await run(["link", "--project", "ENG"], {
			openBrowser: async (url) => {
				opened.push(url);
				return true;
			},
			sleep: async () => {
				polls += 1;
				if (polls === 3) repository.imported = true;
			},
		});
		expect(result.code).toBe(0);
		expect(opened).toEqual([
			"https://github.com/apps/harnessforce/installations/new",
		]);
		expect(result.out).toContain(
			"acme/web is not in this Workspace yet: the Harnessforce GitHub App has not imported it.",
		);
		expect(result.out).toContain("Assigned acme/web to Project ENG");
		expect(await check()).toMatchObject({ result: "send" });
		expect(server.state.violations).toEqual([]);
	});

	it("stops after 10 minutes without sending and names the same command", async () => {
		const { server, run, check, config } = await oneWorkspace({
			repositories: [repo(WEB, { imported: false })],
		});
		const result = await run(["link", "--project", "ENG"]);
		expect(result.code).toBe(6);
		expect(result.out).toContain(
			"not_in_workspace: the repository was not imported within 10 minutes, so nothing is sent. Run `harnessforce link` again",
		);
		const reads = server.state.calls.filter(
			(c) => c.path === "/api/v1/cli/repository-status",
		);
		expect(reads).toHaveLength(1 + LINK_WAIT_LIMIT_MS / LINK_POLL_MS);
		expect(config().links).toBeUndefined();
		expect((await check()).result).toBe("not_assigned");
	});

	it("shows not_in_workspace in status, where check says not_assigned", async () => {
		const { run, check } = await oneWorkspace({
			repositories: [repo(WEB, { imported: false })],
		});
		expect((await check()).result).toBe("not_assigned");
		const status = await run(["status", "--json"]);
		expect(JSON.parse(status.out).repository_status).toMatchObject({
			state: "not_in_workspace",
			workspace: "ws1",
		});
		expect((await run(["status"])).out).toContain(
			"This repository (acme/web) is not in Workspace ws1: the Harnessforce GitHub App has not imported it (not_in_workspace). Run `harnessforce link`",
		);
	});
});

describe("harnessforce link: roles and repositories that cannot send", () => {
	it("treats a Viewer as not logged in and records nothing", async () => {
		const { run, config } = await oneWorkspace({
			role: "viewer",
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		const result = await run(["link"]);
		expect(result.code).toBe(6);
		expect(result.out).toBe(
			"not_logged_in: The Viewer role cannot send sessions, so this repository cannot be linked. Ask an Owner or Admin to change your role\n",
		);
		expect(config().links).toBeUndefined();
	});

	it("ends at a host other than GitHub without asking Harnessforce", async () => {
		const { server, run } = await oneWorkspace();
		const result = await run(["link"], { cwd: "/work/gitlab" });
		expect(result.code).toBe(6);
		expect(result.out).toBe(
			"unidentified: this directory is not a Git repository with a GitHub remote, so it cannot be matched to a Project.\n",
		);
		expect(server.state.calls).toEqual([]);
	});

	it("refuses on a machine that sends with a Workspace key from managed settings", async () => {
		const { server, run } = await oneWorkspace();
		const managedDir = tempDir("hf-link-managed-");
		writeFileSync(
			join(managedDir, "managed-settings.json"),
			JSON.stringify({ env: { HARNESSFORCE_INGEST_KEY: "hf_ik_org" } }),
		);
		const result = await run(["link"], { managedDir });
		expect(result.code).toBe(1);
		expect(result.err).toContain("Workspace key your organization distributed");
		expect(server.state.calls).toEqual([]);
	});
});

// S5の応答を模したserverで、状態とロールのすべての組を回す。
describe("harnessforce link: every state and role", () => {
	type ServerState =
		| "not_imported"
		| "unassigned"
		| "pending"
		| "declined"
		| "assigned";
	const STATES: ServerState[] = [
		"not_imported",
		"unassigned",
		"pending",
		"declined",
		"assigned",
	];
	const ROLES: Role[] = ["owner", "admin", "member", "viewer"];
	// 状態とロールごとの、終了コードと`check`の結果。取り込まれない状態は、待つ間の上限を過ぎて終える。
	const expected = (state: ServerState, role: Role) => {
		if (role === "viewer") return { code: 6, result: "not_consented" };
		if (state === "not_imported") return { code: 6, result: "not_assigned" };
		if (state === "assigned") return { code: 0, result: "send" };
		return role === "member"
			? { code: 0, result: "assignment_requested" }
			: { code: 0, result: "send" };
	};
	it.each(
		STATES.flatMap((state) => ROLES.map((role) => [state, role] as const)),
	)("%s for %s", async (state, role) => {
		const repository = repo(WEB, {
			imported: state !== "not_imported",
			...(state === "assigned" ? { projectId: ENG.id } : {}),
		});
		const { server, run, check } = await oneWorkspace({
			role,
			repositories: [repository],
			requests:
				state === "pending" || state === "declined"
					? [
							{
								repositoryId: repository.id,
								projectId: ENG.id,
								status: state === "pending" ? "pending" : "declined",
								requestedAt: "2026-12-08T00:00:00.000Z",
								...(state === "declined"
									? { declinedAt: "2026-12-08T01:00:00.000Z" }
									: {}),
								isMine: true,
							},
						]
					: [],
		});
		// 割り当て済みのrepositoryに、ほかの状態の端末は同意していない。
		const before = (await check()).result;
		expect(before).toBe(
			state === "assigned" ? "not_consented" : "not_assigned",
		);
		const result = await run(["link", "--project", "ENG"]);
		const want = expected(state, role);
		expect(result.code).toBe(want.code);
		expect((await check()).result).toBe(
			state === "assigned" || want.code === 0 ? want.result : before,
		);
		expect(server.state.violations).toEqual([]);
	});
});

describe("harnessforce link: Workspaces", () => {
	async function twoWorkspaces(role: Role = "owner") {
		const one = await startLinkServer({
			role,
			projects: [ENG],
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		const two = await startLinkServer({
			role,
			workspaceName: "Client",
			projects: [OPS],
			repositories: [repo(WEB, { projectId: OPS.id })],
		});
		return {
			one,
			two,
			...machine(
				[
					{ id: "ws1", server: one },
					{ id: "ws2", server: two },
				],
				{ include_projects: { ws1: [ENG.id], ws2: [OPS.id] } },
			),
		};
	}

	it("sends a repository two Workspaces assigned only to the Workspace it links", async () => {
		const { run, check } = await twoWorkspaces();
		expect((await check()).result).toBe("workspace_ambiguous");
		const refused = await run(["link"]);
		expect(refused.code).toBe(1);
		expect(refused.err).toContain(
			"More than one Workspace you are logged in to could own this repository. Choose one with `--workspace <id>`:\n  1. Acme (ws1)\n  2. Client (ws2)",
		);
		const result = await run(["link", "--workspace", "ws2"]);
		expect(result.code).toBe(0);
		expect(await check()).toMatchObject({ result: "send", workspace: "ws2" });
	});

	it("asks which Workspace on a terminal", async () => {
		const { run, check } = await twoWorkspaces();
		const { ask } = answers("1");
		await run(["link"], { ask });
		expect(await check()).toMatchObject({ result: "send", workspace: "ws1" });
	});

	it("replaces the link to another Workspace and says so in one line", async () => {
		const { run, check } = await twoWorkspaces();
		await run(["link", "--workspace", "ws1"]);
		const result = await run(["link", "--workspace", "ws2"]);
		expect(result.out).toContain(
			"Replaced the link to Workspace ws1 with Workspace ws2",
		);
		expect(await check()).toMatchObject({ workspace: "ws2" });
	});

	it("uses only the Workspace managed.json gives the owner", async () => {
		const { one, two, run, check } = await twoWorkspaces();
		const managedFile = join(tempDir("hf-link-etc-"), "managed.json");
		writeFileSync(managedFile, JSON.stringify({ workspaces: { acme: "ws2" } }));
		const result = await run(["link"], { managedFile });
		expect(result.code).toBe(0);
		expect(
			one.state.calls.some((c) => c.path === "/api/v1/cli/repository-status"),
		).toBe(false);
		expect(two.state.calls.length).toBeGreaterThan(0);
		expect((await check()).workspace).toBe("ws2");
		const refused = await run(["link", "--workspace", "ws1"], { managedFile });
		expect(refused.err).toContain("to Workspace ws2 only");
	});

	it("refuses a Workspace this machine has not logged in to", async () => {
		const { run } = await twoWorkspaces();
		const result = await run(["link", "--workspace", "ws9"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain("You are not logged in to Workspace ws9");
	});
});

describe("harnessforce link: a fork", () => {
	async function fork(role: Role = "member") {
		const context = await oneWorkspace({
			role,
			repositories: [repo(UPSTREAM, { projectId: ENG.id }), repo(FORK)],
		});
		return context;
	}

	it("names the assigned upstream and asks to assign the fork or fix origin", async () => {
		const { run, check, config } = await fork();
		expect((await check("/work/fork")).result).toBe("fork_of_assigned");
		const status = await run(["status"], { cwd: "/work/fork" });
		expect(status.out).toContain(
			"origin is a fork and its upstream github.com/acme/app is assigned. Run `harnessforce link` to assign the fork, or point origin at github.com/acme/app",
		);
		const refused = await run(["link"], { cwd: "/work/fork" });
		expect(refused.code).toBe(1);
		expect(refused.out).toContain(
			"me/app is a fork: its upstream acme/app is assigned to Project ENG, but the fork is not.",
		);
		expect(refused.err).toContain(
			"Run `harnessforce link --yes` to assign this fork",
		);
		const { ask } = answers("2");
		const fixOrigin = await run(["link"], { cwd: "/work/fork", ask });
		expect(fixOrigin.code).toBe(6);
		expect(fixOrigin.out).toContain("Point origin at acme/app");
		expect(config().links).toBeUndefined();
	});

	it("checks assignment_requested for a Member's request for the fork, and fork_of_assigned after it is declined", async () => {
		const { server, run, check } = await fork();
		const { ask } = answers("1", "ENG");
		const result = await run(["link"], { cwd: "/work/fork", ask });
		expect(result.code).toBe(0);
		expect((await check("/work/fork")).result).toBe("assignment_requested");
		const request = server.state.requests[0];
		if (!request) throw new Error("no request");
		request.status = "declined";
		request.declinedAt = "2026-12-09T03:00:00.000Z";
		await run(["status"], { cwd: "/work/fork" });
		expect((await check("/work/fork")).result).toBe("fork_of_assigned");
	});

	it("assigns the fork with --yes", async () => {
		const { run, check } = await fork("owner");
		const result = await run(["link", "--yes", "--project", "OPS"], {
			cwd: "/work/fork",
		});
		expect(result.code).toBe(0);
		expect(await check("/work/fork")).toMatchObject({
			result: "send",
			project: "OPS",
		});
	});
});

describe("harnessforce link with require-link on", () => {
	it("sends right after link, without waiting for the next update of the list", async () => {
		const { run, check } = await oneWorkspace(
			{ repositories: [repo(WEB, { projectId: ENG.id })] },
			{ require_link: true, include_projects: { ws1: "all" } },
		);
		expect((await check()).result).toBe("not_linked");
		const linked = await run(["link"]);
		expect((await check()).result).toBe("send");
		// sessionとagentのprocessの判定は開始時の1回だけのため、紐付けの前に始めたものは送らないことを示す。
		expect(linked.out).toContain(
			"harnessforce check: send: sending to Project ENG.\nSessions and agent processes that started before this link are not sent. Restart Claude Code and Codex in this repository to send from it\n",
		);
	});

	it("lists the linked repositories as the ones that can be sent", async () => {
		const { run } = await oneWorkspace(
			{ repositories: [repo(WEB, { projectId: ENG.id })] },
			{ require_link: true },
		);
		await run(["link"]);
		expect((await run(["status"])).out).toContain(
			`Linked repositories (require-link is on, so only these can be sent):\n  ${WEB}: Workspace ws1, Project ENG`,
		);
	});
});

describe("harnessforce link --remove", () => {
	it("removes the link and keeps the consent", async () => {
		const { run, check, config } = await oneWorkspace(
			{ repositories: [repo(WEB, { projectId: ENG.id })] },
			{ require_link: true },
		);
		await run(["link"]);
		const result = await run(["link", "--remove"]);
		expect(result.code).toBe(0);
		expect(result.out).toBe(
			"Removed the link of acme/web\nharnessforce check: not_linked: this machine sends linked repositories only (require-link is on) and this repository is not linked. Run `harnessforce link`\n",
		);
		expect(config().links).toEqual({});
		expect(config().include_projects).toEqual({ ws1: [ENG.id] });
		expect((await check()).result).toBe("not_linked");
		expect((await run(["link", "--remove"])).out).toContain(
			"acme/web was not linked",
		);
	});

	it("does not touch a config.json whose links cannot be read", async () => {
		const { home, run } = await oneWorkspace({}, { links: ["broken"] });
		const result = await run(["link", "--remove"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain("links are not in the expected form");
		expect(
			JSON.parse(
				readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
			).links,
		).toEqual(["broken"]);
	});
});

describe("harnessforce link on a machine that is not logged in", () => {
	it("runs the login first and stops when it does not finish", async () => {
		const home = tempDir("hf-link-nologin-");
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		const result = await runCli(["link"], {
			homeDir: home,
			cwd: "/work/web",
			git: fakeGit(DIRS) as never,
			hookGit: fakeGit(DIRS) as never,
			env: { HARNESSFORCE_URL: "http://127.0.0.1:9" },
			keychain: fakeKeychain().keychain,
		});
		expect(result.code).not.toBe(0);
		// loginの手順の文言で止まる（接続先に届かない）。linkの記録は書かない。
		expect(result.err).not.toBe("");
	});
});

// 読めなかったものを、無い、または送る側の値として扱わない。
describe("harnessforce link when Harnessforce cannot answer", () => {
	it("does not treat an Owner as a Member when the role cannot be read", async () => {
		const { server, run, config } = await oneWorkspace({
			repositories: [repo(WEB)],
		});
		server.state.unavailable.push("/api/v1/onboarding");
		const result = await run(["link", "--project", "ENG"]);
		expect(result.code).toBe(1);
		expect(server.state.requests).toEqual([]);
		expect(server.state.calls.some((c) => c.method !== "GET")).toBe(false);
		expect(config().links).toBeUndefined();
	});

	it("does not skip the fork question when the upstream cannot be read", async () => {
		const { server, run, config } = await oneWorkspace({
			role: "owner",
			repositories: [repo(UPSTREAM, { projectId: ENG.id }), repo(FORK)],
		});
		server.state.unavailable.push("repository-status:acme/app");
		const result = await run(["link", "--project", "OPS"], {
			cwd: "/work/fork",
		});
		expect(result.code).toBe(1);
		expect(server.state.calls.some((c) => c.method === "PUT")).toBe(false);
		expect(config().links).toBeUndefined();
	});

	it("asks which Workspace when another Workspace could not be read", async () => {
		const one = await startLinkServer({
			projects: [ENG],
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		const two = await startLinkServer({ projects: [OPS] });
		two.state.unavailable.push("repository-status:acme/web");
		const { run, config } = machine([
			{ id: "ws1", server: one },
			{ id: "ws2", server: two },
		]);
		const result = await run(["link"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain("Choose one with `--workspace <id>`");
		expect(config().links).toBeUndefined();
		expect((await run(["link", "--workspace", "ws1"])).code).toBe(0);
	});

	it("does not overwrite a consent that is not in the expected form", async () => {
		const { home, run } = await oneWorkspace(
			{ repositories: [repo(WEB, { projectId: ENG.id })] },
			{ include_projects: { ws1: "some" } },
		);
		const result = await run(["link"]);
		expect(result.code).toBe(1);
		expect(
			JSON.parse(
				readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
			).include_projects,
		).toEqual({ ws1: "some" });
	});

	it("refuses --create-project for a repository already assigned", async () => {
		const { server, run, config } = await oneWorkspace({
			repositories: [repo(WEB, { projectId: ENG.id })],
		});
		const result = await run(["link", "--create-project", "Web"]);
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"acme/web is already assigned to Project ENG, so no Project is created",
		);
		expect(server.state.projects).toHaveLength(2);
		expect(config().links).toBeUndefined();
	});
});

describe("harnessforce status with two Workspaces", () => {
	it("finds the repository in the Workspace that has it, not only the current one", async () => {
		const one = await startLinkServer({ projects: [ENG] });
		const two = await startLinkServer({
			projects: [OPS],
			repositories: [repo(WEB, { projectId: OPS.id })],
		});
		const { run } = machine(
			[
				{ id: "ws1", server: one },
				{ id: "ws2", server: two },
			],
			{ include_projects: { ws1: [], ws2: [OPS.id] } },
		);
		const status = JSON.parse((await run(["status", "--json"])).out);
		expect(status.repository_status).toMatchObject({
			state: "assigned",
			workspace: "ws2",
			workspaces_checked: ["ws1", "ws2"],
		});
		expect(status.collection.decision.result).toBe("send");
	});

	it("says not_in_workspace only when no Workspace has it", async () => {
		const one = await startLinkServer({ projects: [ENG] });
		const two = await startLinkServer({ projects: [OPS] });
		const { run } = machine([
			{ id: "ws1", server: one },
			{ id: "ws2", server: two },
		]);
		expect((await run(["status"])).out).toContain(
			"This repository (acme/web) is not in any Workspace you are logged in to (ws1, ws2): the Harnessforce GitHub App has not imported it (not_in_workspace)",
		);
	});
});
