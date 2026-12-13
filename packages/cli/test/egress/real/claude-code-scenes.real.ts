import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	SECOND,
	secondWorkspace,
	TWO_WORKSPACES,
} from "@harnessforce/test-support/egress/destinations";
import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import {
	BODY_MARKERS,
	findLeaks,
	SECRET_MARKERS,
} from "@harnessforce/test-support/egress/sensitive";
import { describe, expect, it } from "vitest";
import { CONTEXT, fixtureRepository } from "../fixture.js";
import { claudeSession } from "./claude-session.js";
import { realDevice } from "./real-device.js";

// client-collection-control.md「受入条件」のうち、repositoryの状態と起動の仕方で決まる場面を、実物のClaude Codeで確かめる。
// 端末の選択は`team`の構成に固定する。

const scenarioNamed = (name: string) => {
	const scenario = EGRESS_SCENARIOS.find((item) => item.name === name);
	if (!scenario) throw new Error(`the ${name} scenario is missing`);
	return scenario;
};
const team = scenarioNamed("team");
const metadata = scenarioNamed("metadata");

const ISSUES = [
	{ identifier: "EGR-1", projectKey: "EGR" },
	{ identifier: "OTH-1", projectKey: "OTH" },
];

const authorizationOf = (key: string) => `Bearer ${key}`;

describe("real Claude Code: repositories", () => {
	it("sends from a repository whose remote still has the name before a rename", async () => {
		const device = await realDevice(team, {
			repositories: [
				{
					repository: "github.com/egress-allowed-owner/egress-old-name",
					project_id: CONTEXT.projectId,
					project_key: "EGR",
				},
			],
		});
		const cwd = fixtureRepository(
			device.workDir,
			"egress-renamed-repo",
			"git@github.com:egress-allowed-owner/egress-old-name.git",
			"main",
		);
		expect((await claudeSession(device, { cwd })).isCompleted).toBe(true);
		const paths = device.ingestRequests().map((request) => request.path);
		expect(paths).toEqual(expect.arrayContaining(["/v1/sessions", "/v1/logs"]));
	});

	it("sends nothing from a repository without a remote", async () => {
		const device = await realDevice(team);
		const cwd = fixtureRepository(
			device.workDir,
			"egress-no-remote",
			undefined,
			"main",
		);
		expect((await claudeSession(device, { cwd })).isCompleted).toBe(true);
		expect(device.ingestRequests()).toEqual([]);
	});

	it("sends nothing outside a git repository", async () => {
		const device = await realDevice(team);
		const cwd = join(device.workDir, "egress-plain-directory");
		mkdirSync(cwd);
		expect((await claudeSession(device, { cwd })).isCompleted).toBe(true);
		expect(device.ingestRequests()).toEqual([]);
	});
});

describe("real Claude Code: harnessforce run --issue", () => {
	const run = (issue: string) => ["run", "--issue", issue, "--"];

	it("starts the agent and registers the session with the Issue in the repository of its project", async () => {
		const device = await realDevice(team, { issues: ISSUES });
		const { isCompleted } = await claudeSession(device, { via: run("EGR-1") });
		expect(isCompleted).toBe(true);
		const registrations = device
			.ingestRequests()
			.filter((request) => request.path === "/v1/sessions")
			.flatMap((request) => JSON.parse(request.body) as unknown[]);
		expect(registrations).toContainEqual(
			expect.objectContaining({ issue_identifier: "EGR-1", source: "cli" }),
		);
	});

	it("does not start the agent in a repository that is not assigned", async () => {
		const device = await realDevice(team, { issues: ISSUES });
		const { session, isAgentStarted } = await claudeSession(device, {
			cwd: device.otherCwd,
			via: run("EGR-1"),
		});
		expect(session.code).not.toBe(0);
		expect(isAgentStarted).toBe(false);
		expect(device.ingestRequests()).toEqual([]);
	});

	it("does not start the agent when the Issue belongs to another project", async () => {
		const device = await realDevice(team, { issues: ISSUES });
		const { session, isAgentStarted } = await claudeSession(device, {
			via: run("OTH-1"),
		});
		expect(session.code).not.toBe(0);
		expect(session.stderr).toContain("OTH");
		expect(isAgentStarted).toBe(false);
		expect(device.ingestRequests()).toEqual([]);
	});
});

