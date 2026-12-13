import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { storedToken } from "@harnessforce/test-support/api-token";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createImportGit } from "../../src/import/repository.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { fakeKeychain } from "../support/cli.js";
import {
	gitRepository,
	initializedHome,
	initializedKeychain,
	NOW,
	runImport,
	startImportServer,
	TOKEN_EXPIRY,
	transcript,
} from "./harness.js";

const NOT_LOGGED_IN =
	"You are not logged in to Harnessforce. Run `harnessforce login`\n";
const MISMATCH =
	"The Harnessforce destination differs from the one saved by `harnessforce login`. Run `harnessforce login` again\n";
const EXPIRED = "Your login has expired. Run `harnessforce login`\n";
const READ_FAILED =
	"Communication with Harnessforce failed. Run `harnessforce import` again\n";
const SEND_FAILED =
	"Communication with Harnessforce failed. Run `harnessforce import` again to resume importing\n";

async function setup(
	options: Parameters<typeof startImportServer>[0] = {},
	sessionCount = 1,
) {
	const hf = await startImportServer(options);
	const cwd = gitRepository();
	const sessions = Object.fromEntries(
		Array.from({ length: sessionCount }, (_, i) => [
			`s${String(i).padStart(3, "0")}`,
			transcript(`s${String(i).padStart(3, "0")}`, cwd),
		]),
	);
	const home = initializedHome(
		{
			HARNESSFORCE_URL: hf.appUrl,
			HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
			HARNESSFORCE_WORKSPACE_ID: "ws1",
		},
		sessions,
	);
	const keychain = initializedKeychain(hf.origin);
	const run = (deps: Parameters<typeof runImport>[0] = {}) =>
		runImport({
			homeDir: home.home,
			keychain: keychain.keychain,
			importGit: createImportGit(process.platform, process.env, process.cwd()),
			...deps,
		});
	return { hf, home, keychain, cwd, run };
}

// correlation.md「session import」: 記録の基点はmanaged settingsのfile、~/.claude/settings.jsonのenvの順に読み、
// processの環境変数のCLAUDE_CONFIG_DIRは読まない。
describe("harnessforce import record base", () => {
	function configDirWith(sessionId: string, cwd: string): string {
		const dir = tempDir("hf-config-");
		mkdirSync(join(dir, "projects", "-work-web"), { recursive: true });
		writeFileSync(
			join(dir, "projects", "-work-web", `${sessionId}.jsonl`),
			transcript(sessionId, cwd),
		);
		return dir;
	}

	function addUserEnv(home: string, extra: Record<string, string>) {
		const path = join(home, ".claude", "settings.json");
		const settings = JSON.parse(readFileSync(path, "utf8"));
		writeFileSync(
			path,
			JSON.stringify({ ...settings, env: { ...settings.env, ...extra } }),
		);
	}

	it("ignores CLAUDE_CONFIG_DIR from the process environment", async () => {
		const { hf, home, cwd, run } = await setup();
		const crafted = configDirWith("crafted", cwd);
		const settings = JSON.parse(
			readFileSync(join(home.home, ".claude", "settings.json"), "utf8"),
		);
		const r = await run({
			env: { ...settings.env, CLAUDE_CONFIG_DIR: crafted },
		});
		expect(r.err).toBe("");
		expect(r).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["s000"]]);
	});

	it("reads CLAUDE_CONFIG_DIR from ~/.claude/settings.json", async () => {
		const { hf, home, cwd, run } = await setup();
		addUserEnv(home.home, { CLAUDE_CONFIG_DIR: configDirWith("moved", cwd) });
		expect(await run()).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["moved"]]);
	});

	it("prefers CLAUDE_CONFIG_DIR from the managed settings file", async () => {
		const { hf, home, cwd, run } = await setup();
		addUserEnv(home.home, { CLAUDE_CONFIG_DIR: configDirWith("user", cwd) });
		const managed = managedDir({
			env: { CLAUDE_CONFIG_DIR: configDirWith("managed", cwd) },
		});
		expect(await run({ managedDir: managed })).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["managed"]]);
	});

	it("ignores a relative CLAUDE_CONFIG_DIR", async () => {
		const { hf, home, run } = await setup();
		addUserEnv(home.home, { CLAUDE_CONFIG_DIR: "relative/config" });
		expect(await run()).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["s000"]]);
	});
});

