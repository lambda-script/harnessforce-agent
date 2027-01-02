import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	readLocationState,
	writeLocationState,
} from "@harnessforce/agent-core/work-location";
import { storedToken } from "@harnessforce/test-support/api-token";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	holdSessionStart,
	readSessionAttribution,
} from "../../src/allow/attribution.js";
import { REFRESH_ARGS } from "../../src/allow/engine.js";
import type { CliDeps } from "../../src/main.js";
import {
	initializedHome,
	initializedKeychain,
	NOW,
	startImportServer,
} from "../import/harness.js";
import { issueBody, startReadApi, TOKEN_EXPIRY } from "../run/read-api.js";
import {
	allowRepositories,
	fakeGit,
	mergeDeviceConfig,
	recordSentSession,
	writeAllowCopy,
} from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// client-collection-control.md「CLI」「hookの送信」「判定の結果」: 判定のcommand。

const WEB = "github.com/acme/web";
const OTHER = "github.com/acme/other";
const DIRS = {
	"/work/web": "git@github.com:Acme/Web.git",
	"/work/other": "git@github.com:acme/other.git",
	"/work/gitlab": "git@gitlab.com:acme/web.git",
};
const ENV = { HARNESSFORCE_ENDPOINT: "https://ingest.example.test/base" };
const NOT_ASSIGNED_LINE =
	"Harnessforce is not sending this session: this repository is not assigned to a Project. Run `harnessforce link`";
// SessionStartの1行は、判定が後から`send`になりうるsessionを端末で保留していることを示す。
const HELD_NOT_ASSIGNED_LINE =
	"Harnessforce is not sending this session yet: this repository is not assigned to a Project. This machine holds the start, work locations and commits of the session for 7 days and sends them once this repository can be sent; `harnessforce import` brings in its cost. Run `harnessforce link`";

const keychain = () =>
	fakeKeychain({
		items: {
			"ws1:ingest-key": "hf_ik_ws1_user",
			"ws1:ingest-origin": "https://ingest.example.test",
		},
	}).keychain;

function allowedHome(
	repositories: Parameters<typeof allowRepositories>[2] = [WEB],
) {
	const home = tempDir("hf-allow-home-");
	allowRepositories(home, "ws1", repositories);
	return home;
}

const run = (argv: string[], deps: Partial<CliDeps> = {}) =>
	runCli(argv, {
		env: ENV,
		git: fakeGit(DIRS) as never,
		hookGit: fakeGit(DIRS) as never,
		keychain: keychain(),
		...deps,
	});

const start = (home: string, cwd: string, deps: Partial<CliDeps> = {}) =>
	run(
		[
			"allow",
			"--agent",
			"claude_code",
			"--session-start",
			"--session-id",
			"s-1",
			"--cwd",
			cwd,
		],
		{ homeDir: home, ...deps },
	);

const later = (home: string, repositories: string[] = [], sessionId = "s-1") =>
	run(
		[
			"allow",
			"--agent",
			"claude_code",
			"--session-id",
			sessionId,
			...repositories.flatMap((repository) => ["--repository", repository]),
		],
		{ homeDir: home },
	);