describe("real Claude Code: two workspaces", () => {
	it("sends each session only to the workspace that assigned its repository", async () => {
		const device = await realDevice(TWO_WORKSPACES, {
			workspaces: [secondWorkspace(CONTEXT, { sharesAllowed: false })],
		});
		const keys = {
			first: authorizationOf(device.hf.ingestKey(CONTEXT.workspaceId)),
			second: authorizationOf(device.hf.ingestKey(SECOND.workspaceId)),
		};
		const usedKeys = () => [
			...new Set(
				device.ingestRequests().map((request) => request.headers.authorization),
			),
		];

		expect((await claudeSession(device)).isCompleted).toBe(true);
		expect(usedKeys()).toEqual([keys.first]);

		const cwd = fixtureRepository(
			device.workDir,
			"egress-second-repo",
			SECOND.remote,
			"main",
		);
		const before = device.ingestRequests().length;
		expect((await claudeSession(device, { cwd })).isCompleted).toBe(true);
		const later = device.ingestRequests().slice(before);
		expect(later.length).toBeGreaterThan(0);
		expect([
			...new Set(later.map((request) => request.headers.authorization)),
		]).toEqual([keys.second]);
	});

	it("sends nothing from a repository both workspaces assigned", async () => {
		const device = await realDevice(TWO_WORKSPACES, {
			workspaces: [secondWorkspace(CONTEXT, { sharesAllowed: true })],
		});
		expect((await claudeSession(device)).isCompleted).toBe(true);
		expect(device.ingestRequests()).toEqual([]);
	});

	it("sends nothing from that repository while the list of one workspace is missing", async () => {
		const device = await realDevice(TWO_WORKSPACES, {
			workspaces: [secondWorkspace(CONTEXT, { sharesAllowed: true })],
			logins: [],
		});
		// 既定のWorkspaceへのloginは、一覧を取得できずに終わる。背景の取得も失敗し続ける。
		device.hf.workspace(CONTEXT.workspaceId).isListUnavailable = true;
		await device.login(CONTEXT.workspaceId);
		await device.login(SECOND.workspaceId);
		expect((await claudeSession(device)).isCompleted).toBe(true);
		expect(device.ingestRequests()).toEqual([]);
	});
});

// client-collection-control.md「本文の送信の設定」: 端末が本文を送らないと選んだら、repositoryのsettingsや環境変数が
// Claude Codeの本文の変数を有効にしても、本文は端末から出ない。
// repositoryのsettingsがuser settingsを上書きする版（2.1.281で観測）でだけ、helperがkeyを出さないことに依って通る。
// 上書きしない版（2.1.345で観測）では、修正の有無によらず通る。動かした版は`pnpm egress:real`の最初の出力にある。
describe("real Claude Code: content variables that send-content off did not choose", () => {
	const CONTENT_ON = {
		OTEL_LOG_USER_PROMPTS: "1",
		OTEL_LOG_ASSISTANT_RESPONSES: "1",
		OTEL_LOG_TOOL_DETAILS: "1",
		OTEL_LOG_TOOL_CONTENT: "1",
		OTEL_LOG_RAW_API_BODIES: "1",
	};
	const sensitive = [...SECRET_MARKERS, ...BODY_MARKERS];

	it("sends no content when the repository settings turn them on", async () => {
		const device = await realDevice(metadata);
		mkdirSync(join(device.sessionCwd, ".claude"), { recursive: true });
		writeFileSync(
			join(device.sessionCwd, ".claude", "settings.json"),
			`${JSON.stringify({ env: CONTENT_ON })}\n`,
		);
		expect((await claudeSession(device)).isCompleted).toBe(true);
		expect(findLeaks(device.sessionRequests(), sensitive)).toEqual([]);
	});

	it("sends no content when the environment turns them on", async () => {
		const device = await realDevice(metadata);
		expect((await claudeSession(device, { env: CONTENT_ON })).isCompleted).toBe(
			true,
		);
		expect(findLeaks(device.sessionRequests(), sensitive)).toEqual([]);
	});
});
