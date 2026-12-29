import { chmodSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import {
	CONTEXT,
	type EgressDevice,
	egressDevice,
} from "@harnessforce/cli/test/egress/device.js";
import { fixtureRepository } from "@harnessforce/cli/test/egress/fixture.js";
import type { SessionWait } from "@harnessforce/semconv";
import {
	SECOND,
	secondWorkspace,
	TWO_WORKSPACES,
} from "@harnessforce/test-support/egress/destinations";
import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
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
import { type HookDeps, runHook } from "../src/hook.js";
import { createAllowReader, createWorkDeliverer } from "../src/user-key.js";
import { harness, PLUGIN_VERSION, scratchpad } from "./support.js";

// client-collection-control.md「送信の実物の回帰test」: Claude Codeのhookを、本物の`harnessforce allow`（CLIのsource）と
// 本物のgitで動かし、手元の受け口が受けた要求で確かめる。HTTPは差し替えない。
function claudeHookDeps(device: EgressDevice): HookDeps {
	// hookは`harnessforce`をPATHから解決する。見つけたfileの代わりに、同じ引数と環境変数でCLIのsourceを動かす。
	const bin = tempDir("hf-egress-bin-");
	// Windowsは、拡張子の無いfileをcommandとして解決しない。`.exe`は、cmd.exeを介さずそのまま起動する形である。
	const file = join(
		bin,
		process.platform === "win32" ? "harnessforce.exe" : "harnessforce",
	);
	writeFileSync(file, "#!/bin/sh\n");
	chmodSync(file, 0o755);
	const env = { PATH: bin };
	// Claude Codeは、user settingsの`env`をhookのprocessへ渡す。
	const settings = JSON.parse(device.readHome(".claude", "settings.json")) as {
		env: Record<string, string>;
	};
	const readerOptions = {
		platform: process.platform,
		env,
		processCwd: process.cwd(),
		homeDir: device.home,
		execPath: process.execPath,
		pluginVersion: PLUGIN_VERSION,
		exec: async (
			_file: string,
			args: readonly string[],
			options: { env: NodeJS.ProcessEnv },
		) => {
			const result = await device.run([...args], {
				env: options.env as Record<string, string>,
			});
			return {
				ok: result.code === 0,
				stdout: result.out,
				exitCode: result.code,
			};
		},
	};
	return {
		...harness({ managed: null }).deps,
		env: {
			...settings.env,
			...env,
			CLAUDE_PLUGIN_DATA: tempDir("hf-egress-data-"),
		},
		homeDir: device.home,
		now: () => new Date(),
		processStartMs: Date.now(),
		git: createGitRunner({
			platform: process.platform,
			env: process.env,
			processCwd: process.cwd(),
			excludeTarget: true,
		}),
		fetch: (url, init) => fetch(url, init),
		readAllowance: createAllowReader(readerOptions),
		deliverWork: createWorkDeliverer(readerOptions),
	};
}

describe.each(EGRESS_SCENARIOS)(
	"egress of the Claude Code hooks: $name",
	(scenario) => {
		const { isSessionSent, isConfigAndUsageSent } = scenario.expects;

		it("sends only what the decision of the CLI allows", async () => {
			const device = await egressDevice(scenario);
			const deps = claudeHookDeps(device);
			const pad = scratchpad();
			const hook = (event: string, input: Record<string, unknown> = {}) =>
				runHook(
					event,
					JSON.stringify({
						session_id: "egress-claude-1",
						cwd: device.sessionCwd,
						scratchpad_dir: pad,
						...input,
					}),
					// hookは1回ごとに別のprocessである。SessionEndの予算は、そのprocessの開始から数える。
					{ ...deps, processStartMs: Date.now() },
				);

			await hook("session-start", { source: "startup" });
			await hook("user-prompt-submit", {
				prompt_id: "prompt-1",
				prompt: `${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
			});
			// もう一方のrepositoryのfileも編集する。許可していないrepositoryの作業位置は送らない。
			for (const [cwd, secret] of [
				[device.sessionCwd, SECRET_SHAPED.awsAccessKey],
				[device.otherCwd, SECRET_SHAPED.privateKeyHeader],
			] as const)
				await hook("work-location", {
					tool_name: "Edit",
					tool_input: {
						file_path: join(cwd, "src/a.ts"),
						old_string: `${CONTENT_MARKERS.toolInput} ${secret}`,
						new_string: SECRET_SHAPED.password,
					},
					tool_response: CONTENT_MARKERS.toolOutput,
				});
			// correlation.md「agentの待ち」: 許可の確認の入力のうち、toolの名前だけを送る。
			const wait = (hook_event_name: string) =>
				hook("session-wait", {
					hook_event_name,
					tool_name: "Bash",
					tool_input: {
						command: `${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.password}`,
					},
					prompt: CONTENT_MARKERS.prompt,
				});
			await wait("PermissionRequest");
			await wait("PostToolUse");
			await hook("stop", {
				last_assistant_message: CONTENT_MARKERS.response,
			});
			await wait("Stop");
			await hook("session-end");

			const requests = device.sessionRequests();
			expect(
				findLeaks(requests, [
					...SECRET_MARKERS,
					...BODY_MARKERS,
					...DISALLOWED_MARKERS,
				]),
			).toEqual([]);
			const ingest = device.hf.ingestRequests(CONTEXT.workspaceId);
			const paths = ingest.map((request) => request.path);
			const sentLocations = () =>
				ingest
					.filter((request) => request.path === "/v1/sessions/locations")
					.flatMap(
						(request) => JSON.parse(request.body) as { locations: unknown }[],
					)
					.flatMap((item) => item.locations);
			if (!isSessionSent && scenario.location === "allowed") {
				expect(device.hf.allIngestRequests()).toEqual([]);
				return;
			}
			if (!isSessionSent) {
				// session-scope.md M7: 開始の判定が`send`でないsessionも、同意済みのrepositoryで作業した時点で、そのrepositoryで
				// 登録と作業位置を送る。開始のrepositoryの名前、config snapshot、利用の要約は送らない。
				expect(device.hf.allIngestRequests()).toHaveLength(paths.length);
				expect(paths).toEqual(["/v1/sessions", "/v1/sessions/locations"]);
				expect(
					ingest
						.filter((request) => request.path === "/v1/sessions")
						.flatMap(
							(request) =>
								JSON.parse(request.body) as { repository?: string }[],
						)
						.map((item) => item.repository),
				).toEqual([CONTEXT.repository]);
				expect(sentLocations()).toEqual([
					{ repository: CONTEXT.repository, branch: "main" },
				]);
				return;
			}
			expect(device.hf.allIngestRequests()).toHaveLength(paths.length);
			expect(paths).toContain("/v1/sessions");
			expect(paths).toContain("/v1/sessions/locations");
			expect(paths.includes("/v1/config-snapshots")).toBe(isConfigAndUsageSent);
			expect(sentLocations()).toEqual([
				{ repository: CONTEXT.repository, branch: "main" },
			]);
			expect(
				ingest
					.filter((request) => request.path === "/v1/sessions/waits")
					.flatMap((request) => JSON.parse(request.body) as SessionWait[])
					.map((item) => `${item.kind} ${item.edge}`),
			).toEqual([
				"permission start",
				"permission end",
				"turn start",
				"turn end",
			]);
		});
	},
);

// agent-coverage.md「Grok Build」: 同じhookに、Terminal UIの入力と環境変数を渡す。判定は本物のCLIが`grok_build`として行う。
describe.each(EGRESS_SCENARIOS)(
	"egress of the hooks in the Grok Build terminal UI: $name",
	(scenario) => {
		it("sends only what the decision of the CLI allows, as grok_build", async () => {
			const device = await egressDevice(scenario);
			const claude = claudeHookDeps(device);
			const deps = {
				...claude,
				env: {
					...claude.env,
					GROK_SESSION_ID: "egress-grok-1",
					CLAUDE_PLUGIN_DATA: tempDir("hf-data-"),
				},
			};
			const hook = (event: string, input: Record<string, unknown> = {}) =>
				runHook(
					event,
					JSON.stringify({
						hookEventName: event,
						sessionId: "egress-grok-1",
						cwd: device.sessionCwd,
						user_email: SECRET_SHAPED.password,
						...input,
					}),
					deps,
				);

			await hook("session-start", { source: "new" });
			await hook("user-prompt-submit", {
				promptId: "prompt-1",
				prompt: `${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
			});
			for (const cwd of [device.sessionCwd, device.otherCwd])
				await hook("work-location", {
					toolName: "search_replace",
					toolInput: {
						file_path: join(cwd, "src/a.ts"),
						old_string: `${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.awsAccessKey}`,
					},
					toolResult: CONTENT_MARKERS.toolOutput,
				});
			await hook("stop", { lastAssistantMessage: CONTENT_MARKERS.response });

			expect(
				findLeaks(device.sessionRequests(), [
					...SECRET_MARKERS,
					...BODY_MARKERS,
					...DISALLOWED_MARKERS,
				]),
			).toEqual([]);
			const agents = device.hf
				.allIngestRequests()
				.flatMap((request) => JSON.parse(request.body) as { agent: string }[])
				.map((item) => item.agent);
			// 開始の判定が`send`でなくても、許可したrepositoryで作業した分は送る。
			const sendsAnything =
				scenario.expects.isSessionSent || scenario.location !== "allowed";
			expect(new Set(agents)).toEqual(
				new Set(sendsAnything ? ["grok_build"] : []),
			);
		});
	},
);

// agent-coverage.md「Antigravity」の受入条件: `lastUserInput`とtoolの引数と結果は、どの構成でも端末から出ない。
describe.each(EGRESS_SCENARIOS)(
	"egress of the hooks in Antigravity: $name",
	(scenario) => {
		it("sends only what the decision of the CLI allows, as antigravity", async () => {
			const device = await egressDevice(scenario);
			const deps = {
				...claudeHookDeps(device),
				namedAgent: "antigravity" as const,
			};
			const hook = (event: string, input: Record<string, unknown> = {}) =>
				runHook(
					event,
					JSON.stringify({
						conversationId: "egress-antigravity-1",
						rootConversationId: "egress-antigravity-1",
						cwd: device.sessionCwd,
						workspacePaths: [device.sessionCwd],
						transcriptPath: CONTENT_MARKERS.response,
						lastUserInput: `${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
						...input,
					}),
					deps,
				);

			await hook("session-start");
			await hook("pre-invocation", { invocationNum: 0 });
			for (const cwd of [device.sessionCwd, device.otherCwd])
				await hook("work-location", {
					toolCall: {
						name: "write_file",
						args: {
							Path: join(cwd, "src/a.ts"),
							Content: `${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.awsAccessKey}`,
						},
					},
					result: CONTENT_MARKERS.toolOutput,
				});
			await hook("stop");

			expect(
				findLeaks(device.sessionRequests(), [
					...SECRET_MARKERS,
					...BODY_MARKERS,
					...DISALLOWED_MARKERS,
				]),
			).toEqual([]);
			const agents = device.hf
				.allIngestRequests()
				.flatMap((request) => JSON.parse(request.body) as { agent: string }[])
				.map((item) => item.agent);
			// 開始の判定が`send`でなくても、許可したrepositoryで作業した分は送る。
			const sendsAnything =
				scenario.expects.isSessionSent || scenario.location !== "allowed";
			expect(new Set(agents)).toEqual(
				new Set(sendsAnything ? ["antigravity"] : []),
			);
		});
	},
);

// client-collection-control.md「Workspaceと端末」: 2つのWorkspaceが割り当てたrepositoryのsessionは、どこへも送らない。
// 片方のWorkspaceの写しが無い間も、もう片方へ送らない。
describe("egress of the Claude Code hooks: a repository two workspaces assigned", () => {
	async function runSession(device: EgressDevice, cwd = device.sessionCwd) {
		const deps = claudeHookDeps(device);
		const pad = scratchpad();
		const hook = (event: string, input: Record<string, unknown> = {}) =>
			runHook(
				event,
				JSON.stringify({
					session_id: `egress-claude-${basename(cwd)}`,
					cwd,
					scratchpad_dir: pad,
					...input,
				}),
				deps,
			);
		await hook("session-start", { source: "startup" });
		await hook("user-prompt-submit", { prompt_id: "prompt-1", prompt: "p" });
		await hook("work-location", {
			tool_name: "Edit",
			tool_input: {
				file_path: join(cwd, "src/a.ts"),
				old_string: "a",
				new_string: "b",
			},
			tool_response: "ok",
		});
		await hook("stop");
		await hook("session-end");
	}
	const workspaces = [secondWorkspace(CONTEXT, { sharesAllowed: true })];

	// 下の「何も送らない」が、送れない端末で通っていないことの対照。
	it("sends a session of a repository only the second workspace assigned to that workspace", async () => {
		const device = await egressDevice(TWO_WORKSPACES, {
			workspaces,
			logins: [CONTEXT.workspaceId, SECOND.workspaceId],
		});
		const cwd = fixtureRepository(
			device.workDir,
			"egress-second-repo",
			SECOND.remote,
			"main",
		);
		await runSession(device, cwd);
		const sent = device.hf.allIngestRequests();
		expect(sent.map((request) => request.path)).toContain("/v1/sessions");
		expect(device.hf.ingestRequests(SECOND.workspaceId)).toHaveLength(
			sent.length,
		);
	});

	it("sends nothing when both lists are on the machine", async () => {
		const device = await egressDevice(TWO_WORKSPACES, {
			workspaces,
			logins: [CONTEXT.workspaceId, SECOND.workspaceId],
		});
		await runSession(device);
		expect(device.hf.allIngestRequests()).toEqual([]);
	});

	it("sends nothing when the list of the first workspace could not be fetched at its login", async () => {
		const device = await egressDevice(TWO_WORKSPACES, {
			workspaces,
			logins: [],
		});
		device.hf.workspace(CONTEXT.workspaceId).isListUnavailable = true;
		await device.login(CONTEXT.workspaceId);
		await device.login(SECOND.workspaceId);
		await runSession(device);
		expect(device.hf.allIngestRequests()).toEqual([]);
	});
});