describe("harnessforce check", () => {
	it("prints the result, the repository and the workspace of a repository that is sent", async () =>
		expect(
			await run(["check"], { homeDir: allowedHome(), cwd: "/work/web" }),
		).toEqual({
			code: 0,
			out: `send: sending\nRepository: ${WEB}\nWorkspace: ws1\n`,
			err: "",
		}));

	it("exits with 6 and names the next command for a repository that is not sent", async () =>
		expect(
			await run(["check"], { homeDir: allowedHome(), cwd: "/work/other" }),
		).toEqual({
			code: 6,
			out: `not_assigned: this repository is not assigned to a Project\nRepository: ${OTHER}\nNext: harnessforce link\n`,
			err: "",
		}));

	// client-collection-control.md「Workspaceと端末」: login済みのWorkspaceは、写しが無くても数える。数えなければ、
	// 2つのWorkspaceが割り当てたrepositoryが、写しの残った片方へ送られる。
	it("does not send while a workspace this machine logged in to has no copy", async () => {
		const home = allowedHome();
		mergeDeviceConfig(home, { logged_in_workspaces: ["ws0", "ws1"] });
		expect(
			(await run(["check"], { homeDir: home, cwd: "/work/web" })).out,
		).toContain("copy_stale");
	});

	it("does not send when the list of the workspaces this machine logged in to is unreadable", async () => {
		const home = allowedHome();
		mergeDeviceConfig(home, { logged_in_workspaces: "ws1" });
		expect(
			(await run(["check"], { homeDir: home, cwd: "/work/web" })).out,
		).toContain("not_logged_in");
	});

	// keyを拒否されたWorkspaceの写しは、次のloginまで取得されない。helperは、来ない写しを待たない。
	it("waits for a first copy only of a workspace whose key the ingest did not refuse", async () => {
		const waits = async (isRejected: boolean) => {
			const home = allowedHome();
			mergeDeviceConfig(home, { logged_in_workspaces: ["ws0", "ws1"] });
			if (isRejected) {
				const dir = join(home, ".harnessforce", "allow", "rejected");
				mkdirSync(dir, { recursive: true });
				writeFileSync(join(dir, "ws0.json"), "");
			}
			let slept = 0;
			const helper = await run(["otel-headers"], {
				homeDir: home,
				cwd: "/work/web",
				sleep: async () => {
					slept += 1;
				},
			});
			expect(helper.code).toBe(6);
			return slept;
		};
		expect(await waits(false)).toBeGreaterThan(0);
		expect(await waits(true)).toBe(0);
	});

	it("prints one JSON object for --json", async () => {
		const home = allowedHome([
			{ repository: WEB, project_id: "p1", project_key: "ENG" },
		]);
		const sent = await run(["check", "--json"], {
			homeDir: home,
			cwd: "/work/web",
		});
		expect(sent.code).toBe(0);
		expect(JSON.parse(sent.out)).toEqual({
			result: "send",
			workspace: "ws1",
			project: "ENG",
			repository: WEB,
			reason: "sending to Project ENG",
			next_command: null,
		});
		const refused = await run(["check", "--json"], {
			homeDir: home,
			cwd: "/work/gitlab",
		});
		expect(refused.code).toBe(6);
		expect(JSON.parse(refused.out)).toEqual({
			result: "unidentified",
			workspace: null,
			project: null,
			repository: "gitlab.com/acme/web",
			reason:
				"this directory is not a Git repository with a GitHub remote, so it cannot be matched to a Project",
			next_command: null,
		});
	});

	// serverへ問い合わせず、keychainも読まない。
	it("decides from the copy and this machine's records only", async () => {
		const result = await runCli(["check"], {
			homeDir: allowedHome(),
			cwd: "/work/web",
			git: fakeGit(DIRS) as never,
			fetch: async () => {
				throw new Error("must not fetch");
			},
		});
		expect(result.code).toBe(0);
	});

	it.each([
		[
			"a machine that is not logged in",
			() => tempDir("hf-allow-home-"),
			"not_logged_in",
		],
		[
			"a machine that chose no preset",
			() => {
				const home = tempDir("hf-allow-home-");
				mergeDeviceConfig(home, { agents: ["claude_code"] });
				writeAllowCopy(home, "ws1", [WEB]);
				return home;
			},
			"no_preset",
		],
		[
			"a copy older than 7 days",
			() => {
				const home = tempDir("hf-allow-home-");
				allowRepositories(
					home,
					"ws1",
					[WEB],
					new Date(Date.now() - 8 * 86_400_000),
				);
				return home;
			},
			"copy_stale",
		],
		[
			"an excluded repository",
			() => {
				const home = allowedHome();
				mergeDeviceConfig(home, { exclude_repositories: { ws1: [WEB] } });
				return home;
			},
			"excluded",
		],
	])("returns the row of the table for %s", async (_name, home, result) => {
		const checked = await run(["check", "--json"], {
			homeDir: home(),
			cwd: "/work/web",
		});
		expect(checked.code).toBe(6);
		expect(JSON.parse(checked.out).result).toBe(result);
	});

	it("names the command that removes the exclusion", async () => {
		const home = allowedHome();
		mergeDeviceConfig(home, { exclude_repositories: { ws1: [WEB] } });
		expect(
			(await run(["check"], { homeDir: home, cwd: "/work/web" })).out,
		).toContain(
			"Next: harnessforce config remove exclude-repository acme/web\n",
		);
	});

	it.each([
		[["--verbose"], 'unknown option "--verbose"'],
		[["now"], 'unexpected argument "now"'],
		[["--issue"], '"--issue" needs an Issue identifier'],
		[["--json", "--json"], '"--json" was given more than once'],
	])("rejects %j", async (args, reason) => {
		const result = await run(["check", ...args], { homeDir: allowedHome() });
		expect(result.code).not.toBe(0);
		expect(result.out).toBe("");
		expect(result.err).toContain(reason);
	});

	// client-collection-control.md「Issueを指した送信」: Issueの解決にだけserverへ問い合わせる。
	describe("--issue", () => {
		async function setup(issue: Parameters<typeof startReadApi>[0] = {}) {
			const api = await startReadApi(issue);
			const home = allowedHome([
				{ repository: WEB, project_id: "p1", project_key: "ENG" },
			]);
			const check = (cwd = "/work/web") =>
				run(["check", "--json", "--issue", "ENG-42"], {
					homeDir: home,
					cwd,
					env: { ...ENV, HARNESSFORCE_URL: api.base },
					keychain: fakeKeychain({
						items: {
							"ws1:api-token": storedToken("ws1", "token", TOKEN_EXPIRY),
							"ws1:url-origin": new URL(api.base).origin,
						},
					}).keychain,
				});
			return { api, check };
		}

		it("sends when the Issue belongs to the project of the repository", async () => {
			const { check } = await setup({
				issue: (id) => ({
					status: 200,
					body: { ...issueBody(id), project: { key: "ENG", name: "Eng" } },
				}),
			});
			const result = await check();
			expect(result.code).toBe(0);
			expect(JSON.parse(result.out).result).toBe("send");
		});

		it("returns issue_project_mismatch for an Issue of another project", async () => {
			const { check } = await setup({
				issue: (id) => ({
					status: 200,
					body: { ...issueBody(id), project: { key: "OPS", name: "Ops" } },
				}),
			});
			const result = await check();
			expect(result.code).toBe(6);
			expect(JSON.parse(result.out)).toMatchObject({
				result: "issue_project_mismatch",
				reason:
					"the Issue belongs to Project OPS, but this repository is assigned to Project ENG; choose an Issue of Project ENG",
			});
		});

		it("returns issue_not_found when the Workspace has no such Issue", async () => {
			const { check } = await setup();
			const result = await check();
			expect(result.code).toBe(6);
			expect(JSON.parse(result.out).result).toBe("issue_not_found");
		});

		// Issueの指定は許可を広げない。送らないrepositoryでは、Issueを解決しない。
		it("does not resolve the Issue in a repository that is not sent", async () => {
			const { api, check } = await setup();
			const result = await check("/work/other");
			expect(result.code).toBe(6);
			expect(JSON.parse(result.out).result).toBe("not_assigned");
			expect(api.requests).toEqual([]);
		});
	});
});