describe("harnessforce import", () => {
	it("sends connected sessions with the user key to the destinations saved by harnessforce login", async () => {
		const { hf, home, run } = await setup();
		expect(await run()).toEqual({
			code: 0,
			out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1\n",
			err: "",
		});
		expect(hf.requests.map((r) => r.path)).toEqual([
			"GET /app/api/v1/repositories",
			"GET /app/api/v1/workspace",
			"POST /ingest/v1/imports/sessions",
		]);
		expect(hf.requests[0]?.headers.authorization).toBe(
			"Bearer hf_at_ws1_current",
		);
		expect(hf.requests[2]?.headers.authorization).toBe("Bearer hf_ik_ws1_user");
		expect(hf.requests[2]?.body).toEqual([
			expect.objectContaining({
				agent: "claude_code",
				source: "import",
				agent_session_id: "s000",
				first_prompt_id: "prompt-s000",
				repository: "github.com/acme/web",
				branch: "eng-42-login",
				model: "claude-opus-5-5",
				input_tokens: 10,
				output_tokens: 2,
				cache_read_tokens: 7,
				cache_write_tokens: 3,
			}),
		]);
		expect(JSON.stringify(hf.requests)).not.toContain("SECRET");
		expect(home.readState()).toContain("s000");
	});

	describe("Codex rollouts", () => {
		const rolloutLine = (value: unknown) => `${JSON.stringify(value)}\n`;
		const rollout = (id: string, cwd: string, withTokens = true) =>
			rolloutLine({
				timestamp: "2026-09-20T00:00:00.000Z",
				type: "session_meta",
				payload: { id, cwd, git: { branch: "eng-42-login" } },
			}) +
			rolloutLine({
				timestamp: "2026-09-20T00:00:01.000Z",
				type: "turn_context",
				payload: { model: "gpt-5-codex" },
			}) +
			rolloutLine({
				timestamp: "2026-09-20T00:00:02.000Z",
				type: "response_item",
				payload: {
					type: "function_call",
					name: "apply_patch",
					arguments: "SECRET",
				},
			}) +
			(withTokens
				? rolloutLine({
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
					})
				: "");
		const writeCodex = (
			home: string,
			files: Record<string, string | Buffer>,
		) => {
			for (const [path, content] of Object.entries(files)) {
				const file = join(home, ".codex", "sessions", path);
				mkdirSync(join(file, ".."), { recursive: true });
				writeFileSync(file, content);
			}
		};

		it("sends the codex rollouts of connected repositories without failures or bodies and remembers them by agent", async () => {
			const { hf, home, cwd, run } = await setup();
			writeCodex(home.home, {
				"2026/09/20/rollout-c1.jsonl": rollout("c1", cwd),
			});
			expect(await run()).toEqual({
				code: 0,
				out: "Sessions imported: 2\nRepositories:\n  github.com/acme/web: workspace ws1: imported 2\n",
				err: "",
			});
			const lastBody = hf.requests.at(-1)?.body as { agent: string }[];
			const codex = lastBody.filter((item) => item.agent === "codex");
			expect(codex).toEqual([
				expect.objectContaining({
					agent: "codex",
					source: "import",
					agent_session_id: "c1",
					repository: "github.com/acme/web",
					branch: "eng-42-login",
					model: "gpt-5-codex",
					input_tokens: 6,
					output_tokens: 2,
					cache_read_tokens: 4,
					tool_calls: [{ tool: "apply_patch", calls: 1 }],
				}),
			]);
			expect(JSON.stringify(hf.requests)).not.toContain("SECRET");
			expect(home.readState()).toContain("codex:c1");
			expect(await run()).toMatchObject({
				out: "Sessions imported: 0\nSessions not imported: already sent 2\nRepositories:\n  github.com/acme/web: workspace ws1: already sent 2\n",
			});
		});

		it("imports a compressed codex rollout when node.js can decompress zstd", async () => {
			const { hf, home, cwd, run } = await setup();
			writeCodex(home.home, {
				"2026/09/20/rollout-c1.jsonl.zst": zstdCompressSync(
					Buffer.from(rollout("c1", cwd)),
				),
			});
			expect(await run()).toEqual({
				code: 0,
				out: "Sessions imported: 2\nRepositories:\n  github.com/acme/web: workspace ws1: imported 2\n",
				err: "",
			});
			const lastBody = hf.requests.at(-1)?.body as { agent: string }[];
			expect(lastBody.filter((item) => item.agent === "codex")).toEqual([
				expect.objectContaining({ agent_session_id: "c1" }),
			]);
		});

		it("reads only ~/.codex and ignores CODEX_HOME from the process environment", async () => {
			const { home, cwd, run } = await setup();
			const other = tempDir("hf-other-codex-");
			mkdirSync(join(other, "sessions", "2026", "09", "20"), {
				recursive: true,
			});
			writeFileSync(
				join(other, "sessions", "2026", "09", "20", "rollout-x.jsonl"),
				rollout("x", cwd),
			);
			writeCodex(home.home, {});
			expect(await run({ env: { CODEX_HOME: other } })).toMatchObject({
				out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1\n",
			});
		});

		it("reports the sessions whose model or token usage cannot be read and the compressed rollouts, without changing the exit code", async () => {
			const { home, cwd, run } = await setup();
			writeCodex(home.home, {
				"2026/09/20/rollout-bad.jsonl": rollout("bad", cwd, false),
				"2026/09/20/rollout-z.jsonl.zst": "binary",
			});
			expect(
				await run({ zstd: { decompress: undefined, version: "v18.20.8" } }),
			).toEqual({
				code: 0,
				out:
					"Did not import 1 Codex session(s) whose model or token count could not be read\n" +
					"Did not import 1 compressed Codex session record(s) because Node.js v18.20.8 cannot read them. Node.js 22.15 or later (23.8 or later on 23.x) can\n" +
					"Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1, model or token count unreadable 1\n",
				err: "",
			});
		});

		it("adds the Codex rollouts of unconnected repositories to the breakdown of Claude Code sessions", async () => {
			const { home, cwd, run } = await setup({
				repositories: () => ({
					status: 200,
					body: { items: [], next_cursor: null },
				}),
			});
			writeCodex(home.home, {
				"2026/09/20/rollout-c1.jsonl": rollout("c1", cwd),
			});
			expect(await run()).toEqual({
				code: 0,
				out:
					"Sessions imported: 0\n" +
					"Sessions not imported: only in repositories that are not sent 2\n" +
					"No GitHub repository is assigned to a project. Connect the GitHub App and assign repositories to a project in Harnessforce to import sessions with `harnessforce import`\nRepositories:\n  github.com/acme/web: not sent: not assigned to a project 2\n",
				err: "",
			});
		});

		it("does not say no record was found when only an unreadable rollout exists", async () => {
			const { home, cwd, run } = await setup();
			rmSync(join(home.home, ".claude", "projects"), { recursive: true });
			writeCodex(home.home, {
				"2026/09/20/rollout-bad.jsonl": rollout("bad", cwd, false),
			});
			expect(await run()).toEqual({
				code: 0,
				out:
					"Did not import 1 Codex session(s) whose model or token count could not be read\n" +
					"Sessions imported: 0\nRepositories:\n  github.com/acme/web: workspace ws1: model or token count unreadable 1\n",
				err: "",
			});
		});
	});

	it("does not send the same sessions twice", async () => {
		const { hf, run } = await setup();
		await run();
		expect(await run()).toMatchObject({
			code: 0,
			out: "Sessions imported: 0\nSessions not imported: already sent 1\nRepositories:\n  github.com/acme/web: workspace ws1: already sent 1\n",
		});
		expect(hf.sessionBodies()).toEqual([["s000"]]);
	});

	it("sends sessions already sent to another workspace to a newly initialized one", async () => {
		const { hf, home, run, keychain } = await setup();
		await run();
		// `ws2`へloginし直した端末。前のWorkspaceの写しは残らない。
		const other = initializedKeychain(hf.origin, ["ws1", "ws2"]);
		rmSync(join(home.home, ".harnessforce", "allow", "copies", "ws1.json"));
		writeFileSync(
			join(home.home, ".claude", "settings.json"),
			JSON.stringify({
				env: {
					HARNESSFORCE_URL: hf.appUrl,
					HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
					HARNESSFORCE_WORKSPACE_ID: "ws2",
				},
			}),
		);
		expect(await run({ keychain: other.keychain })).toMatchObject({
			code: 0,
			out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws2: imported 1\n",
		});
		expect(hf.requests.at(-1)?.headers.authorization).toBe(
			"Bearer hf_ik_ws2_user",
		);
		expect(hf.sessionBodies()).toEqual([["s000"], ["s000"]]);
		expect(keychain.writes).toEqual([]);
	});

	it("prefers the shell environment over user settings", async () => {
		const { hf, run } = await setup();
		const shell = await startImportServer();
		const keychain = initializedKeychain(shell.origin);
		await run({
			keychain: keychain.keychain,
			env: {
				HARNESSFORCE_URL: shell.appUrl,
				HARNESSFORCE_ENDPOINT: shell.ingestUrl,
			},
		});
		expect(hf.requests).toEqual([]);
		expect(shell.sessionBodies()).toEqual([["s000"]]);
	});

	it("uses the build default when the user settings hold an empty connection URL", async () => {
		const hf = await startImportServer();
		const home = initializedHome(
			{
				HARNESSFORCE_URL: "",
				HARNESSFORCE_ENDPOINT: hf.ingestUrl,
				HARNESSFORCE_WORKSPACE_ID: "ws1",
			},
			{ s000: transcript("s000", gitRepository()) },
		);
		expect(
			await runImport({
				homeDir: home.home,
				keychain: initializedKeychain(hf.origin).keychain,
				defaultUrl: hf.appUrl,
				importGit: createImportGit(
					process.platform,
					process.env,
					process.cwd(),
				),
			}),
		).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["s000"]]);
	});

	it("reads every page of connected repositories", async () => {
		const { hf, run } = await setup({
			repositories: (cursor) => ({
				status: 200,
				body:
					cursor === "p2"
						? {
								items: [{ repository: "github.com/acme/web" }],
								next_cursor: null,
							}
						: {
								items: Array.from({ length: 100 }, (_, i) => ({
									repository: `github.com/acme/r${i}`,
								})),
								next_cursor: "p2",
							},
			}),
		});
		expect(await run()).toMatchObject({ code: 0 });
		expect(hf.sessionBodies()).toEqual([["s000"]]);
	});

	it("sends nothing for repositories that are not connected and sessions outside the window", async () => {
		const { hf, run } = await setup({
			repositories: () => ({
				status: 200,
				body: { items: [], next_cursor: null },
			}),
		});
		expect(await run()).toMatchObject({ code: 0 });
		const narrow = await setup({
			workspace: { status: 200, body: { session_import_days: 5 } },
		});
		expect(await narrow.run()).toMatchObject({ code: 0 });
		expect([...hf.sessionBodies(), ...narrow.hf.sessionBodies()]).toEqual([]);
	});

	describe("explains the sessions it did not import", () => {
		const NO_REPOSITORIES = {
			repositories: () => ({
				status: 200,
				body: { items: [], next_cursor: null },
			}),
		};

		it("names the missing GitHub App connection when the Workspace has no connected repository", async () => {
			const { hf, run } = await setup(NO_REPOSITORIES);
			expect(await run()).toEqual({
				code: 0,
				out:
					"Sessions imported: 0\n" +
					"Sessions not imported: only in repositories that are not sent 1\n" +
					"No GitHub repository is assigned to a project. Connect the GitHub App and assign repositories to a project in Harnessforce to import sessions with `harnessforce import`\nRepositories:\n  github.com/acme/web: not sent: not assigned to a project 1\n",
				err: "",
			});
			expect(hf.sessionBodies()).toEqual([]);
		});

		it("asks to connect the session's repository when other repositories are connected", async () => {
			const { run } = await setup({
				repositories: () => ({
					status: 200,
					body: {
						items: [{ repository: "github.com/acme/other" }],
						next_cursor: null,
					},
				}),
			});
			expect(await run()).toEqual({
				code: 0,
				out:
					"Sessions imported: 0\n" +
					"Sessions not imported: only in repositories that are not sent 1\n" +
					"The session's repository is not assigned to a project. Connect it to the GitHub App and assign it to a project in Harnessforce to import it with `harnessforce import`\nRepositories:\n  github.com/acme/web: not sent: not assigned to a project 1\n",
				err: "",
			});
		});

		it("counts the sessions outside the window", async () => {
			const { run } = await setup({
				workspace: { status: 200, body: { session_import_days: 5 } },
			});
			expect(await run()).toEqual({
				code: 0,
				out: "Sessions imported: 0\nSessions not imported: outside the period 1\n",
				err: "",
			});
		});

		it("counts the sessions that were already imported", async () => {
			const { run } = await setup();
			await run();
			expect(await run()).toEqual({
				code: 0,
				out: "Sessions imported: 0\nSessions not imported: already sent 1\nRepositories:\n  github.com/acme/web: workspace ws1: already sent 1\n",
				err: "",
			});
		});

		it("counts the sessions outside a git repository and lists the reasons in a fixed order", async () => {
			const { home, run } = await setup();
			await run();
			const plain = tempDir("hf-plain-");
			writeFileSync(
				join(home.home, ".claude", "projects", "-work-web", "plain.jsonl"),
				transcript("plain", plain),
			);
			expect(await run()).toEqual({
				code: 0,
				out: "Sessions imported: 0\nSessions not imported: already sent 1, outside a git repository 1\nRepositories:\n  github.com/acme/web: workspace ws1: already sent 1\n",
				err: "",
			});
		});

		it("says there is nothing to import when no session record exists", async () => {
			const { home, run } = await setup();
			rmSync(join(home.home, ".claude", "projects"), { recursive: true });
			expect(await run()).toEqual({
				code: 0,
				out: "Sessions imported: 0\nNo session records to import were found\n",
				err: "",
			});
		});
	});

	describe("stops before sending and keeps the state file", () => {
		it("when the keychain is unavailable, without suggesting harnessforce login", async () => {
			const { hf, home, run } = await setup();
			expect(
				await run({ keychain: fakeKeychain({ available: false }).keychain }),
			).toEqual({
				code: 1,
				out: "",
				err: "The OS keychain is unavailable, so the ingest key cannot be saved\n",
			});
			expect(hf.requests).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});

		it("when neither Linux store can be used, adding the Linux guidance", async () => {
			const { hf, run } = await setup();
			expect(
				await run({
					keychain: fakeKeychain({
						available: false,
						unavailableHint: "linux hint",
					}).keychain,
				}),
			).toEqual({
				code: 1,
				out: "",
				err: "The OS keychain is unavailable, so the ingest key cannot be saved. linux hint\n",
			});
			expect(hf.requests).toEqual([]);
		});

		// harnessforce runと同じく、使えるかを確かめられないkeychainも使えないものとして扱う。
		it("when the keychain cannot tell whether it is available", async () => {
			const { hf, home, run } = await setup();
			expect(
				await run({
					keychain: fakeKeychain({ failAvailability: true }).keychain,
				}),
			).toEqual({
				code: 1,
				out: "",
				err: "The OS keychain is unavailable, so the ingest key cannot be saved\n",
			});
			expect(hf.requests).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});

		it.each([
			["the api token is missing", "ws1:api-token", NOT_LOGGED_IN],
			["the user ingest key is missing", "ws1:ingest-key", NOT_LOGGED_IN],
			["no origin was pinned", "ws1:ingest-origin", MISMATCH],
			["no connection origin was pinned", "ws1:url-origin", MISMATCH],
		])("when %s", async (_, account, message) => {
			const { hf, home, run, keychain } = await setup();
			keychain.items.delete(account);
			expect(await run()).toEqual({ code: 1, out: "", err: message });
			expect(hf.requests).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});

		// harnessforce runと同じく、空のkeyはkeyが無いものとする。
		it("when the user ingest key is empty", async () => {
			const { hf, home, run, keychain } = await setup();
			keychain.items.set("ws1:ingest-key", "");
			expect(await run()).toEqual({ code: 1, out: "", err: NOT_LOGGED_IN });
			expect(hf.requests).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});

		it("when there is no workspace or ingest endpoint", async () => {
			const hf = await startImportServer();
			const keychain = initializedKeychain(hf.origin);
			const envs: Record<string, string>[] = [
				{ HARNESSFORCE_ENDPOINT: hf.ingestUrl },
				{ HARNESSFORCE_WORKSPACE_ID: "ws1" },
			];
			for (const env of envs) {
				const home = initializedHome({ HARNESSFORCE_URL: hf.appUrl, ...env });
				expect(
					await runImport({ homeDir: home.home, keychain: keychain.keychain }),
				).toEqual({ code: 1, out: "", err: NOT_LOGGED_IN });
			}
			expect(hf.requests).toEqual([]);
		});

		// correlation.md「CLIの宛先の決め方」をharnessforce runと同じ関数で決める。空のuser settingsの値は無いものとする。
		it("when the user settings hold an empty ingest endpoint", async () => {
			const hf = await startImportServer();
			const keychain = initializedKeychain(hf.origin);
			const home = initializedHome({
				HARNESSFORCE_URL: hf.appUrl,
				HARNESSFORCE_ENDPOINT: "",
				HARNESSFORCE_WORKSPACE_ID: "ws1",
			});
			expect(
				await runImport({ homeDir: home.home, keychain: keychain.keychain }),
			).toEqual({ code: 1, out: "", err: NOT_LOGGED_IN });
			expect(hf.requests).toEqual([]);
		});

		it("when the ingest endpoint points to another origin than harnessforce login pinned", async () => {
			const { hf, home, run } = await setup();
			expect(
				await run({
					env: { HARNESSFORCE_ENDPOINT: "https://attacker.example.test" },
				}),
			).toEqual({ code: 1, out: "", err: MISMATCH });
			expect(hf.requests).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});

		// repositoryのsettingsの`env`が書き換えたHARNESSFORCE_URLへApiTokenを送らない。
		it("when the connection URL points to another origin than harnessforce login pinned", async () => {
			const { home, run } = await setup();
			await run();
			const state = home.readState();
			const fetched: string[] = [];
			expect(
				await run({
					env: { HARNESSFORCE_URL: "https://attacker.example.test" },
					fetch: (url, init) => {
						fetched.push(String(url));
						return fetch(url, init);
					},
				}),
			).toEqual({ code: 1, out: "", err: MISMATCH });
			expect(fetched).toEqual([]);
			expect(home.readState()).toBe(state);
		});

		it.each([
			["ingest endpoint", "HARNESSFORCE_ENDPOINT"],
			["connection URL", "HARNESSFORCE_URL"],
		])("when the %s is not allowed", async (_, name) => {
			const { hf, run } = await setup();
			expect(
				await run({ env: { [name]: "http://ingest.example.test" } }),
			).toEqual({
				code: 1,
				out: "",
				err: "The connection URL is invalid\n",
			});
			expect(hf.requests).toEqual([]);
		});

		it.each([
			[
				"the repository list is unauthorized",
				{ repositories: () => ({ status: 401 }) },
				EXPIRED,
			],
			[
				"the workspace is unauthorized",
				{ workspace: { status: 401 } },
				EXPIRED,
			],
			[
				"the repository list fails",
				{ repositories: () => ({ status: 500 }) },
				READ_FAILED,
			],
			[
				"a later repository page fails",
				{
					repositories: (cursor: string | null) =>
						cursor
							? { status: 503 }
							: { status: 200, body: { items: [], next_cursor: "p2" } },
				},
				READ_FAILED,
			],
		])("when %s", async (_, options, err) => {
			const { hf, home, run } = await setup(options);
			expect(await run()).toEqual({ code: 1, out: "", err });
			expect(hf.sessionBodies()).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});
	});

	// correlation.md「ApiTokenの失効」。
	describe("ApiToken refresh", () => {
		it("refreshes on a 401, retries and stores the new pair", async () => {
			const { hf, keychain, run } = await setup({
				unauthorizedTokens: ["hf_at_ws1_current"],
			});
			expect(await run()).toMatchObject({ code: 0 });
			expect(hf.sessionBodies()).toEqual([["s000"]]);
			expect(keychain.items.get("ws1:api-token")).toBe(
				storedToken("ws1", "refreshed", TOKEN_EXPIRY),
			);
			expect(
				hf.requests
					.filter((r) => r.path.startsWith("GET /app/api/v1/repositories"))
					.map((r) => r.headers.authorization),
			).toEqual(["Bearer hf_at_ws1_current", "Bearer hf_at_ws1_refreshed"]);
		});

		it("refreshes an expired access token before reading", async () => {
			const { hf, keychain, run } = await setup();
			keychain.items.set(
				"ws1:api-token",
				storedToken("ws1", "current", {
					...TOKEN_EXPIRY,
					accessToken: new Date(NOW).toISOString(),
				}),
			);
			expect(await run()).toMatchObject({ code: 0 });
			expect(hf.requests[0]?.path).toBe(
				"GET /.well-known/oauth-authorization-server/app",
			);
			expect(
				hf.requests.find((r) => r.path.startsWith("GET /app/api/v1/"))?.headers
					.authorization,
			).toBe("Bearer hf_at_ws1_refreshed");
		});

		it("stops as expired without sending when the refresh is rejected", async () => {
			const { hf, home, run } = await setup({
				unauthorizedTokens: ["hf_at_ws1_current"],
				refresh: { status: 400, body: { error: "invalid_grant" } },
			});
			expect(await run()).toEqual({ code: 1, out: "", err: EXPIRED });
			expect(hf.sessionBodies()).toEqual([]);
			expect(home.readState()).toBeUndefined();
		});

		it("treats an ApiToken stored by an older harnessforce login as missing", async () => {
			const { hf, keychain, run } = await setup();
			keychain.items.set("ws1:api-token", "hf_at_ws1_plain");
			expect(await run()).toEqual({ code: 1, out: "", err: NOT_LOGGED_IN });
			expect(hf.requests).toEqual([]);
		});
	});

	it("tells to run harnessforce login when the ingest key is revoked", async () => {
		const { home, run } = await setup({ ingest: [{ status: 401 }] });
		expect(await run()).toEqual({
			code: 1,
			out: "",
			err: "Your ingest key has been revoked. Run `harnessforce login`\n",
		});
		expect(home.readState()).toBeUndefined();
	});

	it("resumes from the failed batch after 429 persists through three resends", async () => {
		const busy = { status: 429, headers: { "retry-after": "2" } };
		const { hf, run } = await setup(
			{
				ingest: [
					{ status: 200, body: { accepted: 100, rejected: [] } },
					busy,
					busy,
					busy,
					busy,
				],
			},
			150,
		);
		const sleeps: number[] = [];
		expect(
			await run({
				sleep: async (ms) => {
					sleeps.push(ms);
				},
			}),
		).toEqual({ code: 1, out: "", err: SEND_FAILED });
		expect(sleeps).toEqual([2000, 2000, 2000]);
		expect(await run()).toMatchObject({
			code: 0,
			out: "Sessions imported: 50\nSessions not imported: already sent 100\nRepositories:\n  github.com/acme/web: workspace ws1: imported 50, already sent 100\n",
		});
		expect(hf.sessionBodies().map((b) => b.length)).toEqual([
			100, 50, 50, 50, 50, 50,
		]);
	});

	it("keeps sessions accepted before a 500 and does not resend them", async () => {
		const { hf, run } = await setup(
			{
				ingest: [
					{ status: 200, body: { accepted: 100, rejected: [] } },
					{ status: 500 },
				],
			},
			150,
		);
		expect(await run()).toEqual({ code: 1, out: "", err: SEND_FAILED });
		await run();
		expect(hf.sessionBodies().map((b) => b.length)).toEqual([100, 50, 50]);
	});

	it("leaves sessions dropped by the monthly limit for the next import", async () => {
		const { hf, run } = await setup(
			{
				ingest: [
					{
						status: 200,
						body: {
							accepted: 98,
							rejected: [
								{ index: 3, reason: "monthly_event_limit" },
								{ index: 4, reason: "monthly_event_limit" },
							],
						},
					},
				],
			},
			150,
		);
		expect(await run()).toEqual({
			code: 1,
			out: "",
			err: "Could not import 52 session(s) because the monthly event limit was reached. Run `harnessforce import` again after the limit is lifted to resume importing\n",
		});
		expect(await run()).toMatchObject({
			code: 0,
			out: "Sessions imported: 52\nSessions not imported: already sent 98\nRepositories:\n  github.com/acme/web: workspace ws1: imported 52, already sent 98\n",
		});
		expect(hf.sessionBodies()[1]?.slice(0, 2)).toEqual(["s003", "s004"]);
	});

	it("reports a read-only workspace", async () => {
		const { run } = await setup({
			ingest: [
				{
					status: 200,
					body: {
						accepted: 0,
						rejected: [{ index: 0, reason: "workspace_read_only" }],
					},
				},
			],
		});
		expect(await run()).toMatchObject({
			code: 1,
			err: "Could not import 1 session(s) because the Workspace is view-only. Run `harnessforce import` again after view-only mode is lifted to resume importing\n",
		});
	});

	it("does not resend sessions rejected by the schema and still succeeds", async () => {
		const { hf, home, run } = await setup({
			ingest: [
				{
					status: 200,
					body: {
						accepted: 0,
						rejected: [{ index: 0, reason: "invalid: model" }],
					},
				},
			],
		});
		const broken = `{broken\n`;
		writeFileSync(
			join(home.home, ".claude/projects/-work-web/broken.jsonl"),
			broken,
		);
		expect(await run()).toEqual({
			code: 0,
			out: "Skipped 1 unreadable line(s) and 0 unreadable file(s)\nSessions imported: 0\nCould not import 1 session(s) because their format is invalid\nRepositories:\n  github.com/acme/web: workspace ws1: invalid format 1\n",
			err: "",
		});
		await run();
		expect(hf.sessionBodies()).toEqual([["s000"]]);
	});

	it("stops when the state file cannot be saved", async () => {
		const { home, run } = await setup();
		// fileを書けないように、同じ名前のdirectoryを置く。
		mkdirSync(join(home.home, ".harnessforce", "import-state.json"));
		expect(await run()).toEqual({
			code: 1,
			out: "",
			err: "Could not save the import state\n",
		});
	});
});

