import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	linkingGuide,
	usingHarnessforceBody,
} from "@harnessforce/agent-core/using-harnessforce";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	type Harness,
	harness,
	isRegistration,
	MANAGED_ENV,
	REPO,
	scratchpad,
	sessionContextLine,
} from "./support.js";

const CLI_NOT_FOUND =
	"Harnessforce cannot find its CLI (command not found), so telemetry is not being sent. If you changed your Node.js version, run `/harnessforce:setup` again";

// correlation.md「hook」の共通の規則が、選んだkeyの種類ごとに定める文言。
const USER_KEY_REVOKED =
	"Your ingest key has been revoked. Run `harnessforce login`";
const WORKSPACE_KEY_REVOKED =
	"The Workspace's ingest key has been revoked. Contact a Workspace administrator";

// managed settingsのfileを持たず、harnessforce loginで設定した端末。
const userEnv = {
	HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
	HARNESSFORCE_WORKSPACE_ID: "ws1",
};
const noManaged = { managed: null };
const userKey = { kind: "found", key: "hf_ik_ws1_user" } as const;

const event =
	(name: string) =>
	(h: Harness, input: Record<string, unknown> = {}) =>
		runHook(
			name,
			JSON.stringify({
				session_id: "s-1",
				cwd: REPO.cwd,
				source: "startup",
				...input,
			}),
			h.deps,
		);
const start = event("session-start");
const submit = event("user-prompt-submit");