describe("harnessforce allow", () => {
	it("prints the key of the Workspace the session is sent to and records the decision", async () => {
		const home = allowedHome();
		const started = await start(home, "/work/web");
		expect(started.code).toBe(0);
		expect(JSON.parse(started.out)).toEqual({
			result: "send",
			authorization: "Bearer hf_ik_ws1_user",
			workspace_id: "ws1",
			omit_config_and_usage: false,
			repositories: [WEB],
			// sessionの開始では、registrationに載せる送信の構成を返す。
			send_configuration: {
				otlp: { logs: true, traces: true, metrics: true },
				content: { prompts: true, model_and_tools: true },
				config_and_usage: true,
			},
			session_context: "full",
		});
		expect(started.err).toBe("");
	});

	// client-collection-control.md「既存の端末の更新」: 選び直す手順は、pluginが示したと渡すまで記録しない。
	// 1行を読まない版のpluginで、示さないまま消費しないためである。
	it("returns the one-time line until the plugin says it was shown", async () => {
		const home = allowedHome();
		mergeDeviceConfig(home, {
			send_content: true,
			legacy_defaults: ["send_content", "include_projects"],
		});
		const first = JSON.parse((await start(home, "/work/web")).out);
		expect(first.notice).toMatch(/^This machine still sends as it did before/);
		expect(JSON.parse((await start(home, "/work/web")).out).notice).toBe(
			first.notice,
		);
		const shown = await run(
			[
				"allow",
				"--agent",
				"claude_code",
				"--session-id",
				"s-1",
				"--notice-shown",
			],
			{ homeDir: home },
		);
		expect(shown).toEqual({ code: 0, out: "", err: "" });
		expect(JSON.parse((await start(home, "/work/web")).out)).not.toHaveProperty(
			"notice",
		);
	});

	it("says whether this machine omits the config snapshot and the usage summary", async () => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, { omit_config_and_usage: true });
		allowRepositories(home, "ws1", [WEB]);
		expect(
			JSON.parse((await start(home, "/work/web")).out).omit_config_and_usage,
		).toBe(true);
	});

	// session-scope.md「端末での保留」: Claude CodeのsessionもCodexと同じ関数（decideSessionStart）で保留する。
	it("holds the start of a session in a repository that is not assigned", async () => {
		const home = allowedHome();
		await start(home, "/work/other");
		expect(
			await readSessionAttribution(home, {
				agent: "claude_code",
				sessionId: "s-1",
			}),
		).toMatchObject({
			attribution: undefined,
			held: [
				{ repository: OTHER, reason: "not_assigned", includesStart: true },
			],
		});
	});

	it("applies the decision again to the holds at a later hook of a session it does not send", async () => {
		const home = allowedHome();
		await start(home, "/work/other");
		// 別のWorkspaceが割り当てたが、この端末はそのProjectへ同意していない。
		writeAllowCopy(home, "ws2", [{ repository: OTHER, project_id: "p2" }]);
		await run(
			[
				"allow",
				"--agent",
				"claude_code",
				"--session-id",
				"s-1",
				"--repository",
				OTHER,
			],
			{ homeDir: home },
		);
		expect(
			(
				await readSessionAttribution(home, {
					agent: "claude_code",
					sessionId: "s-1",
				})
			)?.held,
		).toEqual([
			expect.objectContaining({ repository: OTHER, reason: "not_consented" }),
		]);
	});

	it("holds nothing for a session it sends", async () => {
		const home = allowedHome();
		await start(home, "/work/web");
		expect(
			await readSessionAttribution(home, {
				agent: "claude_code",
				sessionId: "s-1",
			}),
		).toBeUndefined();
	});

	it("exits with 6 and the line to show, without reading the keychain", async () => {
		const result = await start(allowedHome(), "/work/other", {
			keychain: undefined as never,
		});
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out)).toEqual({
			result: "not_assigned",
			message: HELD_NOT_ASSIGNED_LINE,
			session_context: "full",
		});
	});

	// session-scope.md「端末での保留」: 保留の1行は、日本語の環境では日本語で示す。
	it("shows the held line in Japanese where the locale is Japanese", async () => {
		const result = await start(allowedHome(), "/work/other", {
			env: { ...ENV, LANG: "ja_JP.UTF-8" },
		});
		expect(JSON.parse(result.out).message).toBe(
			"Harnessforceはこのsessionをまだ送っていません: このrepositoryはProjectに割り当てられていません。この端末はsessionの開始と作業の記録を7日間保留し、このrepositoryを送れるようになったら送ります。費用は`harnessforce import`で取り込めます。`harnessforce link`を実行してください",
		);
	});

	it("shows nothing for an agent this machine did not select", async () => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, { agents: ["codex"] });
		allowRepositories(home, "ws1", [WEB]);
		const result = await start(home, "/work/web");
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out)).toEqual({
			result: "agent_not_selected",
			session_context: "full",
		});
	});

	// hookは、login済みのWorkspaceが無い端末を、keyが無い端末と同じく「送信が未設定」として警告する。
	it("exits with 3 on a machine that is not logged in", async () => {
		const result = await start(tempDir("hf-allow-home-"), "/work/web");
		expect(result.code).toBe(3);
		expect(JSON.parse(result.out)).toEqual({
			result: "not_logged_in",
			session_context: "full",
		});
	});

	// client-collection-control.md「session contextの量」: hookが注入する量と、`minimal`の送信の状態の1行を返す。
	it.each([
		[true, "harnessforce: sending this session to Project ENG with content."],
		[
			false,
			"harnessforce: sending this session to Project ENG without content.",
		],
	])(
		"returns minimal with the status line of a sent session (send_content %s)",
		async (sendContent, line) => {
			const home = allowedHome([
				{ repository: WEB, project_id: "p1", project_key: "ENG" },
			]);
			mergeDeviceConfig(home, {
				session_context: "minimal",
				send_content: sendContent,
			});
			const out = JSON.parse((await start(home, "/work/web")).out);
			expect(out.session_context).toBe("minimal");
			expect(out.status_line).toBe(line);
		},
	);

	it("returns minimal with the reason a session is not sent", async () => {
		const home = allowedHome();
		mergeDeviceConfig(home, { session_context: "minimal" });
		const out = JSON.parse((await start(home, "/work/other")).out);
		expect(out).toMatchObject({
			session_context: "minimal",
			status_line: NOT_ASSIGNED_LINE,
		});
	});

	it.each(["none", "full"])(
		"returns %s without a status line",
		async (level) => {
			const home = allowedHome();
			mergeDeviceConfig(home, { session_context: level });
			const out = JSON.parse((await start(home, "/work/web")).out);
			expect(out.session_context).toBe(level);
			expect(out).not.toHaveProperty("status_line");
		},
	);

	it.each([
		["3 when the keychain has no key", {}, 3, ""],
		[
			"4 when the destination is not the pinned origin",
			{
				"ws1:ingest-key": "hf_ik_ws1_user",
				"ws1:ingest-origin": "https://elsewhere.example.test",
			},
			4,
			"harnessforce: user key withheld (destination not verified)\n",
		],
	])("exits with %s", async (_name, items, code, err) => {
		const result = await start(allowedHome(), "/work/web", {
			keychain: fakeKeychain({ items }).keychain,
		});
		expect(result).toEqual({ code, out: "", err });
	});

	// sessionの途中から送り始めたり、止まったりしない。
	describe("the later hooks of a session", () => {
		it("keep the decision of the session start when the list changes", async () => {
			const home = allowedHome();
			await start(home, "/work/web");
			writeAllowCopy(home, "ws1", []);
			const again = await start(home, "/work/web");
			expect(again.code).toBe(0);
			expect(JSON.parse(again.out).repositories).toEqual([WEB]);
			expect((await later(home)).code).toBe(0);

			const refusedHome = allowedHome([]);
			await start(refusedHome, "/work/web");
			writeAllowCopy(refusedHome, "ws1", [WEB]);
			expect((await start(refusedHome, "/work/web")).code).toBe(6);
			expect((await later(refusedHome)).code).toBe(6);
		});

		it("send nothing for a session without a recorded decision", async () => {
			const result = await later(allowedHome(), [WEB], "unknown");
			expect(result.code).toBe(6);
			expect(JSON.parse(result.out)).toEqual({ result: null });
		});

		it("return only the working trees whose repository is sent to the same Workspace", async () => {
			const home = allowedHome([WEB, "github.com/acme/api"]);
			await start(home, "/work/web");
			const result = await later(home, [OTHER, "github.com/acme/api", WEB]);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.out).repositories).toEqual([
				"github.com/acme/api",
				WEB,
			]);
		});

		it("return no working tree once the copy is too old to use", async () => {
			const home = allowedHome();
			await start(home, "/work/web");
			writeAllowCopy(home, "ws1", [WEB], new Date(Date.now() - 8 * 86_400_000));
			const result = await later(home, [WEB]);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.out).repositories).toEqual([]);
		});
	});

	// client-collection-control.md「sessionの単位」「止められないもの」: 紐付けたrepositoryだけを送る端末（metadataの既定）で、
	// agentのprocessが始まった後にsessionが別のrepositoryへ移った場合。agentのOTLPはprocessの開始時の判定のまま送り、
	// 作業位置は今の判定が開始時と同じWorkspaceへ送ると決めたrepositoryだけを送る。紐付けを足しても、動いているprocessの
	// 判定は変えず、次に起動したprocessとsessionから送る。
	describe("with require-link on, a session that moves after its agent process started", () => {
		const helper = (home: string, cwd: string, pid: number) =>
			run(["otel-headers"], {
				homeDir: home,
				cwd,
				agentProcess: async () => ({ pid, startedAt: String(pid) }),
			});
		const link = (home: string, repository: string) => {
			const path = join(home, ".harnessforce", "config.json");
			const config = JSON.parse(readFileSync(path, "utf8"));
			config.links = { ...config.links, [repository]: { workspace_id: "ws1" } };
			writeFileSync(path, JSON.stringify(config));
		};
		const linkedHome = () => {
			const home = tempDir("hf-allow-home-");
			mergeDeviceConfig(home, { require_link: true });
			allowRepositories(home, "ws1", [WEB, OTHER]);
			link(home, WEB);
			return home;
		};

		it("keeps the agent process decision of the repository it started in", async () => {
			const home = linkedHome();
			expect((await helper(home, "/work/web", 100)).code).toBe(0);
			// 同じprocessが紐付けの無いrepositoryで再実行しても、開始時の判定を返す（止められないもの）。
			expect((await helper(home, "/work/other", 100)).code).toBe(0);

			const unlinked = await helper(home, "/work/other", 200);
			expect(unlinked.code).toBe(6);
			expect(unlinked.err).toContain("harnessforce link");
			link(home, OTHER);
			// 紐付けの前に始まったprocessは、紐付けた後も送らない。
			expect((await helper(home, "/work/other", 200)).code).toBe(6);
			expect((await helper(home, "/work/other", 300)).code).toBe(0);
		});

		it("sends the work locations of the moved-to repository only once it is linked", async () => {
			const home = linkedHome();
			expect((await start(home, "/work/web")).code).toBe(0);
			const moved = await later(home, [OTHER, WEB]);
			expect(moved.code).toBe(0);
			expect(JSON.parse(moved.out).repositories).toEqual([WEB]);
			link(home, OTHER);
			expect(
				JSON.parse((await later(home, [OTHER, WEB])).out).repositories,
			).toEqual([OTHER, WEB]);
		});

		it("does not send a session that started in an unlinked repository after it moves to a linked one", async () => {
			const home = linkedHome();
			expect((await start(home, "/work/other")).code).toBe(6);
			expect((await later(home, [WEB])).code).toBe(6);
		});
	});

	// 写しをまだ取得していない端末の最初の判定は、背景の取得が終われば変わるため記録しない。
	it("does not record the decision while the first copy is still missing", async () => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, {
			preset: "team",
			agents: ["claude_code"],
			require_link: false,
			include_projects: { ws1: "all" },
			workspace_id: "ws1",
		});
		const spawned: (readonly string[])[] = [];
		const first = await start(home, "/work/web", {
			spawnBackground: (args) => spawned.push(args),
			sleep: async () => undefined,
		});
		expect(first.code).toBe(6);
		expect(JSON.parse(first.out).result).toBe("copy_stale");
		expect(spawned).toEqual([REFRESH_ARGS]);
		writeAllowCopy(home, "ws1", [WEB]);
		expect((await start(home, "/work/web")).code).toBe(0);
	});

	// session-scope.md「端末での保留」: 判定は記録しないが、初めての写しを待つ間の`copy_stale`も保留する。
	it("holds the session that started while the first copy is still missing", async () => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, {
			preset: "team",
			agents: ["claude_code"],
			require_link: false,
			include_projects: { ws1: "all" },
			workspace_id: "ws1",
		});
		const first = await start(home, "/work/web", {
			spawnBackground: () => undefined,
			sleep: async () => undefined,
		});
		expect(JSON.parse(first.out).result).toBe("copy_stale");
		expect(
			await readSessionAttribution(home, {
				agent: "claude_code",
				sessionId: "s-1",
			}),
		).toMatchObject({
			held: [{ repository: WEB, reason: "copy_stale", includesStart: true }],
		});
	});

	// client-collection-control.md「既存の端末の更新」「写しの鮮度」: この仕様より前の端末を更新した直後の最初のsessionも、
	// 背景の取得が書く最初の写しを待って判定する。待たなければ、そのsessionの登録は送られない。
	it("waits at session start for the first copy that the background refresh writes", async () => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, {
			preset: "team",
			agents: ["claude_code"],
			require_link: false,
			include_projects: { ws1: "all" },
			workspace_id: "ws1",
		});
		let slept = 0;
		const first = await start(home, "/work/web", {
			spawnBackground: () => undefined,
			sleep: async () => {
				slept += 1;
				if (slept === 3) writeAllowCopy(home, "ws1", [WEB]);
			},
		});
		expect(first.code).toBe(0);
		expect(slept).toBe(3);
	});

	// 写しを取得できない端末（オフライン）は、背景の取得を起動した時だけ待ち、sessionの開始のたびには待たない。
	// 同じ取得を待つ別のprocess（同時に起動したhookとhelper）は、起動から5秒の間は待つ。
	it("waits for the first copy only within 5 seconds of starting a background refresh", async () => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, {
			preset: "team",
			agents: ["claude_code"],
			require_link: false,
			include_projects: { ws1: "all" },
			workspace_id: "ws1",
		});
		const startedMs = Date.now();
		let nowMs = startedMs;
		const spawned: (readonly string[])[] = [];
		const startAt = async (atMs: number) => {
			nowMs = atMs;
			let slept = 0;
			const result = await start(home, "/work/web", {
				now: () => new Date(nowMs),
				spawnBackground: (args) => spawned.push(args),
				sleep: async () => {
					slept += 1;
				},
			});
			expect(result.code).toBe(6);
			return slept;
		};
		expect(await startAt(startedMs)).toBe(50);
		expect(await startAt(startedMs + 2_000)).toBe(30);
		expect(await startAt(startedMs + 60_000)).toBe(0);
		expect(spawned).toEqual([REFRESH_ARGS]);
		expect(await startAt(startedMs + 6 * 60_000)).toBe(50);
		expect(spawned).toEqual([REFRESH_ARGS, REFRESH_ARGS]);
	});

	it("does not wait at session start once a copy has been fetched", async () => {
		let slept = 0;
		const result = await start(allowedHome(), "/work/web", {
			sleep: async () => {
				slept += 1;
			},
		});
		expect(result.code).toBe(0);
		expect(slept).toBe(0);
	});

	it("starts one background refresh when the copy is older than 1 hour, and not again within 5 minutes", async () => {
		const home = tempDir("hf-allow-home-");
		allowRepositories(home, "ws1", [WEB], new Date(Date.now() - 2 * 3_600_000));
		const spawned: (readonly string[])[] = [];
		const deps = {
			spawnBackground: (args: readonly string[]) => spawned.push(args),
		};
		expect((await start(home, "/work/web", deps)).code).toBe(0);
		await later(home);
		expect(spawned).toEqual([REFRESH_ARGS]);

		const fresh = allowedHome();
		const none: unknown[] = [];
		await start(fresh, "/work/web", {
			spawnBackground: (args) => none.push(args),
		});
		expect(none).toEqual([]);
	});

	it("records the version of the plugin that ran the hook", async () => {
		const home = allowedHome();
		await start(home, "/work/web", {
			env: { ...ENV, HARNESSFORCE_PLUGIN_VERSION: "0.11.0" },
		});
		expect(
			JSON.parse(
				readFileSync(
					join(home, ".harnessforce", "allow", "plugin-version.json"),
					"utf8",
				),
			),
		).toEqual({ version: "0.11.0" });
	});

	it.each([
		[
			["--agent", "claude_code", "--session-id", "s-1", "--cwd", "/work/web"],
			'unexpected argument "--cwd"',
		],
		[
			[
				"--agent",
				"gemini",
				"--session-start",
				"--session-id",
				"s",
				"--cwd",
				"/w",
			],
			'missing or unknown "--agent"',
		],
		[
			["--agent", "codex", "--session-start", "--cwd", "/w"],
			'missing "--session-id"',
		],
		[
			["--agent", "codex", "--session-start", "--session-id", "s"],
			'missing "--cwd"',
		],
		[
			[
				"--agent",
				"codex",
				"--session-start",
				"--session-id",
				"s",
				"--cwd",
				"/w",
				"--repository",
				WEB,
			],
			'unexpected argument "--repository"',
		],
		[["--refresh", "--agent", "codex"], 'unexpected argument "--refresh"'],
	])("rejects %j", async (args, reason) => {
		const result = await run(["allow", ...args], { homeDir: allowedHome() });
		expect(result.code).not.toBe(0);
		expect(result.out).toBe("");
		expect(result.err).toContain(reason);
	});
});

