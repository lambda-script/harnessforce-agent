import { join } from "node:path";
import {
	SECOND,
	secondWorkspace,
	TWO_WORKSPACES,
} from "@harnessforce/test-support/egress/destinations";
import { describe, expect, it } from "vitest";
import { CONTEXT, type EgressDevice, egressDevice } from "./device.js";
import { fixtureRepository } from "./fixture.js";

// client-collection-control.md「Workspaceと端末」: 2つのWorkspaceが割り当てたrepositoryは、紐付けが無ければどこへも送らない。
// login済みのWorkspaceの片方の写しが無い間も、もう片方へ送らない。手元の受け口が受けた要求で確かめる。

// 既定のWorkspaceだけが割り当てたrepository。
const FIRST_ONLY = {
	repository: "github.com/egress-allowed-owner/egress-first-only",
	remote: "git@github.com:egress-allowed-owner/egress-first-only.git",
};

const twoWorkspaceDevice = (logins?: readonly string[]) =>
	egressDevice(TWO_WORKSPACES, {
		workspaces: [secondWorkspace(CONTEXT, { sharesAllowed: true })],
		repositories: [
			{
				repository: FIRST_ONLY.repository,
				project_id: CONTEXT.projectId,
				project_key: "EGR",
			},
		],
		...(logins ? { logins } : {}),
	});

const codexHook = (
	device: EgressDevice,
	event: string,
	input: Record<string, unknown>,
) => device.run(["hook", event], { stdin: input });

const editOf = (...files: string[]) => ({
	hook_event_name: "PostToolUse",
	tool_name: "apply_patch",
	tool_input: {
		command: [
			"*** Begin Patch",
			...files.flatMap((file) => [`*** Update File: ${file}`, "@@", "-a"]),
			"*** End Patch",
		].join("\n"),
	},
	tool_response: "ok",
});

// 2つのWorkspaceが割り当てたrepositoryで、端末から出る経路をすべて動かす。
async function runEverySender(device: EgressDevice, sessionId: string) {
	const cwd = device.sessionCwd;
	const check = await device.run(["check", "--json"]);
	const helper = await device.run(["otel-headers"]);
	const allow = await device.run([
		"allow",
		"--agent",
		"claude_code",
		"--session-start",
		"--session-id",
		sessionId,
		"--cwd",
		cwd,
	]);
	const later = await device.run([
		"allow",
		"--agent",
		"claude_code",
		"--session-id",
		sessionId,
	]);
	const session = { session_id: `${sessionId}-codex`, cwd };
	await codexHook(device, "session-start", {
		...session,
		source: "startup",
		hook_event_name: "SessionStart",
	});
	await codexHook(device, "user-prompt-submit", {
		...session,
		hook_event_name: "UserPromptSubmit",
		turn_id: "turn-1",
		prompt: "p",
	});
	await codexHook(device, "post-tool-use", {
		...session,
		...editOf(join(cwd, "src/a.ts")),
	});
	await codexHook(device, "stop", { ...session, hook_event_name: "Stop" });
	return {
		result: (JSON.parse(check.out) as { result: string }).result,
		keyGivers: [helper, allow, later],
	};
}

function expectNoKey(
	device: EgressDevice,
	results: readonly { code: number; out: string; err: string }[],
) {
	for (const result of results) {
		expect(result.code).toBe(6);
		for (const id of [CONTEXT.workspaceId, SECOND.workspaceId]) {
			expect(result.out).not.toContain(device.hf.ingestKey(id));
			expect(result.err).not.toContain(device.hf.ingestKey(id));
		}
	}
}

