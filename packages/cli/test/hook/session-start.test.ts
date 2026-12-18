import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
	linkingGuide,
	usingHarnessforceBody,
} from "@harnessforce/agent-core/using-harnessforce";
import { SessionRegistrationSchema } from "@harnessforce/semconv";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { readSessionAttribution } from "../../src/allow/attribution.js";
import { readSessionRecord } from "../../src/allow/records.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import { allowRepositories, mergeDeviceConfig } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// correlation.md「Codex」の「Codexのhook」。CodexのSessionStartのhookが起動する`harnessforce hook session-start`。
const isRegistration = compileSchema(SessionRegistrationSchema);
const WORKSPACE = "019f0000-0000-7000-8000-000000000001";
const ENDPOINT = "https://ingest.example.test/base";
const KEY = "hf_ik_secretkeyvalue";
const NOW = new Date("2026-10-09T12:00:00Z");
const REVOKED = "Your ingest key has been revoked. Run `harnessforce login`";
// `harnessforce login`が`config.toml`に書く`[otel]`のexporter（correlation.md「Codex」）。
const HARNESSFORCE_EXPORTER = `[otel.exporter.otlp-http]
endpoint = "${ENDPOINT}"
protocol = "binary"

[otel.exporter.otlp-http.headers]
Authorization = "Bearer hf_ik_${WORKSPACE}_secret"
`;

const gitRepo = async (cwd: string, args: readonly string[]) => {
	if (cwd !== "/work/web") return undefined;
	if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree")
		return "true";
	if (args[0] === "rev-parse") return "a".repeat(40);
	if (args[0] === "remote" && args.length === 1) return "origin";
	if (args[0] === "remote") return "git@github.com:Acme/Web.git";
	if (args[0] === "symbolic-ref") return "feature/ENG-42";
	return undefined;
};

type Sent = {
	url: string;
	headers: Record<string, string>;
	body: unknown;
	redirect?: string;
};

function setup(
	options: {
		input?: unknown;
		env?: Record<string, string>;
		userSettingsEnv?: Record<string, string>;
		keychain?: Parameters<typeof fakeKeychain>[0];
		status?: number;
		fetchFails?: boolean;
		git?: typeof gitRepo;
		codexConfig?: string;
		updateHeader?: string;
		managedDir?: string;
		allows?: boolean;
		agents?: string[];
		omitsConfigAndUsage?: boolean;
		nodeVersion?: string;
	} = {},
) {
	const home = tempDir("hf-hook-home-");
	// 既定は、sessionのrepositoryを許可した端末。
	if (options.agents || options.omitsConfigAndUsage)
		mergeDeviceConfig(home, {
			...(options.agents ? { agents: options.agents } : {}),
			...(options.omitsConfigAndUsage ? { omit_config_and_usage: true } : {}),
		});
	if ((options.allows ?? true) || options.agents)
		allowRepositories(home, WORKSPACE, ["github.com/acme/web"]);
	if (options.codexConfig !== undefined) {
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(join(home, ".codex", "config.toml"), options.codexConfig);
	}
	if (options.userSettingsEnv) {
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", "settings.json"),
			JSON.stringify({ env: options.userSettingsEnv }),
		);
	}
	const sent: Sent[] = [];
	const { keychain, timeouts } = fakeKeychain(
		options.keychain ?? {
			items: {
				[ingestKeyAccount(WORKSPACE)]: KEY,
				[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
			},
		},
	);
	const input = options.input ?? {
		session_id: "sess-1",
		cwd: "/work/web",
		source: "startup",
		hook_event_name: "SessionStart",
	};
	const run = (args = ["hook", "session-start"], extra = {}) =>
		runCli(args, {
			homeDir: home,
			env: {
				HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
				HARNESSFORCE_ENDPOINT: ENDPOINT,
				...options.env,
			},
			keychain,
			now: () => NOW,
			...(options.nodeVersion ? { nodeVersion: options.nodeVersion } : {}),
			hookGit: (options.git ?? gitRepo) as never,
			...(options.managedDir ? { managedDir: options.managedDir } : {}),
			readStdin: async () =>
				Buffer.from(typeof input === "string" ? input : JSON.stringify(input)),
			fetch: async (url, init) => {
				if (options.fetchFails) throw new Error("network down");
				sent.push({
					url: String(url),
					headers: Object.fromEntries(
						Object.entries((init?.headers ?? {}) as Record<string, string>),
					),
					body: JSON.parse(String(init?.body)),
					...(init?.redirect ? { redirect: init.redirect } : {}),
				});
				return new Response(null, {
					status: options.status ?? 202,
					headers: options.updateHeader
						? { "harnessforce-client-update": options.updateHeader }
						: {},
				});
			},
			...extra,
		});
	// keychainのwithTimeoutの呼び出し回数。利用者用のkeyの送信先の解決は、これを経てkeychainを読む。
	const keychainWithTimeoutCalls = () => timeouts.length;
	return { run, sent, keychainWithTimeoutCalls, home };
}

