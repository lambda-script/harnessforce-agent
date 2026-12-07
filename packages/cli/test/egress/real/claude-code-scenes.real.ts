import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	EGRESS_SCENARIOS,
	type EgressScenario,
} from "@harnessforce/test-support/egress/scenarios";
import { describe, expect, it } from "vitest";
import { CONTEXT, fixtureRepository } from "../fixture.js";
import { claudeSession } from "./claude-session.js";
import { realDevice } from "./real-device.js";

// client-collection-control.md「受入条件」のうち、repositoryの状態と起動の仕方で決まる場面を、実物のClaude Codeで確かめる。
// 端末の選択は`team`の構成に固定する。

const team = EGRESS_SCENARIOS.find((scenario) => scenario.name === "team");
if (!team) throw new Error("the team scenario is missing");

const SECOND = {
	workspaceId: "ws-second",
	projectId: "prj-second",
	repository: "github.com/egress-second-owner/egress-second-name",
	remote: "git@github.com:egress-second-owner/egress-second-name.git",
};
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
	// 2つのWorkspaceへloginし、それぞれのProjectに同意した端末。
	const both: EgressScenario = {
		...team,
		config: (context) => ({
			...team.config(context),
			include_projects: {
				[context.workspaceId]: [context.projectId],
				[SECOND.workspaceId]: [SECOND.projectId],
			},
		}),
	};

	it("sends each session only to the workspace that assigned its repository", async () => {
		const device = await realDevice(both, {
			workspaces: [
				{
					id: SECOND.workspaceId,
					repositories: [
						{
							repository: SECOND.repository,
							project_id: SECOND.projectId,
							project_key: "SEC",
						},
					],
					content: { prompts: true, modelAndTools: true },
				},
			],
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
});