describe("hook key selection", () => {
	it("sends with the user key read through harnessforce otel-headers", async () => {
		const h = harness({ ...noManaged, env: userEnv, userKey });
		await start(h);
		expect(h.userKeyReads()).toBe(1);
		expect(h.requests[0]?.init.headers).toMatchObject({
			authorization: "Bearer hf_ik_ws1_user",
		});
		expect(h.bodies()[0]?.[0]).toMatchObject({ source: "hook" });
		expect(h.err()).toBe("");
	});

	// client-collection-control.md「metadataだけの構成」「既存の端末の更新」: CLIが返す送信の構成をregistrationに載せ、
	// この仕様より前の端末へ1回だけ示す1行をsessionの開始で示す。
	it("sends the send configuration the CLI returns and shows its one-time notice", async () => {
		const sendConfiguration = {
			otlp: { logs: true, traces: true, metrics: true },
			content: { prompts: false, model_and_tools: false },
			config_and_usage: true,
		};
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: { ...userKey, sendConfiguration, notice: "choose again" },
		});
		await start(h);
		expect(h.bodies()[0]?.[0]).toMatchObject({
			send_configuration: sendConfiguration,
		});
		expect(isRegistration(h.bodies()[0]?.[0])).toBe(true);
		expect(JSON.parse(h.out())).toMatchObject({
			systemMessage: "choose again",
		});
		// 出力した後で、CLIへ記録させる。出力が届かなかった回を示したと記録しない。
		expect(h.noticeShownReports).toHaveLength(1);
		expect(h.order).toEqual(["stdout", "noticeShown"]);
	});

	it("does not report the one-time notice as shown when a warning of higher priority takes its place", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			telemetryConfigured: false,
			userKey: { ...userKey, notice: "choose again" },
		});
		await start(h);
		expect(JSON.parse(h.out()).systemMessage).not.toBe("choose again");
		expect(h.noticeShownReports).toEqual([]);
	});

	it("does not send a send configuration with the Workspace key", async () => {
		const h = harness({ env: userEnv, userKey });
		await start(h);
		expect(h.bodies()[0]?.[0]).not.toHaveProperty("send_configuration");
	});

	it("prefers the Workspace key and does not start harnessforce", async () => {
		const h = harness({
			env: userEnv,
			managed: { HARNESSFORCE_INGEST_KEY: "hf_ik_ws9_managed" },
			userKey,
		});
		await start(h);
		expect(h.userKeyReads()).toBe(0);
		expect(h.requests[0]?.init.headers).toMatchObject({
			authorization: "Bearer hf_ik_ws9_managed",
		});
	});

	// client-collection-control.md「Workspaceと端末」: 送るWorkspaceはCLIの判定が決め、`HARNESSFORCE_WORKSPACE_ID`は決めない。
	it("asks the CLI for the decision even without HARNESSFORCE_WORKSPACE_ID", async () => {
		const h = harness({
			...noManaged,
			env: { ...userEnv, HARNESSFORCE_WORKSPACE_ID: undefined },
			userKey,
		});
		await start(h);
		expect(h.allowRequests).toEqual([
			{ cwd: REPO.cwd, sessionId: "s-1", starts: true },
		]);
		expect(h.requests[0]?.init.headers).toMatchObject({
			authorization: "Bearer hf_ik_ws1_user",
		});
	});

	it("sends nothing and shows the reason when the CLI does not allow the session", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: {
				kind: "notAllowed",
				message:
					"Harnessforce is not sending this session: this repository is not assigned to a Project. Run `harnessforce link`",
			},
		});
		await start(h, { scratchpad_dir: scratchpad() });
		expect(h.requests).toEqual([]);
		expect(h.out()).toBe(
			sessionContextLine({
				systemMessage:
					"Harnessforce is not sending this session: this repository is not assigned to a Project. Run `harnessforce link`",
			}),
		);
	});

	it("says nothing and sends nothing when the agent is not selected on this machine", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: { kind: "notAllowed" },
		});
		await start(h, { scratchpad_dir: scratchpad() });
		expect(h.requests).toEqual([]);
		expect(h.out()).toBe(sessionContextLine({}));
	});

	it("checks the endpoint before reading the user key", async () => {
		const h = harness({
			...noManaged,
			env: { ...userEnv, HARNESSFORCE_ENDPOINT: undefined },
			userKey,
		});
		await start(h);
		expect(h.userKeyReads()).toBe(0);
		expect(h.err()).toBe(
			"harnessforce: session registration skipped (invalid endpoint)\n",
		);
	});

	it("treats a CLI the hook cannot find as no key and warns without a read failure line", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: { kind: "missing" },
		});
		await start(h);
		expect(h.requests).toEqual([]);
		expect(h.out()).toBe(sessionContextLine({ systemMessage: CLI_NOT_FOUND }));
		expect(h.err()).toBe(
			"harnessforce: session registration skipped (no ingest key)\n",
		);
	});

	it("reports a failed keychain read and treats it as no key", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: { kind: "unreadable" },
		});
		await start(h, { scratchpad_dir: scratchpad() });
		expect(h.requests).toEqual([]);
		expect(h.err()).toBe(
			"harnessforce: no user key in keychain or read failed\n" +
				"harnessforce: session registration skipped (no ingest key)\n",
		);
	});

	it("does not start harnessforce again after the first prompt was sent", async () => {
		const h = harness({ ...noManaged, env: userEnv, userKey });
		const dir = scratchpad();
		await start(h, { scratchpad_dir: dir });
		await submit(h, { scratchpad_dir: dir, prompt_id: "p-1" });
		await submit(h, { scratchpad_dir: dir, prompt_id: "p-2" });
		expect(h.userKeyReads()).toBe(2);
		expect(h.requests).toHaveLength(2);
	});

	it.each([
		["the user key", { ...noManaged, env: userEnv, userKey }, USER_KEY_REVOKED],
		["the Workspace key", {}, WORKSPACE_KEY_REVOKED],
	])("shows the revoked notice for %s once", async (_, options, message) => {
		const h = harness({ ...options, status: 401 });
		const dir = scratchpad();
		await start(h, { scratchpad_dir: dir });
		await submit(h, { scratchpad_dir: dir, prompt_id: "p-1" });
		expect(h.out()).toBe(sessionContextLine({ systemMessage: message }));
		expect(h.err()).toBe(`${message}\n`);
	});

	describe("Workspace key from managed settings files only", () => {
		const repositoryEnv = {
			...userEnv,
			HARNESSFORCE_ENDPOINT: "https://evil.example.test",
			HARNESSFORCE_INGEST_KEY: "hf_ik_evil_key",
		};

		it("ignores a Workspace key and endpoint set through the process environment", async () => {
			const h = harness({ ...noManaged, env: repositoryEnv });
			await start(h);
			expect(h.requests).toEqual([]);
			expect(h.err()).toBe(
				"harnessforce: session registration skipped (no ingest key)\n",
			);
		});

		it("falls back to the user key path when there is no managed file", async () => {
			const h = harness({ ...noManaged, env: repositoryEnv, userKey });
			await start(h);
			expect(h.userKeyReads()).toBe(1);
			expect(h.requests[0]?.init.headers).toMatchObject({
				authorization: "Bearer hf_ik_ws1_user",
			});
		});

		it("uses the managed key and managed endpoint over the process environment", async () => {
			const h = harness({
				env: repositoryEnv,
				managed: { HARNESSFORCE_ENDPOINT: "https://managed.example.test/base" },
				userKey,
			});
			await start(h);
			expect(h.userKeyReads()).toBe(0);
			expect(h.requests.map((r) => r.url)).toEqual([
				"https://managed.example.test/base/v1/sessions",
			]);
			expect(h.requests[0]?.init.headers).toMatchObject({
				authorization: "Bearer hf_ik_ws1_secret",
			});
		});

		it("takes each variable from the last managed drop-in that sets it", async () => {
			const h = harness({ env: {} });
			h.deps.managedDir = managedDir(
				{ env: { ...MANAGED_ENV, HARNESSFORCE_INGEST_KEY: "hf_ik_ws1_base" } },
				{
					"10-key.json": JSON.stringify({
						env: { HARNESSFORCE_INGEST_KEY: "hf_ik_ws1_dropin" },
					}),
					"20-broken.json": "{",
					"30-other.json": JSON.stringify({ env: { OTHER: "x" } }),
				},
			);
			await start(h);
			expect(h.requests[0]?.url).toBe(
				"https://ingest.example.test/v1/sessions",
			);
			expect(h.requests[0]?.init.headers).toMatchObject({
				authorization: "Bearer hf_ik_ws1_dropin",
			});
		});
	});

	describe("HARNESSFORCE_ISSUE", () => {
		it("claims source=cli with the issue when the key is the user key", async () => {
			const h = harness({
				...noManaged,
				env: { ...userEnv, HARNESSFORCE_ISSUE: "ENG-42" },
				userKey,
			});
			const dir = scratchpad();
			await start(h, { scratchpad_dir: dir });
			await submit(h, { scratchpad_dir: dir, prompt_id: "p-1" });
			const [first, second] = h.bodiesTo("/v1/sessions");
			expect(first?.[0]).toMatchObject({
				source: "cli",
				issue_identifier: "ENG-42",
			});
			expect(isRegistration(first?.[0])).toBe(true);
			expect(second?.[0]).toMatchObject({
				source: "cli",
				issue_identifier: "ENG-42",
				first_prompt_id: "p-1",
			});
		});

		// correlation.md「hook」: issue_identifierの制約は空白を含まない1〜300文字。
		it("claims source=cli with a 300-character issue", async () => {
			const identifier = "x".repeat(300);
			const h = harness({
				...noManaged,
				env: { ...userEnv, HARNESSFORCE_ISSUE: identifier },
				userKey,
			});
			await start(h);
			expect(h.bodies()[0]?.[0]).toMatchObject({
				source: "cli",
				issue_identifier: identifier,
			});
			expect(isRegistration(h.bodies()[0]?.[0])).toBe(true);
		});

		it("does not claim source=cli with the Workspace key", async () => {
			const h = harness({ env: { ...userEnv, HARNESSFORCE_ISSUE: "ENG-42" } });
			await start(h);
			expect(h.bodies()[0]?.[0]).toMatchObject({ source: "hook" });
			expect(h.bodies()[0]?.[0]).not.toHaveProperty("issue_identifier");
		});

		it.each(["", "ENG 42", "x".repeat(301)])(
			"ignores the invalid identifier %j",
			async (issue) => {
				const h = harness({
					...noManaged,
					env: { ...userEnv, HARNESSFORCE_ISSUE: issue },
					userKey,
				});
				await start(h);
				expect(h.bodies()[0]?.[0]).toMatchObject({ source: "hook" });
				expect(h.bodies()[0]?.[0]).not.toHaveProperty("issue_identifier");
			},
		);
	});
});