const context = (id: string) => ({
	hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: `harnessforce agent_session_id: ${id}\n\n${usingHarnessforceBody}`,
	},
});

// client-collection-control.md「既存の端末の更新」: 選び直す手順は、sessionの開始で示した場合だけ記録する。
describe("the one-time line for a machine from before this spec", () => {
	const legacyConfig = {
		send_content: true,
		legacy_defaults: ["send_content", "include_projects"],
	};
	const shownOf = (home: string) =>
		JSON.parse(readFileSync(join(home, ".harnessforce", "config.json"), "utf8"))
			.legacy_notices_shown;

	it("shows it once and records it", async () => {
		const { run, home } = setup();
		mergeDeviceConfig(home, legacyConfig);
		const first = await run();
		expect(JSON.parse(first.out).systemMessage).toContain(
			"This machine still sends as it did before you could choose",
		);
		expect(shownOf(home)).toEqual(["session_start"]);
		const second = await run();
		expect(JSON.parse(second.out)).not.toHaveProperty("systemMessage");
	});

	// 出力が届かずにhookが止まった回を、示したと記録しない。
	it("records it only after writing it out", async () => {
		const { run, home } = setup();
		mergeDeviceConfig(home, legacyConfig);
		const shownWhenWritten: unknown[] = [];
		await run(undefined, {
			stdout: (text: string) => {
				if (text.includes("systemMessage"))
					shownWhenWritten.push(shownOf(home));
			},
		});
		expect(shownWhenWritten).toEqual([undefined]);
		expect(shownOf(home)).toEqual(["session_start"]);
	});

	it("does not record it when a warning of higher priority took its place", async () => {
		const { run, home } = setup({ status: 503 });
		mergeDeviceConfig(home, legacyConfig);
		const result = await run();
		expect(JSON.parse(result.out).systemMessage).not.toContain(
			"This machine still sends",
		);
		expect(shownOf(home)).toBeUndefined();
	});
});