// client-collection-control.md「CLI」: importは、hookと同じ判定の関数で対象のsessionを選ぶ。
describe("harnessforce import and the decision of this machine", () => {
	// 割り当てはあるが、この端末の判断で送らないrepository。割り当てを促す案内は示さない。
	const NOT_SENT = (reason: string) =>
		"Sessions imported: 0\n" +
		"Sessions not imported: only in repositories that are not sent 1\n" +
		`Repositories:\n  github.com/acme/web: not sent: ${reason} 1\n`;

	it("does not import the sessions of a repository this machine excluded", async () => {
		const { hf, home, run } = await setup();
		mergeDeviceConfig(home.home, {
			exclude_repositories: { ws1: ["github.com/acme/web"] },
		});
		expect(await run()).toEqual({
			code: 0,
			out: NOT_SENT("excluded on this machine"),
			err: "",
		});
		expect(hf.sessionBodies()).toEqual([]);
	});

	it("does not import the sessions of a project this machine did not agree to", async () => {
		const { hf, home, run } = await setup({
			repositories: () => ({
				status: 200,
				body: {
					items: [
						{
							repository: "github.com/acme/web",
							project_id: "p-eng",
							project_key: "ENG",
						},
					],
					next_cursor: null,
				},
			}),
		});
		writeFileSync(
			join(home.home, ".harnessforce", "config.json"),
			JSON.stringify({
				format_version: 1,
				preset: "team",
				agents: ["claude_code"],
				require_link: false,
				include_projects: { ws1: ["p-other"] },
			}),
		);
		expect((await run()).out).toBe(
			NOT_SENT("project not agreed to on this machine"),
		);
		expect(hf.sessionBodies()).toEqual([]);
	});

	it("imports nothing and says why on a machine that selected no agent", async () => {
		const { hf, home, run } = await setup();
		writeFileSync(
			join(home.home, ".harnessforce", "config.json"),
			JSON.stringify({ format_version: 1, preset: "team", agents: [] }),
		);
		const result = await run();
		expect(result.code).not.toBe(0);
		expect(result.err).toContain("Nothing was imported: ");
		expect(hf.sessionBodies()).toEqual([]);
	});

	// 一覧の取得が401で拒否されたWorkspaceの写しは消す（「写しの鮮度」）。
	it("deletes the copy when the list of repositories is refused with 401", async () => {
		const { home, run } = await setup({
			unauthorizedTokens: ["hf_at_ws1_current", "hf_at_ws1_refreshed"],
		});
		const copy = join(
			home.home,
			".harnessforce",
			"allow",
			"copies",
			"ws1.json",
		);
		expect(existsSync(copy)).toBe(true);
		expect((await run()).code).not.toBe(0);
		expect(existsSync(copy)).toBe(false);
	});
});