// agent-coverage.md「Grok Build」: Terminal UIのsessionは、pluginのhookが`grok_build`として尋ねる。
describe("harnessforce allow --agent grok_build", () => {
	const startGrok = (home: string, cwd: string, sessionId = "g-1") =>
		run(
			[
				"allow",
				"--agent",
				"grok_build",
				"--session-start",
				"--session-id",
				sessionId,
				"--cwd",
				cwd,
			],
			{ homeDir: home },
		);
	// 先に書いた値が残るため、選択は許可の用意より前に書く。
	const homeSelecting = (agents: string[]) => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, { agents });
		allowRepositories(home, "ws1", [WEB]);
		return home;
	};

	it("follows what this machine chose for claude_code and records the session as grok_build", async () => {
		const home = homeSelecting(["claude_code"]);
		const result = await startGrok(home, "/work/web");
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toMatchObject({ result: "send" });
		expect(
			await readSessionAttribution(home, {
				agent: "grok_build",
				sessionId: "g-1",
			}),
		).toBeUndefined();
		const refused = await startGrok(home, "/work/other", "g-2");
		expect(refused.code).toBe(6);
		expect(
			(
				await readSessionAttribution(home, {
					agent: "grok_build",
					sessionId: "g-2",
				})
			)?.held,
		).toEqual([expect.objectContaining({ repository: OTHER })]);
	});

	it("does not send on a machine that selected only codex", async () => {
		const result = await startGrok(homeSelecting(["codex"]), "/work/web");
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out)).toMatchObject({
			result: "agent_not_selected",
		});
	});

	it("sends the work locations with grok_build", async () => {
		const home = allowedHome();
		await recordSentSession(home, "grok_build", "g-1", "ws1", WEB);
		const path = join(home, "locations-g-1.json");
		const empty = await readLocationState(path);
		await writeLocationState(path, {
			...empty,
			startedAt: new Date(NOW).toISOString(),
			pairs: [{ repository: WEB, branch: "main" }],
		});
		const agents: string[] = [];
		const result = await run(
			[
				"allow",
				"--agent",
				"grok_build",
				"--session-id",
				"g-1",
				"--work-state",
				path,
			],
			{
				homeDir: home,
				fetch: async (_url, init) => {
					agents.push(
						...(JSON.parse(String(init?.body)) as { agent: string }[]).map(
							(item) => item.agent,
						),
					);
					return new Response(null, { status: 202 });
				},
			},
		);
		expect(result.out).toBe('{"result":"sent"}\n');
		expect(agents).toEqual(["grok_build"]);
	});
});

