import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createImportGit } from "../../src/import/repository.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { fakeKeychain } from "../support/cli.js";
import {
	gitRepository,
	initializedHome,
	initializedKeychain,
	runImport,
	startImportServer,
	transcript,
} from "./harness.js";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

const rollout = (id: string, cwd: string) =>
	line({
		timestamp: "2026-09-20T00:00:00.000Z",
		type: "session_meta",
		payload: { id, cwd, git: { branch: "eng-42-login" } },
	}) +
	line({
		timestamp: "2026-09-20T00:00:01.000Z",
		type: "turn_context",
		payload: { model: "gpt-5-codex" },
	}) +
	line({
		timestamp: "2026-09-20T01:00:00.000Z",
		type: "event_msg",
		payload: {
			type: "token_count",
			info: {
				total_token_usage: {
					input_tokens: 10,
					cached_input_tokens: 4,
					output_tokens: 2,
				},
			},
		},
	});

const WEB = "git@github.com:Acme/Web.git";
const DOCS = "git@github.com:Acme/Docs.git";

async function setup(
	items: { repository: string; project_id?: string; project_key?: string }[],
	server: Parameters<typeof startImportServer>[0] = {},
) {
	const hf = await startImportServer({
		...server,
		repositories: () => ({
			status: 200,
			body: { items, next_cursor: null },
		}),
	});
	const web = gitRepository(WEB);
	const docs = gitRepository(DOCS);
	const home = initializedHome(
		{
			HARNESSFORCE_URL: hf.appUrl,
			HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
			HARNESSFORCE_WORKSPACE_ID: "ws1",
		},
		{ w1: transcript("w1", web), w2: transcript("w2", web) },
	);
	const keychain = initializedKeychain(hf.origin);
	const run = (
		args: string[] = [],
		deps: Parameters<typeof runImport>[0] = {},
	) =>
		runImport(
			{
				homeDir: home.home,
				keychain: keychain.keychain,
				importGit: createImportGit(
					process.platform,
					process.env,
					process.cwd(),
				),
				...deps,
			},
			args,
		);
	const addClaude = (id: string, cwd: string) =>
		writeFileSync(
			join(home.home, ".claude", "projects", "-work-web", `${id}.jsonl`),
			transcript(id, cwd),
		);
	return { hf, home, web, docs, run, addClaude };
}

const ASSIGNED = [
	{ repository: "github.com/acme/web", project_id: "p1", project_key: "WEB" },
];

describe("harnessforce import breakdown by repository", () => {
	it("lists each repository with its workspace, project and counts", async () => {
		const { docs, addClaude, run } = await setup(ASSIGNED);
		addClaude("d1", docs);
		const first = await run();
		expect(first).toEqual({
			code: 0,
			out:
				"Sessions imported: 2\n" +
				"Sessions not imported: only in repositories that are not sent 1\n" +
				"Repositories:\n" +
				"  github.com/acme/docs: not sent: not assigned to a project 1\n" +
				"  github.com/acme/web: workspace ws1, project WEB: imported 2\n",
			err: "",
		});
		expect((await run()).out).toContain(
			"  github.com/acme/web: workspace ws1, project WEB: already sent 2\n",
		);
	});

	it("names the workspace without a project when the server returns no project key", async () => {
		const { run } = await setup([{ repository: "github.com/acme/web" }]);
		expect((await run()).out).toContain(
			"  github.com/acme/web: workspace ws1: imported 2\n",
		);
	});

	it("counts the Codex sessions that cannot be read under their repository", async () => {
		const { home, web, run } = await setup(ASSIGNED);
		const file = join(home.home, ".codex", "sessions", "2026", "09", "20");
		mkdirSync(file, { recursive: true });
		writeFileSync(
			join(file, "rollout-bad.jsonl"),
			rollout("bad", web).split("\n").slice(0, 2).join("\n"),
		);
		expect((await run()).out).toContain(
			"  github.com/acme/web: workspace ws1, project WEB: imported 2, model or token count unreadable 1\n",
		);
	});

	it("prints the same breakdown as one JSON object with --json", async () => {
		const { docs, addClaude, run } = await setup(ASSIGNED);
		addClaude("d1", docs);
		const result = await run(["--json"]);
		expect(result.err).toBe("");
		expect(JSON.parse(result.out)).toEqual({
			workspaces: [
				{
					workspace_id: "ws1",
					imported: 2,
					invalid: 0,
					skipped_lines: 0,
					skipped_files: 0,
					not_imported: {
						already_sent: 0,
						outside_the_period: 0,
						outside_git: 0,
						not_assigned: 1,
						unreadable_model_or_tokens: 0,
						compressed: 0,
					},
					repositories: [
						{
							repository: "github.com/acme/docs",
							workspace_id: null,
							project_key: null,
							imported: 0,
							already_sent: 0,
							invalid: 0,
							linked: 0,
							not_assigned: 1,
							not_sent: { not_assigned: 1 },
							unreadable_model_or_tokens: 0,
						},
						{
							repository: "github.com/acme/web",
							workspace_id: "ws1",
							project_key: "WEB",
							imported: 2,
							already_sent: 0,
							invalid: 0,
							linked: 0,
							not_assigned: 0,
							not_sent: {},
							unreadable_model_or_tokens: 0,
						},
					],
				},
			],
		});
	});

	it("rejects an option given twice or an unknown one before reading anything", async () => {
		const { hf, run } = await setup(ASSIGNED);
		const twice = await run(["--json", "--json"]);
		expect(twice).toMatchObject({ code: 2, out: "" });
		expect(twice.err).toContain('"--json" was given more than once');
		const unknown = await run(["--all"]);
		expect(unknown).toMatchObject({ code: 2, out: "" });
		expect(unknown.err).toContain('unknown option "--all"');
		expect(hf.requests).toEqual([]);
	});
});