// correlation.md「sessionの作業位置」: mainで始め、途中でbranchを切ったsessionの作業位置を送る。
describe("harnessforce import work locations", () => {
	const row = (value: Record<string, unknown>) =>
		`${JSON.stringify({ sessionId: "s1", ...value })}\n`;
	// mainで始め、途中でissue-7を切って作業したsession。
	const branchedMidway = (cwd: string) =>
		row({
			type: "user",
			cwd,
			gitBranch: "main",
			timestamp: "2026-09-20T00:00:00Z",
			message: { role: "user", content: "SECRET prompt" },
		}) +
		row({
			type: "assistant",
			cwd,
			gitBranch: "main",
			timestamp: "2026-09-20T00:01:00Z",
			message: {
				id: "m1",
				model: "claude-opus-5-5",
				usage: { input_tokens: 10, output_tokens: 2 },
				content: [{ type: "text", text: "SECRET response" }],
			},
		}) +
		row({
			type: "assistant",
			cwd,
			gitBranch: "issue-7",
			timestamp: "2026-09-20T00:30:00Z",
			message: {
				id: "m2",
				model: "claude-opus-5-5",
				usage: { input_tokens: 10, output_tokens: 2 },
				content: [{ type: "text", text: "SECRET response" }],
			},
		});

	async function setupBranched(
		options: Parameters<typeof startImportServer>[0] = {},
		transcript = branchedMidway,
	) {
		const hf = await startImportServer(options);
		const cwd = gitRepository();
		const home = initializedHome(
			{
				HARNESSFORCE_URL: hf.appUrl,
				HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
				HARNESSFORCE_WORKSPACE_ID: "ws1",
			},
			{ s1: transcript(cwd) },
		);
		const keychain = initializedKeychain(hf.origin);
		const run = (
			deps: Parameters<typeof runImport>[0] = {},
			args: string[] = [],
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
		const locationRequests = () =>
			hf.requests.filter(
				(r) => r.path === "POST /ingest/v1/sessions/locations",
			);
		return { hf, home, run, locationRequests };
	}

	it("sends the branches the session worked on with the user key after the session", async () => {
		const { hf, run, locationRequests } = await setupBranched();
		expect(await run()).toEqual({
			code: 0,
			out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1\n",
			err: "",
		});
		expect(hf.requests.map((r) => r.path).slice(-2)).toEqual([
			"POST /ingest/v1/imports/sessions",
			"POST /ingest/v1/sessions/locations",
		]);
		// 登録はsessionの開始時点のbranchを持つ。
		expect(hf.requests.at(-2)?.body).toEqual([
			expect.objectContaining({ agent_session_id: "s1", branch: "main" }),
		]);
		const [request] = locationRequests();
		expect(request?.headers.authorization).toBe("Bearer hf_ik_ws1_user");
		expect(request?.body).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s1",
				locations: [
					{ repository: "github.com/acme/web", branch: "main" },
					{ repository: "github.com/acme/web", branch: "issue-7" },
				],
			},
		]);
		expect(JSON.stringify(request?.body)).not.toContain(hf.origin);
		expect(JSON.stringify(hf.requests)).not.toContain("SECRET");
	});

	it("sends the branches of the repository the session came back to and nothing of a directory outside git", async () => {
		// mainで始め、gitの外のdirectoryでother-featureの行を残し、開始時点のcwdへ戻ってeng-7で作業したsession。
		const movedOut = (cwd: string) =>
			row({
				type: "user",
				cwd,
				gitBranch: "main",
				timestamp: "2026-09-20T00:00:00Z",
				message: { role: "user", content: "x" },
			}) +
			row({
				type: "assistant",
				cwd: "/other/repo",
				gitBranch: "other-feature",
				timestamp: "2026-09-20T00:10:00Z",
				message: {
					id: "m1",
					model: "claude-opus-5-5",
					usage: { input_tokens: 10, output_tokens: 2 },
					content: [{ type: "text", text: "x" }],
				},
			}) +
			row({
				type: "assistant",
				cwd,
				gitBranch: "eng-7",
				timestamp: "2026-09-20T00:30:00Z",
				message: {
					id: "m2",
					model: "claude-opus-5-5",
					usage: { input_tokens: 10, output_tokens: 2 },
					content: [{ type: "text", text: "x" }],
				},
			});
		const { hf, run, locationRequests } = await setupBranched({}, movedOut);
		expect(await run()).toEqual({
			code: 0,
			out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1\n",
			err: "",
		});
		expect(locationRequests().map((r) => r.body)).toEqual([
			[
				{
					agent: "claude_code",
					agent_session_id: "s1",
					locations: [
						{ repository: "github.com/acme/web", branch: "main" },
						{ repository: "github.com/acme/web", branch: "eng-7" },
					],
				},
			],
		]);
		expect(JSON.stringify(hf.requests)).not.toContain("other-feature");
	});

	it("sends the work locations again for sessions already imported", async () => {
		const { run, locationRequests } = await setupBranched();
		await run();
		expect(await run()).toEqual({
			code: 0,
			out: "Sessions imported: 0\nSessions not imported: already sent 1\nRepositories:\n  github.com/acme/web: workspace ws1: already sent 1\n",
			err: "",
		});
		expect(locationRequests().map((r) => r.body)).toEqual([
			locationRequests()[0]?.body,
			locationRequests()[0]?.body,
		]);
	});

	it("resends the work locations after 429", async () => {
		const { run, locationRequests } = await setupBranched({
			locations: [{ status: 429, headers: { "retry-after": "1" } }],
		});
		const sleeps: number[] = [];
		expect(
			await run({
				sleep: async (ms) => {
					sleeps.push(ms);
				},
			}),
		).toMatchObject({ code: 0, err: "" });
		expect(sleeps).toEqual([1000]);
		expect(locationRequests()).toHaveLength(2);
	});

	it("sends no work locations when the sessions could not be sent", async () => {
		const { run, locationRequests } = await setupBranched({
			ingest: [{ status: 500 }],
		});
		expect(await run()).toEqual({ code: 1, out: "", err: SEND_FAILED });
		expect(locationRequests()).toEqual([]);
	});

	it("deletes the copy and says the key was revoked when the work locations are refused with 401", async () => {
		const { home, run } = await setupBranched({
			locations: [{ status: 401 }],
		});
		const copy = join(
			home.home,
			".harnessforce",
			"allow",
			"copies",
			"ws1.json",
		);
		expect(existsSync(copy)).toBe(true);
		expect(await run()).toEqual({
			code: 1,
			out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1\n",
			err: "Your ingest key has been revoked. Run `harnessforce login`\n",
		});
		expect(existsSync(copy)).toBe(false);
	});

	it("keeps the breakdown of the sent sessions in --json when the work locations are not accepted", async () => {
		const { run } = await setupBranched({ locations: [{ status: 500 }] });
		const result = await run({}, ["--json"]);
		expect(result.code).toBe(1);
		expect(JSON.parse(result.out).workspaces).toMatchObject([
			{ workspace_id: "ws1", imported: 1 },
		]);
	});

	it("fails so that the next import sends them again when the work locations are not accepted", async () => {
		const { run } = await setupBranched({ locations: [{ status: 500 }] });
		expect(await run()).toEqual({
			code: 1,
			out: "Sessions imported: 1\nRepositories:\n  github.com/acme/web: workspace ws1: imported 1\n",
			err: SEND_FAILED,
		});
	});
});