describe("egress of the CLI: a repository two workspaces assigned", () => {
	it("sends nowhere when both lists are on the machine", async () => {
		const device = await twoWorkspaceDevice([
			CONTEXT.workspaceId,
			SECOND.workspaceId,
		]);
		const { result, keyGivers } = await runEverySender(device, "both");
		expect(result).toBe("workspace_ambiguous");
		expectNoKey(device, keyGivers);
		expect(device.hf.allIngestRequests()).toEqual([]);
	});

	it("sends nowhere when the list of the first workspace could not be fetched at its login", async () => {
		const device = await twoWorkspaceDevice([]);
		device.hf.workspace(CONTEXT.workspaceId).isListUnavailable = true;
		await device.login(CONTEXT.workspaceId);
		await device.login(SECOND.workspaceId);

		const { result, keyGivers } = await runEverySender(device, "no-list");
		expect(result).toBe("copy_stale");
		expectNoKey(device, keyGivers);
		expect(device.hf.allIngestRequests()).toEqual([]);
	});

	it("sends nowhere after the ingest rejected the key of the first workspace", async () => {
		const device = await twoWorkspaceDevice([
			CONTEXT.workspaceId,
			SECOND.workspaceId,
		]);
		const firstOnly = fixtureRepository(
			device.workDir,
			"egress-first-only-repo",
			FIRST_ONLY.remote,
			"main",
		);
		device.hf.workspace(CONTEXT.workspaceId).isRevoked = true;
		// 既定のWorkspaceだけが割り当てたrepositoryのsessionの登録が、401を受ける。
		await codexHook(device, "session-start", {
			session_id: "first-only-codex",
			cwd: firstOnly,
			source: "startup",
			hook_event_name: "SessionStart",
		});
		const rejected = device.hf.allIngestRequests().length;
		expect(rejected).toBeGreaterThan(0);

		const { result, keyGivers } = await runEverySender(device, "rejected");
		expect(result).toBe("copy_stale");
		expectNoKey(device, keyGivers);
		expect(
			device.hf
				.allIngestRequests()
				.slice(rejected)
				.map((request) => [request.path, request.body]),
		).toEqual([]);
		expect(device.hf.ingestRequests(SECOND.workspaceId)).toEqual([]);
	});

	it("sends nowhere after the list of the first workspace answered 401", async () => {
		const device = await twoWorkspaceDevice([
			CONTEXT.workspaceId,
			SECOND.workspaceId,
		]);
		device.hf.workspace(CONTEXT.workspaceId).isRevoked = true;
		expect((await device.run(["allow", "--refresh"])).code).toBe(0);

		const { result, keyGivers } = await runEverySender(device, "unauthorized");
		expect(result).toBe("copy_stale");
		expectNoKey(device, keyGivers);
		expect(device.hf.allIngestRequests()).toEqual([]);
	});

	it("does not send it as a work location of a session of the second workspace", async () => {
		const device = await twoWorkspaceDevice([
			CONTEXT.workspaceId,
			SECOND.workspaceId,
		]);
		const secondOnly = fixtureRepository(
			device.workDir,
			"egress-second-repo",
			SECOND.remote,
			"main",
		);
		const session = { session_id: "location-codex", cwd: secondOnly };
		await codexHook(device, "session-start", {
			...session,
			source: "startup",
			hook_event_name: "SessionStart",
		});
		expect(
			device.hf
				.ingestRequests(SECOND.workspaceId)
				.map((request) => request.path),
		).toContain("/v1/sessions");

		// sessionの途中で、既定のWorkspaceの一覧が401を返して写しが消える。
		device.hf.workspace(CONTEXT.workspaceId).isRevoked = true;
		expect((await device.run(["allow", "--refresh"])).code).toBe(0);
		await codexHook(device, "post-tool-use", {
			...session,
			...editOf(join(device.sessionCwd, "src/a.ts")),
		});
		await codexHook(device, "stop", { ...session, hook_event_name: "Stop" });

		const sent = JSON.stringify(
			device.hf
				.allIngestRequests()
				.filter((request) => request.path === "/v1/sessions/locations")
				.map((request) => request.body),
		);
		expect(sent).not.toContain(CONTEXT.repository);
	});

	// 除外は「この端末から出さない」であり、除外した後にloginしたWorkspaceが割り当てていても送らない。
	it("keeps a repository excluded for a workspace the machine logs in to later", async () => {
		const device = await twoWorkspaceDevice([CONTEXT.workspaceId]);
		const excluded = await device.run([
			"config",
			"add",
			"exclude-repository",
			SECOND.repository,
		]);
		expect(excluded.code).toBe(0);
		await device.login(SECOND.workspaceId);

		const cwd = fixtureRepository(
			device.workDir,
			"egress-second-repo",
			SECOND.remote,
			"main",
		);
		const check = await device.run(["check", "--json"], { cwd });
		expect(JSON.parse(check.out)).toMatchObject({ result: "excluded" });
		await codexHook(device, "session-start", {
			session_id: "excluded-codex",
			cwd,
			source: "startup",
			hook_event_name: "SessionStart",
		});
		expect(device.hf.allIngestRequests()).toEqual([]);
	});
});