describe("harnessforce import record locations given on the command line", () => {
	it("reads the Claude Code records under --claude-config-dir", async () => {
		const { hf, home, web, run } = await setup(ASSIGNED);
		rmSync(join(home.home, ".claude", "projects"), { recursive: true });
		const dir = tempDir("hf-claude-config-");
		mkdirSync(join(dir, "projects", "-work-web"), { recursive: true });
		writeFileSync(
			join(dir, "projects", "-work-web", "moved.jsonl"),
			transcript("moved", web),
		);
		expect(await run(["--claude-config-dir", dir])).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["moved"]]);
	});

	it("reads the Codex rollouts under --codex-home and not under ~/.codex", async () => {
		const { hf, home, web, run } = await setup(ASSIGNED);
		rmSync(join(home.home, ".claude", "projects"), { recursive: true });
		const dir = tempDir("hf-codex-home-");
		mkdirSync(join(dir, "sessions", "2026", "09", "20"), { recursive: true });
		writeFileSync(
			join(dir, "sessions", "2026", "09", "20", "rollout-x.jsonl"),
			rollout("x", web),
		);
		const home2 = join(home.home, ".codex", "sessions", "2026", "09", "20");
		mkdirSync(home2, { recursive: true });
		writeFileSync(join(home2, "rollout-y.jsonl"), rollout("y", web));
		expect(await run(["--codex-home", dir])).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["x"]]);
	});

	// client-collection-control.md「config directoryごとの設定」: 読む基点のscopeで判定する。processのCODEX_HOMEではない。
	it("judges the rollouts under --codex-home with the scope of that directory", async () => {
		const { hf, home, web, run } = await setup(ASSIGNED);
		rmSync(join(home.home, ".claude", "projects"), { recursive: true });
		const dir = tempDir("hf-codex-scoped-");
		mkdirSync(join(dir, "sessions", "2026", "09", "20"), { recursive: true });
		writeFileSync(
			join(dir, "sessions", "2026", "09", "20", "rollout-x.jsonl"),
			rollout("x", web),
		);
		mergeDeviceConfig(home.home, {
			require_link: false,
			scopes: { [dir]: { require_link: true } },
		});
		expect(await run(["--codex-home", dir])).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([]);
	});

	it("still ignores CODEX_HOME in the process environment", async () => {
		const { hf, home, web, run } = await setup(ASSIGNED);
		rmSync(join(home.home, ".claude", "projects"), { recursive: true });
		const dir = tempDir("hf-codex-env-");
		mkdirSync(join(dir, "sessions", "2026", "09", "20"), { recursive: true });
		writeFileSync(
			join(dir, "sessions", "2026", "09", "20", "rollout-x.jsonl"),
			rollout("x", web),
		);
		await run([], { env: { CODEX_HOME: dir } });
		expect(hf.sessionBodies()).toEqual([]);
	});

	it("rejects a relative path, a missing value and a repeated option", async () => {
		const { hf, run } = await setup(ASSIGNED);
		for (const [args, reason] of [
			[
				["--codex-home", "relative/codex"],
				'"--codex-home" needs an absolute path',
			],
			[["--codex-home"], '"--codex-home" needs a value'],
			[
				["--claude-config-dir", "/a", "--claude-config-dir", "/b"],
				'"--claude-config-dir" was given more than once',
			],
		] as const) {
			const result = await run([...args]);
			expect(result).toMatchObject({ code: 2, out: "" });
			expect(result.err).toContain(reason);
		}
		expect(hf.requests).toEqual([]);
	});
});

describe("harnessforce import --json when the run does not finish cleanly", () => {
	it("leaves out a Workspace whose sending stopped and still prints one object", async () => {
		const { run } = await setup(ASSIGNED, {
			ingest: [
				{
					status: 200,
					body: {
						accepted: 0,
						rejected: [{ index: 0, reason: "monthly_event_limit" }],
					},
				},
			],
		});
		const result = await run(["--json"]);
		expect(result.code).toBe(1);
		expect(JSON.parse(result.out)).toEqual({ workspaces: [] });
		expect(result.err).toContain("monthly event limit");
	});

	it("prints nothing on stdout when it stops before reading", async () => {
		const { run } = await setup(ASSIGNED);
		const result = await run(["--json"], {
			keychain: fakeKeychain({ items: {} }).keychain,
		});
		expect(result.code).toBe(1);
		expect(result.out).toBe("");
	});

	it("adds up the repository rows to the imported total", async () => {
		const { docs, addClaude, run } = await setup(ASSIGNED);
		addClaude("d1", docs);
		const [workspace] = JSON.parse((await run(["--json"])).out).workspaces;
		const rows = workspace.repositories as { imported: number }[];
		expect(rows.reduce((sum, r) => sum + r.imported, 0)).toBe(
			workspace.imported,
		);
	});
});
