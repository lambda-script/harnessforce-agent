import { chmodSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { PARSER_VERSION } from "@harnessforce/agent-core/transcript";
import {
	SessionImportSchema,
	SessionWorkLocationSchema,
} from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import type { Decision } from "../../src/allow/decide.js";
import type { Identified } from "../../src/allow/state.js";
import {
	createLocator,
	workLocationElements,
} from "../../src/import/attribution.js";
import { scanSessions } from "../../src/import/sessions.js";

const NOW = Date.parse("2026-09-27T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
// 公開するschemaで、送る要素を検証する。
const isSessionImport = compileSchema(SessionImportSchema);
const isWorkLocation = compileSchema(SessionWorkLocationSchema);

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
function transcript(sessionId: string, cwd: string, endedAt: string): string {
	return (
		line({
			type: "user",
			sessionId,
			cwd,
			gitBranch: "main",
			promptId: `p-${sessionId}`,
			timestamp: "2026-09-01T00:00:00Z",
			message: { role: "user", content: "SECRET" },
		}) +
		line({
			type: "assistant",
			sessionId,
			cwd,
			timestamp: endedAt,
			message: {
				id: `m-${sessionId}`,
				model: "claude-a",
				usage: {
					input_tokens: 3,
					output_tokens: 4,
					cache_read_input_tokens: 5,
					cache_creation_input_tokens: 6,
				},
				content: [{ type: "text", text: "SECRET" }],
			},
		})
	);
}

// cwdごとのremote。gitの外のcwdはここに無い。
function fakeGit(remotes: Record<string, string>) {
	const calls: string[] = [];
	const git: RunGit = async (cwd, args) => {
		calls.push(`${cwd} ${args.join(" ")}`);
		const remote = remotes[cwd];
		if (remote === undefined) return undefined;
		if (args[0] === "rev-parse") return "true";
		if (args[0] === "remote" && args.length === 1) return "origin";
		return remote;
	};
	return { git, calls };
}

function projects(
	files: Record<string, { content: string; mtimeMs?: number }>,
) {
	const dir = tempDir("hf-projects-");
	for (const [path, { content, mtimeMs }] of Object.entries(files)) {
		const file = join(dir, path);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, content);
		const time = new Date(mtimeMs ?? NOW);
		utimesSync(file, time, time);
	}
	return dir;
}

const connected = new Set(["github.com/acme/web"]);
// 接続済みのrepositoryはws1へ送り、それ以外はProjectに割り当てていないものとする判定。
const decide = ({ repository }: Identified): Decision =>
	repository !== undefined && connected.has(repository)
		? {
				result: "send",
				workspaceId: "ws1",
				project: { key: "WEB" },
				repository,
			}
		: {
				result: "not_assigned",
				workspaceId: undefined,
				project: undefined,
				repository,
			};
const scan = (projectsDir: string, git: RunGit, days = 30) =>
	scanSessions({
		projectsDir,
		sinceMs: NOW - days * DAY,
		locator: createLocator(git),
		decide,
	});
const ids = (result: Awaited<ReturnType<typeof scan>>) =>
	result.sessions.flatMap((s) => (s.item ? [s.item.agent_session_id] : []));

describe("scanSessions", () => {
	it("builds session imports for sessions in connected repositories", async () => {
		const dir = projects({
			"-work-web/s1.jsonl": {
				content: transcript("s1", "/work/web", "2026-09-20T00:00:00Z"),
			},
		});
		const { git } = fakeGit({ "/work/web": "git@github.com:Acme/Web.git" });
		const result = await scan(dir, git);
		expect(result).toMatchObject({
			skippedLines: 0,
			skippedFiles: 0,
			notImported: { outOfRange: 0, outsideGit: 0, notSent: 0 },
		});
		const [session] = result.sessions;
		expect(session?.attribution).toEqual({
			workspaceId: "ws1",
			projectKey: "WEB",
			repository: "github.com/acme/web",
			isStart: true,
			branch: undefined,
		});
		expect(session?.item).toEqual({
			agent: "claude_code",
			source: "import",
			agent_session_id: "s1",
			first_prompt_id: "p-s1",
			repository: "github.com/acme/web",
			branch: "main",
			started_at: "2026-09-01T00:00:00.000Z",
			ended_at: "2026-09-20T00:00:00.000Z",
			model: "claude-a",
			input_tokens: 3,
			output_tokens: 4,
			cache_read_tokens: 5,
			cache_write_tokens: 6,
			models: [
				{
					model: "claude-a",
					input_tokens: 3,
					output_tokens: 4,
					cache_read_tokens: 5,
					cache_write_tokens: 6,
				},
			],
			tool_calls: [],
			parser_version: PARSER_VERSION,
		});
		// 開始時点のbranchだけで作業したsessionは、登録で結び付くため作業位置の要素を作らない。
		const evidence = session?.evidence.get("ws1");
		expect(evidence?.pairs).toEqual([
			{ repository: "github.com/acme/web", branch: "main" },
		]);
		expect(
			evidence &&
				workLocationElements("claude_code", "s1", evidence, {
					repository: "github.com/acme/web",
					branch: "main",
				}),
		).toEqual([]);
	});

	it("pairs the branches a session moved to with the session's repository", async () => {
		const moved =
			transcript("s2", "/work/web", "2026-09-20T00:00:00Z") +
			line({
				type: "user",
				sessionId: "s2",
				cwd: "/work/web/.worktrees/eng-42",
				gitBranch: "eng-42-login",
				timestamp: "2026-09-21T00:00:00Z",
				message: { role: "user", content: "SECRET" },
			});
		const dir = projects({
			"-work-web/s1.jsonl": {
				content: transcript("s1", "/work/web", "2026-09-20T00:00:00Z"),
			},
			"-work-web/s2.jsonl": { content: moved },
		});
		const { git } = fakeGit({
			"/work/web": "git@github.com:Acme/Web.git",
			"/work/web/.worktrees/eng-42": "git@github.com:Acme/Web.git",
		});
		const { sessions } = await scan(dir, git);
		const s2 = sessions.find((s) => s.sessionId === "s2");
		const evidence = s2?.evidence.get("ws1");
		const elements =
			evidence &&
			workLocationElements("claude_code", "s2", evidence, {
				repository: "github.com/acme/web",
				branch: "main",
			});
		expect(elements).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s2",
				locations: [
					{ repository: "github.com/acme/web", branch: "main" },
					{ repository: "github.com/acme/web", branch: "eng-42-login" },
				],
			},
		]);
		for (const element of elements ?? [])
			expect(isWorkLocation(element)).toBe(true);
	});

	it("produces elements that satisfy the published session import schema", async () => {
		const dir = projects({
			"-work-web/s1.jsonl": {
				content: transcript("s1", "/work/web", "2026-09-20T00:00:00Z"),
			},
		});
		const { git } = fakeGit({ "/work/web": "https://github.com/acme/web" });
		const [session] = (await scan(dir, git)).sessions;
		expect(isSessionImport(session?.item)).toBe(true);
	});

	it("keeps only sessions that ended within session_import_days", async () => {
		const dir = projects({
			"-work-web/in.jsonl": {
				content: transcript("in", "/work/web", "2026-09-13T00:00:00Z"),
			},
			"-work-web/out.jsonl": {
				content: transcript("out", "/work/web", "2026-09-12T23:59:59Z"),
			},
			// 最後に書かれた時刻が範囲より前のfileは開かない。
			"-work-web/old.jsonl": {
				content: "not json\n",
				mtimeMs: NOW - 15 * DAY,
			},
		});
		const { git } = fakeGit({ "/work/web": "https://github.com/acme/web" });
		const result = await scan(dir, git, 14);
		expect(ids(result)).toEqual(["in"]);
		expect(result.skippedLines).toBe(0);
	});

	it("drops sessions outside git, in other repositories, or with a relative cwd", async () => {
		const dir = projects({
			"-a/other.jsonl": {
				content: transcript("other", "/work/other", "2026-09-20T00:00:00Z"),
			},
			"-b/plain.jsonl": {
				content: transcript("plain", "/work/plain", "2026-09-20T00:00:00Z"),
			},
			"-c/relative.jsonl": {
				content: transcript("relative", "work", "2026-09-20T00:00:00Z"),
			},
		});
		const { git, calls } = fakeGit({
			"/work/other": "https://github.com/acme/other",
		});
		expect(ids(await scan(dir, git))).toEqual([]);
		expect(calls.some((call) => call.startsWith("work "))).toBe(false);
	});

	it("counts each unimported session once under its first reason: range, git, then connection", async () => {
		const dir = projects({
			// 開かずに範囲外と分かるfile。
			"-a/old-mtime.jsonl": { content: "not json\n", mtimeMs: NOW - 40 * DAY },
			// 範囲外かつ未接続は、範囲外にだけ数える。
			"-a/old-other.jsonl": {
				content: transcript("old-other", "/work/other", "2026-08-01T00:00:00Z"),
			},
			"-b/plain.jsonl": {
				content: transcript("plain", "/work/plain", "2026-09-20T00:00:00Z"),
			},
			"-c/other.jsonl": {
				content: transcript("other", "/work/other", "2026-09-20T00:00:00Z"),
			},
		});
		const { git } = fakeGit({
			"/work/other": "https://github.com/acme/other",
		});
		const result = await scan(dir, git, 14);
		expect(ids(result)).toEqual([]);
		expect(result.notImported).toEqual({
			outOfRange: 2,
			outsideGit: 1,
			notSent: 1,
		});
		// repositoryを求めたsessionだけが、そのrepositoryの判定を持つ。範囲外とgitの外は持たない。
		expect(
			result.sessions.map((s) => [...s.touched].map(([r, d]) => [r, d.result])),
		).toEqual([[["github.com/acme/other", "not_assigned"]]]);
	});

	it("counts skipped lines and ignores other files", async () => {
		const dir = projects({
			"-work-web/s1.jsonl": {
				content: `{broken\n${transcript("s1", "/work/web", "2026-09-20T00:00:00Z")}[]\n`,
			},
			// 行を読めてもmodelの応答が無いfileは、読み飛ばしたfileに数えない。
			"-work-web/empty.jsonl": { content: "{broken\n" },
			"-work-web/notes.txt": { content: "x" },
			"-work-web/s1/subagents/agent-1.jsonl": {
				content: transcript("sub", "/work/web", "2026-09-20T00:00:00Z"),
			},
			"top-level.jsonl": {
				content: transcript("top", "/work/web", "2026-09-20T00:00:00Z"),
			},
		});
		const { git } = fakeGit({ "/work/web": "https://github.com/acme/web" });
		const result = await scan(dir, git);
		expect(ids(result)).toEqual(["s1"]);
		expect(result).toMatchObject({ skippedLines: 3, skippedFiles: 0 });
	});

	// Windowsではchmod 0o000がreadを拒否せず、rootは権限bitを無視して読めるため、どちらも開けないfileを作れない。
	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"counts unreadable files as skipped",
		async () => {
			const dir = projects({
				"-work-web/s1.jsonl": {
					content: transcript("s1", "/work/web", "2026-09-20T00:00:00Z"),
				},
				"-work-web/locked.jsonl": { content: "{}\n" },
			});
			chmodSync(join(dir, "-work-web/locked.jsonl"), 0o000);
			const { git } = fakeGit({ "/work/web": "https://github.com/acme/web" });
			const result = await scan(dir, git);
			expect(ids(result)).toEqual(["s1"]);
			expect(result).toMatchObject({ skippedLines: 0, skippedFiles: 1 });
		},
	);

	it("resolves each cwd once and orders sessions by start", async () => {
		const later = transcript("b", "/work/web", "2026-09-21T00:00:00Z").replace(
			"2026-09-01T00:00:00Z",
			"2026-09-02T00:00:00Z",
		);
		const dir = projects({
			"-work-web/b.jsonl": { content: later },
			"-work-web/a.jsonl": {
				content: transcript("a", "/work/web", "2026-09-20T00:00:00Z"),
			},
		});
		const { git, calls } = fakeGit({
			"/work/web": "https://github.com/acme/web",
		});
		const result = await scan(dir, git);
		expect(ids(result)).toEqual(["a", "b"]);
		expect(
			calls.filter((call) => call.includes("rev-parse --is-inside-work-tree")),
		).toHaveLength(1);
	});

	it("reads nothing when the projects directory does not exist", async () =>
		expect(await scan("/nonexistent/hf-projects", fakeGit({}).git)).toEqual({
			sessions: [],
			skippedLines: 0,
			skippedFiles: 0,
			notImported: { outOfRange: 0, outsideGit: 0, notSent: 0 },
		}));
});