// agent-coverage.md「Antigravity」「端末の判定は1か所に置く」: hookは`antigravity`として、同じ判定を尋ねる。
describe("harnessforce allow --agent antigravity", () => {
	const startAntigravity = (selected: string[], cwd: string) => {
		const home = tempDir("hf-allow-home-");
		mergeDeviceConfig(home, { agents: selected });
		allowRepositories(home, "ws1", [WEB]);
		return run(
			[
				"allow",
				"--agent",
				"antigravity",
				"--session-start",
				"--session-id",
				"a-1",
				"--cwd",
				cwd,
			],
			{ homeDir: home },
		);
	};

	it("follows what this machine chose for claude_code", async () => {
		const result = await startAntigravity(["claude_code"], "/work/web");
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toMatchObject({ result: "send" });
	});

	it("does not send on a machine that selected only codex", async () => {
		const result = await startAntigravity(["codex"], "/work/web");
		expect(result.code).toBe(6);
		expect(JSON.parse(result.out)).toMatchObject({
			result: "agent_not_selected",
		});
	});

	it("does not send a repository that is not allowed", async () => {
		const result = await startAntigravity(["claude_code"], "/work/other");
		expect(result.code).toBe(6);
	});
});

// client-collection-control.md「写しの鮮度」。
describe("harnessforce allow --refresh", () => {
	async function setup(options: Parameters<typeof startImportServer>[0] = {}) {
		const hf = await startImportServer(options);
		const home = initializedHome({
			HARNESSFORCE_URL: hf.appUrl,
			HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
			HARNESSFORCE_WORKSPACE_ID: "ws1",
		});
		const refresh = () =>
			runCli(["allow", "--refresh"], {
				homeDir: home.home,
				keychain: initializedKeychain(hf.origin).keychain,
				now: () => new Date(NOW),
			});
		const copyPath = join(
			home.home,
			".harnessforce",
			"allow",
			"copies",
			"ws1.json",
		);
		return { hf, home, refresh, copyPath };
	}

	it("writes the list of every page as the copy, with the fetch time", async () => {
		const { refresh, copyPath } = await setup({
			repositories: (cursor) =>
				cursor === null
					? {
							status: 200,
							body: {
								items: [
									{ repository: WEB, project_id: "p1", project_key: "ENG" },
								],
								next_cursor: "c2",
							},
						}
					: {
							status: 200,
							body: { items: [{ repository: OTHER }], next_cursor: null },
						},
		});
		expect(await refresh()).toEqual({ code: 0, out: "", err: "" });
		expect(JSON.parse(readFileSync(copyPath, "utf8"))).toEqual({
			format_version: 1,
			workspace_id: "ws1",
			fetched_at: new Date(NOW).toISOString(),
			repositories: [
				{ repository: WEB, project_id: "p1", project_key: "ENG" },
				{ repository: OTHER },
			],
		});
	});

	// 本人によるApiTokenの失効とMembershipの削除を区別できないため、401では写しを消して送らない。
	it("deletes the copy when the list is refused with 401", async () => {
		const { refresh, copyPath } = await setup({
			unauthorizedTokens: ["hf_at_ws1_current", "hf_at_ws1_refreshed"],
		});
		expect(existsSync(copyPath)).toBe(true);
		expect((await refresh()).code).toBe(0);
		expect(existsSync(copyPath)).toBe(false);
	});

	// client-collection-control.md「serverでの出来事」: hookがingestから受けて渡した401。一覧の取得はApiTokenで通りうるため、
	// 写しを消すだけでは背景の更新が戻し、失効したkeyで送り続ける。
	describe("after a hook reports that ingest refused the user key", () => {
		const report = (home: string, sessionId: string) =>
			runCli(
				[
					"allow",
					"--agent",
					"claude_code",
					"--session-id",
					sessionId,
					"--unauthorized",
				],
				{ homeDir: home },
			);

		it("deletes the copy of the Workspace of that session and does not fetch it again", async () => {
			const { home, refresh, copyPath } = await setup();
			await recordSentSession(home.home, "claude_code", "s-1", "ws1", WEB);
			expect(await report(home.home, "s-1")).toEqual({
				code: 0,
				out: "",
				err: "",
			});
			expect(existsSync(copyPath)).toBe(false);
			await refresh();
			expect(existsSync(copyPath)).toBe(false);
		});

		it("leaves the copy for a session without a recorded decision", async () => {
			const { home, copyPath } = await setup();
			expect((await report(home.home, "unknown")).code).toBe(0);
			expect(existsSync(copyPath)).toBe(true);
		});

		it("rejects --unauthorized together with the options of a decision", async () => {
			const { home } = await setup();
			const result = await runCli(
				[
					"allow",
					"--agent",
					"claude_code",
					"--session-id",
					"s-1",
					"--unauthorized",
					"--repository",
					WEB,
				],
				{ homeDir: home.home },
			);
			expect(result.code).not.toBe(0);
		});
	});

	it("keeps the last copy while the server cannot be reached", async () => {
		const { refresh, copyPath } = await setup({
			repositories: () => ({ status: 503 }),
		});
		const before = readFileSync(copyPath, "utf8");
		expect((await refresh()).code).toBe(0);
		expect(readFileSync(copyPath, "utf8")).toBe(before);
	});

	it("keeps the last copy when the list is not in the shape it knows", async () => {
		const { refresh, copyPath } = await setup({
			repositories: () => ({ status: 200, body: { items: [{ name: "x" }] } }),
		});
		const before = readFileSync(copyPath, "utf8");
		await refresh();
		expect(readFileSync(copyPath, "utf8")).toBe(before);
	});
});

