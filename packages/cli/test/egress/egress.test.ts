import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
	EGRESS_SCENARIOS,
	type EgressScenario,
} from "@harnessforce/test-support/egress/scenarios";
import {
	BODY_MARKERS,
	CONTENT_MARKERS,
	DISALLOWED_MARKERS,
	findLeaks,
	SECRET_MARKERS,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { CONTEXT, egressDevice } from "./device.js";

function writeRecording(): string {
	const directory = tempDir("hf-egress-recording-");
	writeFileSync(
		join(directory, "journey.rrweb.ndjson.gz"),
		gzipSync('{"type":4}\n'),
	);
	writeFileSync(
		join(directory, "journey.rrweb.json"),
		JSON.stringify({
			eventCount: 1,
			startedAt: "2026-12-21T00:00:00.000Z",
			endedAt: "2026-12-21T00:00:01.000Z",
			notRecorded: [],
		}),
	);
	return join(directory, "journey.rrweb.ndjson.gz");
}

// client-collection-control.md「送信の実物の回帰test」: 組み合わせごとに、CLIが書く設定と、CLIのhook（Codex）と
// helper（Claude Code）が端末から出すものを、手元の受け口が受けた要求で確かめる。
describe.each(EGRESS_SCENARIOS)("egress of the CLI: $name", (scenario) => {
	const { isSessionSent, isConfigAndUsageSent } = scenario.expects;
	const config = scenario.config(CONTEXT);

	it("points every setting the CLI writes at the destination of the login, with the chosen content", async () => {
		const device = await egressDevice(scenario);
		const origin = new URL(device.hf.url).origin;

		const { env } = JSON.parse(device.readHome(".claude", "settings.json")) as {
			env: Record<string, string>;
		};
		const urls = Object.entries(env).filter(([, value]) =>
			/^https?:/.test(value),
		);
		expect(urls.map(([name]) => name)).toEqual(
			expect.arrayContaining([
				"HARNESSFORCE_URL",
				"HARNESSFORCE_ENDPOINT",
				"OTEL_EXPORTER_OTLP_ENDPOINT",
			]),
		);
		for (const [, value] of urls) expect(new URL(value).origin).toBe(origin);
		const content = config.send_content === true ? "1" : "0";
		expect(env).toMatchObject({
			OTEL_LOG_USER_PROMPTS: content,
			OTEL_LOG_ASSISTANT_RESPONSES: content,
			OTEL_LOG_TOOL_DETAILS: content,
			OTEL_LOG_TOOL_CONTENT: content,
		});

		const codex = device.readHome(".codex", "config.toml");
		const codexUrls = codex.match(/https?:\/\/[^"\s]+/g) ?? [];
		expect(codexUrls.length).toBeGreaterThan(0);
		// Codexは、端末の転送口（127.0.0.1）へ送る。転送口が、判定した送信先へ送る。
		for (const value of codexUrls)
			expect(
				new URL(value).hostname === "127.0.0.1" ||
					new URL(value).origin === origin,
			).toBe(true);
		expect(codex).toContain(
			`log_user_prompt = ${config.send_content === true}`,
		);

		expect(
			JSON.parse(device.readHome(".harnessforce", "config.json")),
		).toMatchObject({
			...config,
			url: device.hf.url,
			ingest_endpoint: device.hf.ingestEndpoint,
			workspace_id: CONTEXT.workspaceId,
		});
	});

	// runtime-verification-recording.md「送信の選択」: 録画は、端末が選んだときだけ、送るrepositoryからだけ出る。
	it("uploads a recording only when chosen, and only from a repository that sends", async () => {
		const device = await egressDevice(scenario);
		const path = writeRecording();
		const upload = () =>
			device.run([
				"recordings",
				"upload",
				path,
				"--agent",
				"codex",
				"--agent-session-id",
				"egress-codex-recording",
				"--result",
				"passed",
			]);
		const sentRecordings = () =>
			device.hf
				.allIngestRequests()
				.filter((request) => request.path === "/v1/recordings");

		const configPath = join(device.home, ".harnessforce", "config.json");
		const choose = (sendRecordings: boolean) =>
			writeFileSync(
				configPath,
				JSON.stringify({
					...JSON.parse(readFileSync(configPath, "utf8")),
					send_recordings: sendRecordings,
				}),
			);

		choose(false);
		await upload();
		expect(sentRecordings()).toEqual([]);

		choose(true);
		await upload();
		expect(sentRecordings()).toHaveLength(isSessionSent ? 1 : 0);
	});

	it("sends from the Codex hooks only what the decision allows", async () => {
		const device = await egressDevice(scenario);
		const session = { session_id: "egress-codex-1", cwd: device.sessionCwd };
		const hook = async (event: string, input: Record<string, unknown>) => {
			const result = await device.run(["hook", event], {
				stdin: { ...session, ...input },
			});
			expect(result.code).toBe(0);
			return result;
		};

		await hook("session-start", {
			source: "startup",
			hook_event_name: "SessionStart",
		});
		await hook("user-prompt-submit", {
			hook_event_name: "UserPromptSubmit",
			turn_id: "turn-1",
			prompt: `${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
		});
		// もう一方のrepositoryのfileも編集する。許可していないrepositoryの作業位置は送らない。
		await hook("post-tool-use", {
			hook_event_name: "PostToolUse",
			tool_name: "apply_patch",
			tool_input: {
				command: [
					"*** Begin Patch",
					`*** Update File: ${join(device.sessionCwd, "src/a.ts")}`,
					"@@",
					`-${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.password}`,
					`+${SECRET_SHAPED.awsAccessKey}`,
					`*** Update File: ${join(device.otherCwd, "src/b.ts")}`,
					"@@",
					`-${SECRET_SHAPED.privateKeyHeader}`,
					"*** End Patch",
				].join("\n"),
			},
			tool_response: CONTENT_MARKERS.toolOutput,
		});
		await hook("stop", {
			hook_event_name: "Stop",
			last_assistant_message: CONTENT_MARKERS.response,
		});

		const requests = device.sessionRequests();
		expect(
			findLeaks(requests, [
				...SECRET_MARKERS,
				...BODY_MARKERS,
				...DISALLOWED_MARKERS,
			]),
		).toEqual([]);
		const paths = device.hf
			.ingestRequests(CONTEXT.workspaceId)
			.map((request) => request.path);
		const ingest = device.hf.ingestRequests(CONTEXT.workspaceId);
		const locations = ingest
			.filter((request) => request.path === "/v1/sessions/locations")
			.flatMap(
				(request) => JSON.parse(request.body) as { locations: unknown }[],
			)
			.flatMap((item) => item.locations);
		if (!isSessionSent && scenario.location === "allowed") {
			expect(device.hf.allIngestRequests()).toEqual([]);
			return;
		}
		expect(device.hf.allIngestRequests()).toHaveLength(paths.length);
		if (!isSessionSent) {
			// session-scope.md M7: 開始の判定が`send`でないsessionも、同意済みのrepositoryで作業した時点で、そのrepositoryで
			// 登録と作業位置を送る。開始のrepositoryの名前、config snapshotは送らない。
			expect(paths).toEqual(["/v1/sessions", "/v1/sessions/locations"]);
			expect(
				ingest
					.filter((request) => request.path === "/v1/sessions")
					.flatMap(
						(request) => JSON.parse(request.body) as { repository?: string }[],
					)
					.map((item) => item.repository),
			).toEqual([CONTEXT.repository]);
			expect(locations).toEqual([
				{ repository: CONTEXT.repository, branch: "main" },
			]);
			return;
		}
		expect(paths).toContain("/v1/sessions");
		expect(paths).toContain("/v1/sessions/locations");
		expect(paths.includes("/v1/config-snapshots")).toBe(isConfigAndUsageSent);
		expect(locations).toEqual([
			{ repository: CONTEXT.repository, branch: "main" },
		]);
	});

	it("gives the key to the Claude Code helper and hook only when the decision allows", async () => {
		const device = await egressDevice(scenario);
		const key = device.hf.ingestKey(CONTEXT.workspaceId);

		const helper = await device.run(["otel-headers"]);
		const allow = await device.run([
			"allow",
			"--agent",
			"claude_code",
			"--session-start",
			"--session-id",
			"egress-claude-1",
			"--cwd",
			device.sessionCwd,
		]);
		const later = await device.run([
			"allow",
			"--agent",
			"claude_code",
			"--session-id",
			"egress-claude-1",
		]);

		if (isSessionSent) {
			expect(helper.code).toBe(0);
			expect(JSON.parse(helper.out)).toEqual({
				Authorization: `Bearer ${key}`,
			});
			for (const result of [allow, later]) {
				expect(result.code).toBe(0);
				expect(JSON.parse(result.out)).toMatchObject({
					authorization: `Bearer ${key}`,
					omit_config_and_usage: !isConfigAndUsageSent,
				});
			}
		} else {
			for (const result of [helper, allow, later]) {
				expect(result.code).toBe(6);
				expect(result.out).not.toContain(key);
				expect(result.err).not.toContain(key);
			}
		}
		// 判定は端末の記録だけで行い、serverへ問い合わせない。
		expect(device.sessionRequests()).toEqual([]);
	});

	// client-collection-control.md「本文の送信の設定」: 本文を送らない構成では、repositoryのsettingsかshellの環境変数が
	// Claude Codeの本文の変数を有効にしたsessionへ、helperはkeyを渡さない（Claude CodeはOTLPを送れない）。
	it.runIf(isSessionSent && config.send_content === false)(
		"gives the Claude Code helper no key while a content variable is on",
		async () => {
			const device = await egressDevice(scenario);
			const key = device.hf.ingestKey(CONTEXT.workspaceId);
			const helper = await device.run(["otel-headers"], {
				env: { OTEL_LOG_TOOL_DETAILS: "1" },
			});
			expect(helper.code).toBe(4);
			expect(helper.out).not.toContain(key);
			expect(helper.err).toBe(
				"harnessforce: user key withheld (OTEL_LOG_* turns on content that send-content off does not send)\n",
			);
		},
	);
});

// client-collection-control.md「構成によらない選択」: metadataを最初に選んだ新しい端末は、この端末で`harnessforce link`した
// repositoryだけを送る。割り当てられ、同意したProjectのrepositoryでも、紐付ける前は何も出ない。
describe("egress of a new machine that chose the metadata preset", () => {
	const scenario: EgressScenario = {
		name: "metadata chosen on a new machine",
		config: (context) => ({
			format_version: 1,
			agents: ["claude_code", "codex"],
			include_projects: { [context.workspaceId]: [context.projectId] },
		}),
		location: "allowed",
		expects: { isSessionSent: false, isConfigAndUsageSent: false },
	};

	// setupは`login --preset metadata`で選び、手で選ぶ端末は`config preset metadata`の後にloginする。
	it.each([
		["login --preset metadata", { loginArgs: ["--preset", "metadata"] }],
		["config preset metadata, then login", { presetBeforeLogin: "metadata" }],
	] as const)(
		"sends nothing from the hooks and the helper before harnessforce link (%s)",
		async (_, how) => {
			const device = await egressDevice(scenario, how);
			const key = device.hf.ingestKey(CONTEXT.workspaceId);
			const session = {
				session_id: "egress-codex-new",
				cwd: device.sessionCwd,
			};
			const results = [
				await device.run(["hook", "session-start"], {
					stdin: {
						...session,
						source: "startup",
						hook_event_name: "SessionStart",
					},
				}),
				await device.run(["hook", "stop"], {
					stdin: { ...session, hook_event_name: "Stop" },
				}),
				await device.run(["otel-headers"]),
				await device.run([
					"allow",
					"--agent",
					"claude_code",
					"--session-start",
					"--session-id",
					"egress-claude-new",
					"--cwd",
					device.sessionCwd,
				]),
			];
			for (const result of results) {
				expect(result.out).not.toContain(key);
				expect(result.err).not.toContain(key);
			}
			expect(device.hf.allIngestRequests()).toEqual([]);
			expect(device.sessionRequests()).toEqual([]);
			const check = await device.run(["check"]);
			expect(check.out).toContain("harnessforce link");
			expect(
				JSON.parse(device.readHome(".harnessforce", "config.json")),
			).toMatchObject({
				preset: "metadata",
				require_link: true,
				plugin_auto_update: false,
			});
		},
	);
});
