import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { SessionImportSchema } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import type { Decision } from "../../src/allow/decide.js";
import type { Identified } from "../../src/allow/state.js";
import { createLocator } from "../../src/import/attribution.js";
import { CODEX_PARSER_VERSION } from "../../src/import/rollout.js";
import { scanCodexSessions } from "../../src/import/sessions.js";
import type { ZstdRuntime } from "../../src/import/zstd.js";

const NOW = Date.parse("2026-09-27T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const isSessionImport = compileSchema(SessionImportSchema);
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

function rollout(id: string, cwd: string, endedAt: string, withTokens = true) {
	return (
		line({
			timestamp: "2026-01-01T00:00:00.000Z",
			type: "session_meta",
			payload: { id, cwd, git: { branch: "main" } },
		}) +
		line({
			timestamp: "2026-01-01T00:00:01.000Z",
			type: "turn_context",
			payload: { model: "gpt-a" },
		}) +
		line({
			timestamp: "2026-01-01T00:00:02.000Z",
			type: "response_item",
			payload: { type: "function_call", name: "shell_x", arguments: "SECRET" },
		}) +
		(withTokens
			? line({
					timestamp: endedAt,
					type: "event_msg",
					payload: {
						type: "token_count",
						info: {
							total_token_usage: {
								input_tokens: 10,
								cached_input_tokens: 4,
								output_tokens: 5,
							},
						},
					},
				})
			: line({ timestamp: endedAt, type: "event_msg", payload: { type: "x" } }))
	);
}

function codexHome(files: Record<string, string | Buffer>) {
	const dir = tempDir("hf-codex-");
	for (const [path, content] of Object.entries(files)) {
		const file = join(dir, "sessions", path);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, content);
	}
	return dir;
}

function fakeGit(remotes: Record<string, string>) {
	const git: RunGit = async (cwd, args) => {
		const remote = remotes[cwd];
		if (remote === undefined) return undefined;
		if (args[0] === "rev-parse") return "true";
		if (args[0] === "remote" && args.length === 1) return "origin";
		return remote;
	};
	return git;
}

const connected = new Set(["github.com/acme/web"]);
const decide = ({ repository }: Identified): Decision =>
	repository !== undefined && connected.has(repository)
		? { result: "send", workspaceId: "ws1", project: {}, repository }
		: {
				result: "not_assigned",
				workspaceId: undefined,
				project: undefined,
				repository,
			};
const scan = (codexDir: string, git: RunGit, days = 30, zstd?: ZstdRuntime) =>
	scanCodexSessions({
		codexDir,
		sinceMs: NOW - days * DAY,
		locator: createLocator(git),
		decide,
		...(zstd ? { zstd } : {}),
	});
const ids = (result: Awaited<ReturnType<typeof scan>>) =>
	result.sessions.flatMap((s) => (s.item ? [s.item.agent_session_id] : []));
const noZstd: ZstdRuntime = { decompress: undefined, version: "v18.20.8" };
const webGit = () => fakeGit({ "/work/web": "git@github.com:Acme/Web.git" });