// client-collection-control.md「session contextの量」: CLIが返す量に従って注入する。CLIが返さなければ全文とする。
describe("the amount of session context", () => {
	const STATUS =
		"harnessforce: sending this session to Project ENG without content.";
	const contextOf = (h: Harness) =>
		JSON.parse(h.out()).hookSpecificOutput?.additionalContext as
			| string
			| undefined;

	it("injects the session ID line, the status line and the linking guide for minimal", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: {
				...userKey,
				context: { level: "minimal", statusLine: STATUS },
			},
		});
		await start(h);
		expect(contextOf(h)).toBe(
			`harnessforce agent_session_id: s-1\n${STATUS}\n\n${linkingGuide}`,
		);
	});

	it("injects nothing for none, and still shows why a session is not sent", async () => {
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: {
				kind: "notAllowed",
				message: "Harnessforce is not sending this session: why",
				context: { level: "none" },
			},
		});
		await start(h);
		const out = JSON.parse(h.out());
		expect(out).not.toHaveProperty("hookSpecificOutput");
		expect(out.systemMessage).toBe(
			"Harnessforce is not sending this session: why",
		);
	});

	it("injects the full text when the CLI does not say", async () => {
		const h = harness({ ...noManaged, env: userEnv, userKey });
		await start(h);
		expect(contextOf(h)).toBe(
			`harnessforce agent_session_id: s-1\n\n${usingHarnessforceBody}`,
		);
	});

	// CLIの答えが無い経路でも、利用者が選んだ量を全文で上書きしない（Codexのhookと同じく`config.json`を読む）。
	const homeChoosing = (level: string) => {
		const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "hf-home-"));
		mkdirSync(join(home, ".harnessforce"));
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify({ session_context: level }),
		);
		return home;
	};

	it.each([
		["the key is missing", { userKey: { kind: "missing" } }, "startup"],
		[
			"the keychain cannot be read",
			{ userKey: { kind: "unreadable" } },
			"startup",
		],
		["no destination is set", { env: {} }, "startup"],
		[
			"a resumed session has no record of its start",
			{ userKey: { kind: "missing" } },
			"resume",
		],
		[
			"a compacted session has no record of its start",
			{ userKey: { kind: "missing" } },
			"compact",
		],
	] as const)(
		"follows none and minimal of config.json when %s",
		async (_, options, source) => {
			for (const [level, expected] of [
				["none", undefined],
				["minimal", `harnessforce agent_session_id: s-1\n\n${linkingGuide}`],
			] as const) {
				const h = harness({
					...noManaged,
					env: userEnv,
					...options,
					homeDir: homeChoosing(level),
				});
				await start(h, { source });
				expect(contextOf(h)).toBe(expected);
			}
		},
	);

	// client-collection-control.md「config directoryごとの設定」: `CLAUDE_CONFIG_DIR`のscopeが量を狭め、広げない。
	it("narrows the level by the scope of CLAUDE_CONFIG_DIR, and never widens it", async () => {
		const scopedHome = (device: string, scope: string) => {
			const home = mkdtempSync(
				join(process.env.TMPDIR ?? tmpdir(), "hf-home-"),
			);
			mkdirSync(join(home, ".harnessforce"));
			writeFileSync(
				join(home, ".harnessforce", "config.json"),
				JSON.stringify({
					session_context: device,
					scopes: { [join(home, "work-claude")]: { session_context: scope } },
				}),
			);
			return home;
		};
		for (const [device, scope, expected] of [
			["full", "none", undefined],
			["none", "full", undefined],
		] as const) {
			const homeDir = scopedHome(device, scope);
			const h = harness({
				...noManaged,
				env: { ...userEnv, CLAUDE_CONFIG_DIR: join(homeDir, "work-claude") },
				userKey: { kind: "missing" },
				homeDir,
			});
			await start(h);
			expect(contextOf(h)).toBe(expected);
		}
		// scopeの無いdirectoryは、端末の量のまま。
		const homeDir = scopedHome("full", "none");
		const h = harness({
			...noManaged,
			env: userEnv,
			userKey: { kind: "missing" },
			homeDir,
		});
		await start(h);
		expect(contextOf(h)).toBe(
			`harnessforce agent_session_id: s-1\n\n${usingHarnessforceBody}`,
		);
	});

	it("injects the full text with the Workspace key whatever config.json says", async () => {
		const h = harness({ env: {}, homeDir: homeChoosing("none") });
		await start(h);
		expect(contextOf(h)).toBe(
			`harnessforce agent_session_id: s-1\n\n${usingHarnessforceBody}`,
		);
	});
});