// session-scope.md「作業の証拠」: Claude Codeのhookは、記録のfileを渡し、repositoryごとのWorkspaceへCLIに送らせる。
describe("harnessforce allow --work-state", () => {
	async function stateFile(home: string, sessionId = "s-1") {
		const path = join(home, `locations-${sessionId}.json`);
		const empty = await readLocationState(path);
		await writeLocationState(path, {
			...empty,
			startedAt: new Date(NOW).toISOString(),
			pairs: [{ repository: WEB, branch: "main" }],
			commits: [
				{
					repository: WEB,
					sha: "c".repeat(40),
					observed_at: new Date(NOW).toISOString(),
				},
			],
		});
		return path;
	}
	const deliver = (home: string, path: string, deps: Partial<CliDeps> = {}) =>
		run(
			[
				"allow",
				"--agent",
				"claude_code",
				"--session-id",
				"s-1",
				"--work-state",
				path,
			],
			{ homeDir: home, ...deps },
		);

	it("sends the work locations and commits with the key of the workspace and prints the result", async () => {
		const home = allowedHome();
		await recordSentSession(home, "claude_code", "s-1", "ws1", WEB);
		const path = await stateFile(home);
		const sent: { url: string; authorization: unknown; body: unknown }[] = [];
		const fetch = async (url: URL | string, init?: RequestInit) => {
			sent.push({
				url: String(url),
				authorization: ((init?.headers ?? {}) as Record<string, string>)
					.authorization,
				body: JSON.parse(String(init?.body)),
			});
			return new Response(null, { status: 202 });
		};
		expect(await deliver(home, path, { fetch })).toMatchObject({
			code: 0,
			out: '{"result":"sent"}\n',
		});
		expect(sent).toEqual([
			{
				url: "https://ingest.example.test/base/v1/sessions/locations",
				authorization: "Bearer hf_ik_ws1_user",
				body: [
					{
						agent: "claude_code",
						agent_session_id: "s-1",
						locations: [{ repository: WEB, branch: "main" }],
						commits: [
							{
								repository: WEB,
								sha: "c".repeat(40),
								observed_at: new Date(NOW).toISOString(),
							},
						],
					},
				],
			},
		]);
		expect(await deliver(home, path, { fetch })).toMatchObject({
			out: '{"result":"unchanged"}\n',
		});
		expect(sent).toHaveLength(1);
	});

	it("refuses a file that is not the locations file of the session, without sending", async () => {
		const home = allowedHome();
		const path = await stateFile(home, "s-2");
		const result = await deliver(home, path, {
			fetch: async () => {
				throw new Error("must not fetch");
			},
		});
		expect(result.code).not.toBe(0);
		expect(result.out).toBe("");
	});
});