describe("scanCodexSessions", () => {
	it("builds codex session imports without failures and without any body", async () => {
		const dir = codexHome({
			"2026/09/20/rollout-a.jsonl": rollout(
				"c1",
				"/work/web",
				"2026-09-20T00:00:00.000Z",
			),
		});
		const result = await scan(dir, webGit());
		expect(result).toMatchObject({
			skippedLines: 0,
			skippedFiles: 0,
			unextractable: [],
			compressed: 0,
			notImported: { outOfRange: 0, outsideGit: 0, notSent: 0 },
		});
		const items = result.sessions.map((s) => s.item);
		expect(items).toEqual([
			{
				agent: "codex",
				source: "import",
				agent_session_id: "c1",
				repository: "github.com/acme/web",
				branch: "main",
				started_at: "2026-01-01T00:00:00.000Z",
				ended_at: "2026-09-20T00:00:00.000Z",
				model: "gpt-a",
				input_tokens: 6,
				output_tokens: 5,
				cache_read_tokens: 4,
				// 応答ごとのtoken数を持たないrolloutでも、modelが1つならsessionの合計をそのmodelのものとする。
				models: [
					{
						model: "gpt-a",
						input_tokens: 6,
						output_tokens: 5,
						cache_read_tokens: 4,
					},
				],
				tool_calls: [{ tool: "shell_x", calls: 1 }],
				parser_version: CODEX_PARSER_VERSION,
			},
		]);
		for (const item of items) expect(isSessionImport(item)).toBe(true);
		expect(JSON.stringify(items)).not.toContain("SECRET");
	});

	it("treats a missing sessions directory as no sessions", async () => {
		const result = await scan(tempDir("hf-codex-empty-"), webGit());
		expect(result).toMatchObject({ sessions: [], skippedFiles: 0 });
	});

	it("sends only sessions that ended in the range in connected repositories", async () => {
		const dir = codexHome({
			"2026/09/20/rollout-in.jsonl": rollout(
				"in",
				"/work/web",
				"2026-09-20T00:00:00.000Z",
			),
			"2026/07/01/rollout-old.jsonl": rollout(
				"old",
				"/work/web",
				"2026-07-01T00:00:00.000Z",
			),
			"2026/09/20/rollout-other.jsonl": rollout(
				"other",
				"/work/other",
				"2026-09-20T00:00:00.000Z",
			),
		});
		const result = await scan(
			dir,
			fakeGit({
				"/work/web": "git@github.com:Acme/Web.git",
				"/work/other": "git@github.com:Acme/Other.git",
			}),
		);
		expect(ids(result)).toEqual(["in"]);
	});

	it("counts the sessions whose model or token usage cannot be read, only after the range and repository checks", async () => {
		const dir = codexHome({
			"2026/09/20/rollout-bad.jsonl": rollout(
				"bad",
				"/work/web",
				"2026-09-20T00:00:00.000Z",
				false,
			),
			"2026/09/20/rollout-bad-other.jsonl": rollout(
				"bad2",
				"/work/other",
				"2026-09-20T00:00:00.000Z",
				false,
			),
			"2026/07/01/rollout-bad-old.jsonl": rollout(
				"bad3",
				"/work/web",
				"2026-07-01T00:00:00.000Z",
				false,
			),
		});
		const result = await scan(
			dir,
			fakeGit({
				"/work/web": "git@github.com:Acme/Web.git",
				"/work/other": "git@github.com:Acme/Other.git",
			}),
		);
		expect(ids(result)).toEqual([]);
		expect(
			result.unextractable.map((u) => [u.repository, u.decision.result]).sort(),
		).toEqual([
			["github.com/acme/other", "not_assigned"],
			["github.com/acme/web", "send"],
		]);
		expect(result.notImported).toEqual({
			outOfRange: 1,
			outsideGit: 0,
			notSent: 1,
		});
	});

	it("counts each unimported rollout once under its first reason, including unreadable-model ones", async () => {
		const dir = codexHome({
			"2026/07/01/rollout-old.jsonl": rollout(
				"old",
				"/work/other",
				"2026-07-01T00:00:00.000Z",
			),
			"2026/09/20/rollout-plain.jsonl": rollout(
				"plain",
				"/work/plain",
				"2026-09-20T00:00:00.000Z",
			),
			"2026/09/20/rollout-other.jsonl": rollout(
				"other",
				"/work/other",
				"2026-09-20T00:00:00.000Z",
			),
			"2026/09/20/rollout-bad-other.jsonl": rollout(
				"bad",
				"/work/other",
				"2026-09-20T00:00:00.000Z",
				false,
			),
		});
		const result = await scan(
			dir,
			fakeGit({ "/work/other": "git@github.com:Acme/Other.git" }),
		);
		expect(ids(result)).toEqual([]);
		// 読めないsessionでも、送らないrepositoryなら送らない数に数える。
		expect(result.notImported).toEqual({
			outOfRange: 1,
			outsideGit: 1,
			notSent: 2,
		});
	});

	it("counts unreadable files and skipped lines, and the compressed rollouts in the range", async () => {
		const dir = codexHome({
			"2026/09/20/rollout-nometa.jsonl": line({
				timestamp: "2026-09-20T00:00:00.000Z",
				type: "turn_context",
				payload: { model: "m" },
			}),
			"2026/09/20/rollout-lines.jsonl": `oops\n${rollout("c2", "/work/web", "2026-09-20T00:00:00.000Z")}`,
			"2026/09/20/rollout-z.jsonl.zst": "binary",
			"2026/09/26/rollout-z2.jsonl.zst": "binary",
			"2026/01/01/rollout-zold.jsonl.zst": "binary",
		});
		const result = await scan(dir, webGit(), 30, noZstd);
		expect(result).toMatchObject({
			skippedFiles: 1,
			skippedLines: 1,
			compressed: 2,
		});
		expect(ids(result)).toEqual(["c2"]);
	});

	// correlation.md「Codexのrollout」: zlibがzstdを展開できれば`.jsonl.zst`も同じ規則で読む。
	describe("compressed rollouts", () => {
		const compressed = (text: string) => zstdCompressSync(Buffer.from(text));

		it("imports a compressed rollout like a plain one", async () => {
			const text = rollout("cz", "/work/web", "2026-09-20T00:00:00.000Z");
			const plain = await scan(
				codexHome({ "2026/09/20/rollout-p.jsonl": text }),
				webGit(),
			);
			const result = await scan(
				codexHome({ "2026/09/20/rollout-p.jsonl.zst": compressed(text) }),
				webGit(),
			);
			expect(result.sessions).toEqual(plain.sessions);
			expect(ids(result)).toEqual(["cz"]);
			expect(result.compressed).toBe(0);
		});

		it("reads only the plain rollout when both have the same name", async () => {
			const text = rollout("cz", "/work/web", "2026-09-20T00:00:00.000Z");
			const files = {
				"2026/09/20/rollout-p.jsonl": text,
				"2026/09/20/rollout-p.jsonl.zst": "binary",
			};
			const readable = await scan(codexHome(files), webGit());
			expect(readable).toMatchObject({ skippedFiles: 0, compressed: 0 });
			expect(readable.sessions).toHaveLength(1);
			const unreadable = await scan(codexHome(files), webGit(), 30, noZstd);
			expect(unreadable).toMatchObject({ skippedFiles: 0, compressed: 0 });
		});

		it("counts a compressed rollout that does not decompress as an unreadable file", async () => {
			const result = await scan(
				codexHome({ "2026/09/20/rollout-z.jsonl.zst": "binary" }),
				webGit(),
			);
			expect(result).toMatchObject({ skippedFiles: 1, compressed: 0 });
			expect(result.sessions).toEqual([]);
		});

		it("counts a compressed rollout modified before the range as out of range without reading it", async () => {
			const dir = codexHome({ "2026/08/01/rollout-z.jsonl.zst": "binary" });
			const file = join(dir, "sessions", "2026/08/01/rollout-z.jsonl.zst");
			const old = new Date(NOW - 40 * DAY);
			utimesSync(file, old, old);
			const result = await scan(dir, webGit());
			expect(result).toMatchObject({ skippedFiles: 0, compressed: 0 });
			expect(result.notImported.outOfRange).toBe(1);
		});

		it("counts an unreadable compressed rollout by its directory date, not as out of range", async () => {
			const dir = codexHome({ "2026/09/20/rollout-z.jsonl.zst": "binary" });
			const file = join(dir, "sessions", "2026/09/20/rollout-z.jsonl.zst");
			const old = new Date(NOW - 40 * DAY);
			utimesSync(file, old, old);
			const result = await scan(dir, webGit(), 30, noZstd);
			expect(result).toMatchObject({ skippedFiles: 0, compressed: 1 });
			expect(result.notImported.outOfRange).toBe(0);
		});
	});
});