describe("harnessforce hook session-start", () => {
	it("registers the Codex session with the user key and prints the session context", async () => {
		const { run, sent } = setup();
		const result = await run();
		expect(result.code).toBe(0);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.url).toBe(`${ENDPOINT}/v1/sessions`);
		expect(sent[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
		expect(sent[0]?.redirect).toBe("error");
		const body = sent[0]?.body as unknown[];
		const [registration] = body;
		expect(registration).toEqual({
			agent: "codex",
			agent_session_id: "sess-1",
			repository: "github.com/acme/web",
			branch: "feature/ENG-42",
			commit: "a".repeat(40),
			source: "hook",
			started_at: NOW.toISOString(),
			// client-collection-control.md「metadataだけの構成」: 端末の選択から書く送信の構成。
			send_configuration: {
				otlp: { logs: true, traces: true, metrics: true },
				content: { prompts: true, model_and_tools: true },
				config_and_usage: true,
			},
		});
		expect(isRegistration(registration)).toBe(true);
		expect(JSON.parse(result.out)).toEqual(context("sess-1"));
		expect(result.out + result.err).not.toContain(KEY);
	});

	// client-collection-control.md「sessionへの振り分け」: 転送口は、記録したCODEX_HOMEの`config.toml`から本文の区分を読む。
	it.each([
		[
			"the absolute CODEX_HOME of the hook",
			"/data/codex-team",
			"/data/codex-team",
		],
		["~/.codex when CODEX_HOME is not set", undefined, ".codex"],
		["~/.codex when CODEX_HOME is relative", "codex-rel", ".codex"],
	])(
		"records %s in the decision of the session",
		async (_, codexHome, expected) => {
			const { run, home } = setup(
				codexHome === undefined ? {} : { env: { CODEX_HOME: codexHome } },
			);
			await run();
			const record = await readSessionRecord(home, "codex", "sess-1");
			expect(record?.link.codexHome).toBe(
				isAbsolute(expected) ? expected : join(home, expected),
			);
		},
	);

	it("claims source=cli with the issue only when HARNESSFORCE_ISSUE is a valid identifier", async () => {
		const valid = setup({ env: { HARNESSFORCE_ISSUE: "ENG-42" } });
		await valid.run();
		const validBody = valid.sent[0]?.body as {
			source: string;
			issue_identifier: string;
		}[];
		expect(validBody[0]).toMatchObject({
			source: "cli",
			issue_identifier: "ENG-42",
		});
		const invalid = setup({ env: { HARNESSFORCE_ISSUE: "not an issue" } });
		await invalid.run();
		const invalidBody = invalid.sent[0]?.body as Record<string, unknown>[];
		const [registration] = invalidBody;
		expect(registration).toMatchObject({ source: "hook" });
		expect(registration).not.toHaveProperty("issue_identifier");
	});

	it.each([
		["startup", true],
		["clear", true],
		["fork", true],
		[undefined, true],
		["resume", false],
		["compact", false],
	])(
		"source %s sends=%s, and always prints the context",
		async (source, sends) => {
			const { run, sent } = setup({
				input: {
					session_id: "sess-1",
					cwd: "/work/web",
					...(source ? { source } : {}),
				},
			});
			const result = await run();
			expect(sent).toHaveLength(sends ? 1 : 0);
			expect(JSON.parse(result.out)).toEqual(context("sess-1"));
		},
	);

	it("reads the workspace and the endpoint from the Claude Code user settings when the environment has none", async () => {
		const { run, sent } = setup({
			env: { HARNESSFORCE_WORKSPACE_ID: "", HARNESSFORCE_ENDPOINT: "" },
			userSettingsEnv: {
				HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
				HARNESSFORCE_ENDPOINT: ENDPOINT,
			},
		});
		await run();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.url).toBe(`${ENDPOINT}/v1/sessions`);
	});

	// correlation.md「hookの警告」: Codexのhookは、session contextのJSONのobjectの`systemMessage`で警告を出す。
	const warned = (message: string) => ({
		...context("sess-1"),
		systemMessage: message,
	});
	const KEY_MISSING =
		"Harnessforce cannot find your ingest key, so sessions are not being registered and telemetry is not being sent. Run `harnessforce login`";
	const KEY_UNREADABLE =
		"Harnessforce could not read your ingest key from the OS keychain, so sessions may not be registered and telemetry may not be sent. Unlock the keychain or run `harnessforce login`";
	const DESTINATION_MISMATCH =
		"Sessions are not being registered because the Harnessforce destination differs from the one saved by `harnessforce login`. Run `harnessforce login` again";
	const NOT_CONFIGURED =
		"Harnessforce sending is not configured. Run `harnessforce login`";
	const INVALID_ENDPOINT =
		"The Harnessforce destination is invalid. Run `harnessforce login` again";
	const REGISTRATION_FAILED =
		"Harnessforce session registration failed. Check your network connection";

	it.each([
		[
			"no workspace and no endpoint",
			{ HARNESSFORCE_WORKSPACE_ID: "", HARNESSFORCE_ENDPOINT: "" },
		],
		// login済みのWorkspaceも、Workspace用のkeyも無い端末。`HARNESSFORCE_WORKSPACE_ID`は送るWorkspaceを決めない。
		["no logged-in workspace", {}, false],
		["no endpoint", { HARNESSFORCE_ENDPOINT: "" }],
	])(
		"warns that sending is not configured with %s",
		async (_name, env, allows = true) => {
			const { run, sent } = setup({ env, allows });
			const result = await run();
			expect(result.code).toBe(0);
			expect(sent).toEqual([]);
			expect(result.err).toContain(NOT_CONFIGURED);
			expect(JSON.parse(result.out)).toEqual(warned(NOT_CONFIGURED));
		},
	);

	it("warns about an endpoint that is set but not allowed", async () => {
		const { run, sent } = setup({
			env: { HARNESSFORCE_ENDPOINT: "http://ingest.example.test" },
		});
		const result = await run();
		expect(sent).toEqual([]);
		expect(JSON.parse(result.out)).toEqual(warned(INVALID_ENDPOINT));
	});

	it.each(["resume", "compact"])(
		"does not warn on source %s even when sending is not configured",
		async (source) => {
			const { run } = setup({
				env: { HARNESSFORCE_WORKSPACE_ID: "", HARNESSFORCE_ENDPOINT: "" },
				input: { session_id: "sess-1", cwd: "/work/web", source },
			});
			const result = await run();
			expect(JSON.parse(result.out)).toEqual(context("sess-1"));
		},
	);

	it("never sends the key to a destination other than the origin pinned by login", async () => {
		const { run, sent } = setup({
			env: { HARNESSFORCE_ENDPOINT: "https://elsewhere.example.test/base" },
		});
		const result = await run();
		expect(sent).toEqual([]);
		expect(result.code).toBe(0);
		expect(result.err).not.toContain(KEY);
		expect(JSON.parse(result.out)).toEqual(warned(DESTINATION_MISMATCH));
	});

	it.each([
		["no key", { items: {} }, KEY_MISSING],
		[
			"an unavailable keychain",
			{
				available: false,
				items: {
					[ingestKeyAccount(WORKSPACE)]: KEY,
					[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
				},
			},
			KEY_UNREADABLE,
		],
		[
			"a key without the origin pinned by login",
			{ items: { [ingestKeyAccount(WORKSPACE)]: KEY } },
			DESTINATION_MISMATCH,
		],
		["a failing keychain", { failRead: true }, KEY_UNREADABLE],
	])(
		"sends nothing, exits 0 and warns with %s",
		async (_name, keychain, message) => {
			const { run, sent } = setup({ keychain });
			const result = await run();
			expect(sent).toEqual([]);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.out)).toEqual(warned(message));
		},
	);

	it("asks for the MCP login in one line only when the server cannot be used", async () => {
		for (const [isMcpNotReady, expected] of [
			[true, true],
			[false, false],
		] as const) {
			const result = await runCli(["hook", "session-start"], {
				homeDir: tempDir("hf-hook-home-"),
				isMcpNotReady: async () => isMcpNotReady,
				readStdin: async () =>
					Buffer.from(
						JSON.stringify({
							session_id: "sess-1",
							cwd: "/work/web",
							source: "startup",
						}),
					),
			});
			const lines = String(
				JSON.parse(result.out).hookSpecificOutput.additionalContext,
			).split("\n");
			expect(lines[0]).toBe("harnessforce agent_session_id: sess-1");
			expect(lines[1]?.includes("codex mcp login harnessforce")).toBe(expected);
		}
	});

	it("bounds the keychain read by 1 second and warns that a slower read could not read the key", async () => {
		const { keychain, timeouts } = fakeKeychain();
		const hanging = { ...keychain, get: () => new Promise<never>(() => {}) };
		keychain.withTimeout = (ms) => {
			timeouts.push(ms);
			return hanging;
		};
		const sent: unknown[] = [];
		const started = Date.now();
		const home = tempDir("hf-hook-home-");
		allowRepositories(home, WORKSPACE, ["github.com/acme/web"]);
		const result = await runCli(["hook", "session-start"], {
			homeDir: home,
			env: {
				HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
				HARNESSFORCE_ENDPOINT: ENDPOINT,
			},
			keychain,
			now: () => NOW,
			hookGit: gitRepo as never,
			readStdin: async () =>
				Buffer.from(
					JSON.stringify({
						session_id: "sess-1",
						cwd: "/work/web",
						source: "startup",
					}),
				),
			fetch: async (url) => {
				sent.push(url);
				return new Response(null, { status: 202 });
			},
		});
		expect(Date.now() - started).toBeLessThan(3_000);
		expect(timeouts).toEqual([1_000]);
		expect(sent).toEqual([]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toEqual(warned(KEY_UNREADABLE));
	});

	it("sends nothing outside a git repository", async () => {
		const { run, sent } = setup({ git: async () => undefined });
		const result = await run();
		expect(sent).toEqual([]);
		// 設定の不備ではないため警告にせず、送らない理由の1行だけを示す。
		expect(JSON.parse(result.out)).toEqual(
			warned(
				"Harnessforce is not sending this session yet: this directory is not a Git repository with a GitHub remote, so it cannot be matched to a Project. This machine holds the start of the session for 7 days and sends it once the session works in a repository that is sent; `harnessforce import` brings in its cost",
			),
		);
	});

	it("holds the start of a Codex session in a repository that is not assigned", async () => {
		const { run, home } = setup({
			git: (async (cwd: string, args: readonly string[]) =>
				args[0] === "remote" && args.length > 1
					? "git@github.com:acme/other.git"
					: gitRepo(cwd, args)) as typeof gitRepo,
		});
		await run();
		expect(
			await readSessionAttribution(home, {
				agent: "codex",
				sessionId: "sess-1",
			}),
		).toMatchObject({
			held: [
				{
					repository: "github.com/acme/other",
					reason: "not_assigned",
					includesStart: true,
				},
			],
		});
	});

	it("shows why it is not sending in a repository that is not assigned", async () => {
		const { run, sent } = setup({
			git: (async (cwd: string, args: readonly string[]) =>
				args[0] === "remote" && args.length > 1
					? "git@github.com:acme/other.git"
					: gitRepo(cwd, args)) as typeof gitRepo,
		});
		const result = await run();
		expect(sent).toEqual([]);
		expect(JSON.parse(result.out)).toEqual(
			warned(
				"Harnessforce is not sending this session yet: this repository is not assigned to a Project. This machine holds the start, work locations and commits of the session for 7 days and sends them once this repository can be sent; `harnessforce import` brings in its cost. Run `harnessforce link`",
			),
		);
	});

	it("shows why it is not sending in Japanese where the locale is Japanese", async () => {
		const { run } = setup({
			env: { LANG: "ja_JP.UTF-8" },
			git: (async (cwd: string, args: readonly string[]) =>
				args[0] === "remote" && args.length > 1
					? "git@github.com:acme/other.git"
					: gitRepo(cwd, args)) as typeof gitRepo,
		});
		expect(JSON.parse((await run()).out)).toEqual(
			warned(
				"Harnessforceはこのsessionをまだ送っていません: このrepositoryはProjectに割り当てられていません。この端末はsessionの開始と作業の記録を7日間保留し、このrepositoryを送れるようになったら送ります。費用は`harnessforce import`で取り込めます。`harnessforce link`を実行してください",
			),
		);
	});

	it("says in Japanese that the cost of a session outside a repository comes in with import", async () => {
		const { run } = setup({
			env: { LANG: "ja_JP.UTF-8" },
			git: async () => undefined,
		});
		expect(JSON.parse((await run()).out).systemMessage).toMatch(
			/この端末はsessionの開始を7日間保留し、送るrepositoryでsessionが作業したら送ります。費用は`harnessforce import`で取り込めます$/,
		);
	});

	it("sends from the workspace that assigned the repository, whatever HARNESSFORCE_WORKSPACE_ID says", async () => {
		const { run, sent } = setup({
			env: { HARNESSFORCE_WORKSPACE_ID: "ws-other" },
		});
		await run();
		expect(sent.map((s) => s.headers.authorization)).toEqual([`Bearer ${KEY}`]);
	});

	it("says nothing and sends nothing when Codex is not a selected agent", async () => {
		const { run, sent } = setup({ allows: false, agents: ["claude_code"] });
		const result = await run();
		expect(sent).toEqual([]);
		expect(JSON.parse(result.out)).toEqual(context("sess-1"));
	});

	it("sends the registration but no config snapshot when omit-config-and-usage is on", async () => {
		const { run, sent } = setup({
			codexConfig: 'model = "gpt-5.5"\n',
			omitsConfigAndUsage: true,
		});
		await run(undefined, { hookTmpDir: tempDir("hf-hook-tmp-") });
		expect(sent.map((s) => s.url)).toEqual([`${ENDPOINT}/v1/sessions`]);
	});

	it("on 401 writes the revoked-key message to stderr and as the systemMessage", async () => {
		const { run } = setup({ status: 401 });
		const result = await run();
		expect(result.code).toBe(0);
		expect(result.err).toContain(REVOKED);
		expect(JSON.parse(result.out)).toEqual(warned(REVOKED));
	});

	it("exits 0 and warns about the failed registration when the network is down", async () => {
		const { run } = setup({ fetchFails: true });
		const result = await run();
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toEqual(warned(REGISTRATION_FAILED));
	});

	it.each([400, 500, 503])(
		"warns about the failed registration on HTTP %i",
		async (status) => {
			const { run } = setup({ status });
			const result = await run();
			expect(result.code).toBe(0);
			expect(JSON.parse(result.out)).toEqual(warned(REGISTRATION_FAILED));
		},
	);

	// correlation.md「Codex」: Codexのlogsは既定の1秒ごとに送り、送信の間隔を延ばすようには勧めない。
	it.each([
		["no OTEL_BLRP_SCHEDULE_DELAY", {}],
		["OTEL_BLRP_SCHEDULE_DELAY of 1000", { OTEL_BLRP_SCHEDULE_DELAY: "1000" }],
	])(
		"registers without a warning about the send interval with %s",
		async (_, env) => {
			const { run, sent } = setup({ codexConfig: HARNESSFORCE_EXPORTER, env });
			const result = await run();
			expect(result.code).toBe(0);
			expect(sent).toHaveLength(1);
			expect(JSON.parse(result.out)).toEqual(context("sess-1"));
		},
	);

	it("shows the deadline of a client update", async () => {
		const updateHeader =
			'status=deprecated, latest="9.9.9", reason=security, deadline=@1794268800';
		const { run } = setup({ codexConfig: HARNESSFORCE_EXPORTER, updateHeader });
		expect(JSON.parse((await run()).out).systemMessage).toContain(
			"A security update for Harnessforce CLI is available",
		);
	});

	it("tells the version to update to when the Node.js is unpatched, and still registers", async () => {
		const { run, sent } = setup({
			codexConfig: HARNESSFORCE_EXPORTER,
			nodeVersion: "24.23.0",
		});
		const result = await run();
		expect(JSON.parse(result.out).systemMessage).toBe(
			"Node.js 24.23.0 has unfixed security issues. Update Node.js to 24.24.0 or later",
		);
		expect(sent.length).toBeGreaterThan(0);
	});

	it("exits 0 with no output for an input it cannot use", async () => {
		for (const input of [
			"not json",
			{ cwd: "/work/web" },
			{ session_id: "sess-1" },
			{ session_id: "sess-1", cwd: "relative/dir" },
			{ session_id: "has space", cwd: "/work/web" },
		]) {
			const { run, sent } = setup({ input });
			const result = await run();
			expect(result.code).toBe(0);
			expect(result.out).toBe("");
			expect(sent).toEqual([]);
		}
	});

	// correlation.md「Codexのhook」「Codexを組織で配る」: managed settingsのfileのWorkspace用のkeyを、そのfileの送信先へ送る。
	describe("with the Workspace key in the managed settings file", () => {
		const WORKSPACE_KEY = "hf_ik_workspacekeyvalue";
		const MANAGED_ENDPOINT = "https://managed.example.test/org";
		const WORKSPACE_REVOKED =
			"The Workspace's ingest key has been revoked. Contact a Workspace administrator";
		const managed = (env: Record<string, string>) => managedDir({ env });

		it("registers with that key at that file's endpoint without reading the keychain", async () => {
			const { run, sent, keychainWithTimeoutCalls } = setup({
				managedDir: managed({
					HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY,
					HARNESSFORCE_ENDPOINT: MANAGED_ENDPOINT,
				}),
			});
			const result = await run();
			expect(result.code).toBe(0);
			expect(keychainWithTimeoutCalls()).toBe(0);
			expect(sent).toHaveLength(1);
			expect(sent[0]?.url).toBe(`${MANAGED_ENDPOINT}/v1/sessions`);
			expect(sent[0]?.headers.authorization).toBe(`Bearer ${WORKSPACE_KEY}`);
			expect(JSON.parse(result.out)).toEqual(context("sess-1"));
			expect(result.out + result.err).not.toContain(WORKSPACE_KEY);
		});

		it("takes the last value of managed-settings.json and the .json drop-ins not starting with a dot", async () => {
			const { run, sent } = setup({
				managedDir: managedDir(
					{
						env: {
							HARNESSFORCE_INGEST_KEY: "hf_ik_base",
							HARNESSFORCE_ENDPOINT: "https://base.example.test",
						},
					},
					{
						"10-key.json": JSON.stringify({
							env: { HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY },
						}),
						"20-endpoint.json": JSON.stringify({
							env: { HARNESSFORCE_ENDPOINT: MANAGED_ENDPOINT },
						}),
						".30-hidden.json": JSON.stringify({
							env: { HARNESSFORCE_INGEST_KEY: "hf_ik_hidden" },
						}),
						"30-other.txt": JSON.stringify({
							env: { HARNESSFORCE_INGEST_KEY: "hf_ik_other" },
						}),
					},
				),
			});
			await run();
			expect(sent[0]?.url).toBe(`${MANAGED_ENDPOINT}/v1/sessions`);
			expect(sent[0]?.headers.authorization).toBe(`Bearer ${WORKSPACE_KEY}`);
		});

		it("does not claim source=cli with the issue", async () => {
			const { run, sent } = setup({
				env: { HARNESSFORCE_ISSUE: "ENG-42" },
				managedDir: managed({
					HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY,
					HARNESSFORCE_ENDPOINT: MANAGED_ENDPOINT,
				}),
			});
			await run();
			const body = sent[0]?.body as Record<string, unknown>[];
			const [registration] = body;
			expect(registration).toMatchObject({ source: "hook" });
			expect(registration).not.toHaveProperty("issue_identifier");
		});

		it("registers even when the process has no HARNESSFORCE_WORKSPACE_ID or HARNESSFORCE_ENDPOINT", async () => {
			const { run, sent } = setup({
				env: { HARNESSFORCE_WORKSPACE_ID: "", HARNESSFORCE_ENDPOINT: "" },
				managedDir: managed({
					HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY,
					HARNESSFORCE_ENDPOINT: MANAGED_ENDPOINT,
				}),
			});
			const result = await run();
			expect(sent[0]?.url).toBe(`${MANAGED_ENDPOINT}/v1/sessions`);
			expect(JSON.parse(result.out)).toEqual(context("sess-1"));
		});

		it("warns that sending is not configured when the file has no endpoint, without using the process endpoint", async () => {
			const { run, sent, keychainWithTimeoutCalls } = setup({
				managedDir: managed({ HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY }),
			});
			const result = await run();
			expect(sent).toEqual([]);
			expect(keychainWithTimeoutCalls()).toBe(0);
			expect(result.err).toContain(
				"harnessforce: session registration skipped (invalid endpoint)",
			);
			expect(JSON.parse(result.out)).toEqual(warned(NOT_CONFIGURED));
		});

		it("warns about an endpoint in the file that is not allowed", async () => {
			const { run, sent } = setup({
				managedDir: managed({
					HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY,
					HARNESSFORCE_ENDPOINT: "http://managed.example.test",
				}),
			});
			const result = await run();
			expect(sent).toEqual([]);
			expect(JSON.parse(result.out)).toEqual(warned(INVALID_ENDPOINT));
		});

		it("on 401 tells the user to contact a Workspace administrator", async () => {
			const { run } = setup({
				status: 401,
				managedDir: managed({
					HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY,
					HARNESSFORCE_ENDPOINT: MANAGED_ENDPOINT,
				}),
			});
			const result = await run();
			expect(result.code).toBe(0);
			expect(result.err).toContain(WORKSPACE_REVOKED);
			expect(JSON.parse(result.out)).toEqual(warned(WORKSPACE_REVOKED));
		});

		it("uses the user key when the file has only the endpoint, and ignores HARNESSFORCE_INGEST_KEY in the environment", async () => {
			const { run, sent } = setup({
				env: { HARNESSFORCE_INGEST_KEY: WORKSPACE_KEY },
				managedDir: managed({ HARNESSFORCE_ENDPOINT: MANAGED_ENDPOINT }),
			});
			await run();
			expect(sent[0]?.url).toBe(`${ENDPOINT}/v1/sessions`);
			expect(sent[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
		});
	});

	it("rejects an unknown event or extra arguments with the usage", async () => {
		const { run } = setup();
		for (const args of [
			["hook"],
			["hook", "session-end"],
			["hook", "session-start", "x"],
			["hook", "stop", "x"],
		]) {
			const result = await run(args);
			expect(result.code).toBe(1);
			expect(result.err).toContain("Usage: harnessforce hook session-start");
		}
	});
});

// correlation.md「Codexのhook」: SessionStartは登録と並行して、Codexの構成のconfig snapshotを送る。
// Windowsでは既定の`/nonexistent/hf-tmp`を作れ、他のtestの印が残るため、testごとに状態のdirectoryを分ける。
describe("harnessforce hook session-start config snapshot", () => {
	const MODEL = { kind: "model", source: "user", id: "gpt-5.5" };
	const warned = (message: string) => ({
		...context("sess-1"),
		systemMessage: message,
	});
	const snapshotsOf = (sent: Sent[]) =>
		sent.filter((s) => s.url === `${ENDPOINT}/v1/config-snapshots`);

	it("sends the codex config snapshot with the registration", async () => {
		const { run, sent } = setup({ codexConfig: 'model = "gpt-5.5"\n' });
		const result = await run(undefined, {
			hookTmpDir: tempDir("hf-hook-tmp-"),
		});
		expect(result.code).toBe(0);
		expect(sent.map((s) => s.url).sort()).toEqual([
			`${ENDPOINT}/v1/config-snapshots`,
			`${ENDPOINT}/v1/sessions`,
		]);
		const body = snapshotsOf(sent)[0]?.body as Record<string, unknown>[];
		const [snapshot] = body;
		expect(snapshot).toMatchObject({
			agent: "codex",
			agent_session_id: "sess-1",
			components: [expect.objectContaining(MODEL)],
		});
		expect(JSON.parse(result.out)).toEqual(context("sess-1"));
	});

	// client-collection-control.md「hookの送信」: 利用者用のkeyでは、gitのrepositoryの外でconfig snapshotも送らない。
	it("sends no snapshot outside a git repository and not on resume", async () => {
		const outside = setup({
			codexConfig: 'model = "gpt-5.5"\n',
			git: async () => undefined,
		});
		await outside.run(undefined, { hookTmpDir: tempDir("hf-hook-tmp-") });
		expect(outside.sent).toEqual([]);

		const resumed = setup({
			codexConfig: 'model = "gpt-5.5"\n',
			input: { session_id: "sess-1", cwd: "/work/web", source: "resume" },
		});
		await resumed.run(undefined, { hookTmpDir: tempDir("hf-hook-tmp-") });
		expect(resumed.sent).toEqual([]);
	});

	it("sends no snapshot when nothing is configured", async () => {
		const { run, sent } = setup();
		await run(undefined, { hookTmpDir: tempDir("hf-hook-tmp-") });
		expect(snapshotsOf(sent)).toEqual([]);
	});

	it("marks the session unauthorized when the snapshot gets 401 and then skips it", async () => {
		const tmp = tempDir("hf-hook-tmp-");
		const first = setup({
			codexConfig: 'model = "gpt-5.5"\n',
			status: 401,
		});
		const result = await first.run(undefined, { hookTmpDir: tmp });
		expect(JSON.parse(result.out)).toEqual(warned(REVOKED));

		const again = setup({ codexConfig: 'model = "gpt-5.5"\n' });
		await again.run(undefined, { hookTmpDir: tmp });
		expect(snapshotsOf(again.sent)).toEqual([]);
	});
});

// client-collection-control.md「session contextの量」: Codexのhookも、pluginのhookと同じ量を注入する。
describe("the amount of session context", () => {
	const additionalContextOf = (out: string) =>
		JSON.parse(out).hookSpecificOutput?.additionalContext as string | undefined;

	it("injects the session ID line, the sending status and the linking guide for minimal", async () => {
		const { run, home } = setup();
		mergeDeviceConfig(home, {
			session_context: "minimal",
			send_content: false,
		});
		const result = await run();
		expect(additionalContextOf(result.out)).toBe(
			`harnessforce agent_session_id: sess-1\nharnessforce: sending this session without content.\n\n${linkingGuide}`,
		);
	});

	it("injects the reason a session is not sent for minimal", async () => {
		const { run, home } = setup({ allows: false });
		mergeDeviceConfig(home, { session_context: "minimal" });
		allowRepositories(home, WORKSPACE, ["github.com/acme/other"]);
		const context = additionalContextOf((await run()).out) ?? "";
		expect(context.split("\n")[1]).toMatch(
			/^Harnessforce is not sending this session: /,
		);
		expect(context.endsWith(linkingGuide)).toBe(true);
	});

	it("injects nothing for none but still shows why the session is not sent", async () => {
		const { run, home } = setup({ allows: false });
		mergeDeviceConfig(home, { session_context: "none" });
		allowRepositories(home, WORKSPACE, ["github.com/acme/other"]);
		const out = JSON.parse((await run()).out);
		expect(out).not.toHaveProperty("hookSpecificOutput");
		expect(out.systemMessage).toMatch(
			/^Harnessforce is not sending this session yet: /,
		);
	});

	// 送れていない端末で、送っているかのように示さない。
	it("leaves out the sending status for minimal when the key is missing", async () => {
		const { run, home } = setup({ keychain: { items: {} } });
		mergeDeviceConfig(home, { session_context: "minimal" });
		const out = JSON.parse((await run()).out);
		expect(out.hookSpecificOutput.additionalContext).toBe(
			`harnessforce agent_session_id: sess-1\n\n${linkingGuide}`,
		);
		expect(out.systemMessage).toEqual(expect.any(String));
	});

	it("injects the full text on a machine that never chose", async () => {
		const { run } = setup();
		expect(JSON.parse((await run()).out)).toMatchObject(context("sess-1"));
	});
});