// session-scope.md「端末での保留」: 判定を返すhookは、送信の時間で判定を遅らせないため、`send`になった保留を送らない。
describe("holds while a hook waits for the decision", () => {
	it("does not send a hold that became sendable at session start, and sends it at the end of a turn", async () => {
		const home = allowedHome();
		await holdSessionStart(
			home,
			{ agent: "claude_code", sessionId: "s-0" },
			{
				result: "not_assigned",
				workspaceId: undefined,
				project: undefined,
				repository: OTHER,
			},
			Date.now(),
		);
		writeAllowCopy(home, "ws1", [WEB, OTHER]);
		const urls: string[] = [];
		const fetch = async (url: URL | string) => {
			urls.push(String(url));
			return new Response(null, { status: 202 });
		};
		await start(home, "/work/web", { fetch });
		expect(urls.filter((url) => url.includes("/v1/sessions"))).toEqual([]);

		const path = join(home, "locations-s-1.json");
		await writeLocationState(path, await readLocationState(path));
		await run(
			[
				"allow",
				"--agent",
				"claude_code",
				"--session-id",
				"s-1",
				"--work-state",
				path,
			],
			{ homeDir: home, fetch },
		);
		expect(urls).toContain("https://ingest.example.test/base/v1/sessions");
	});
});
