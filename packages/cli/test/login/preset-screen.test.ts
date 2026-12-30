import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	CONNECTION_REUSE_MS,
	readConnection,
	removeConnection,
	writeConnection,
} from "../../src/login/connection.js";
import {
	presetOfAnswer,
	presetScreen,
	projectIdsOf,
	projectsOf,
} from "../../src/login/preset-screen.js";
import { collectionLimits } from "../../src/shared/collection-limits.js";

const content = {
	isPromptsStored: true,
	isModelAndToolsStored: true,
	visibility: "all_members",
	retentionDays: 30,
} as const;

describe("the preset screen", () => {
	const projects = projectsOf([
		{ repository: "github.com/acme/web", projectId: "p2", projectKey: "WEB" },
		{ repository: "github.com/acme/api", projectId: "p1", projectKey: "API" },
		{ repository: "github.com/acme/site", projectId: "p2", projectKey: "WEB" },
		{ repository: "github.com/acme/loose" },
	]);

	it("groups the repositories by Project and leaves out the unassigned ones", () => {
		expect(projects).toEqual([
			{ id: "p1", key: "API", repositories: ["github.com/acme/api"] },
			{
				id: "p2",
				key: "WEB",
				repositories: ["github.com/acme/web", "github.com/acme/site"],
			},
		]);
	});

	// 利用枠は個人の契約なので、送ることと止め方を、どの構成でも画面に示す。
	it("says that Codex usage limits are sent and how to leave them out", () => {
		expect(presetScreen({ projects, content })).toContain(
			"`--usage-limits off`",
		);
		expect(
			presetScreen({
				projects,
				content,
				device: { send_usage_limits: false },
			}),
		).toContain("This machine does not send the usage limits");
	});

	it("puts no default on the screen and says who reads the content", () => {
		const screen = presetScreen({ projects, content });
		expect(screen).toContain(
			"  1) metadata  From the Projects you choose next,",
		);
		expect(screen).toContain("  0) Not now: nothing is sent");
		expect(screen).not.toMatch(/default|recommended/i);
		expect(
			presetScreen({
				projects: [],
				content: {
					...content,
					isPromptsStored: false,
					isModelAndToolsStored: false,
				},
			}),
		).toContain("This Workspace does not store content yet");
	});

	it("lists every row of the spec's table of what cannot be stopped that applies to the agents found", () => {
		// client-collection-control.md「止められないもの」の表。この版のCLIに当てはまらない「この仕様より前のCLI」の行は含まない。
		const rowsOfSpec = {
			claude_code: [
				"agent_process_moved",
				"claude_code_resumed_elsewhere",
				"claude_code_identity",
			],
			codex: ["agent_process_moved"],
		} as const;
		for (const [agent, ids] of Object.entries(rowsOfSpec)) {
			const limits = collectionLimits(
				[agent as "claude_code" | "codex"],
				"linux",
			);
			expect(limits.not_stoppable.map(({ id }) => id)).toEqual(ids);
			const screen = presetScreen({ projects, content, limits });
			for (const { text } of limits.not_stoppable)
				expect(screen).toContain(`  - ${text}`);
		}
	});

	it("says that the MCP server connects in any repository when team is offered", () => {
		const connection = "It connects when the agent starts, in any repository";
		expect(presetScreen({ projects, content })).toContain(connection);
		expect(
			presetScreen({ projects, content, managedPreset: "team" }),
		).toContain(connection);
		expect(
			presetScreen({ projects, content, managedPreset: "metadata" }),
		).not.toContain(connection);
	});

	// client-collection-control.md「構成によらない選択」: 構成は値の無い鍵だけを展開するため、値のある端末ではその値で示す。
	it("says what each preset sets for require-link and plugin updates, and keeps a machine's own values", () => {
		const fresh = presetScreen({ projects, content });
		const [metadata, team] = fresh.split("  2) team");
		expect(metadata).toContain(
			"Nothing is sent from a repository until you run `harnessforce link` in it.",
		);
		expect(metadata).toContain(
			"The plugin stays on the installed version until you turn updates on.",
		);
		expect(team).toContain(
			"Sends from those repositories without `harnessforce link`.",
		);
		expect(team).toContain(
			"The plugin updates automatically unless you pin its version.",
		);

		const kept = presetScreen({
			projects,
			content,
			device: { require_link: false, plugin_auto_update: true },
		});
		expect(kept).not.toContain("Nothing is sent from a repository");
		expect(kept.split("  2) team")[0]).toContain(
			"Sends from those repositories without `harnessforce link` (kept from this machine's choice).",
		);
		expect(kept.split("  2) team")[0]).toContain(
			"The plugin updates automatically unless you pin its version (kept from this machine's choice).",
		);
	});

	it("reads the answers", () => {
		expect(
			["1", " team ", "0", "3"].map((answer) => presetOfAnswer(answer)),
		).toEqual(["metadata", "team", "not_now", undefined]);
		expect(projectIdsOf(projects, "WEB, API,WEB")).toEqual({
			kind: "ok",
			ids: ["p1", "p2"],
		});
		expect(projectIdsOf(projects, "WEB,OPS")).toEqual({
			kind: "unknown",
			keys: ["OPS"],
		});
		expect(projectIdsOf(projects, " , ")).toEqual({
			kind: "unknown",
			keys: [],
		});
	});
});

describe("the connection record of --connect-only", () => {
	const url = "https://app.example.test";
	const connectedAtMs = Date.parse("2026-12-09T00:00:00Z");
	const record = {
		workspaceId: "ws1",
		url,
		ingestEndpoint: "https://ingest.example.test",
		content,
		connectedAtMs,
	};

	it("is used only for the same URL and within the reuse time", async () => {
		const home = tempDir("hf-connection-");
		await writeConnection(home, record);
		expect(await readConnection(home, url, connectedAtMs + 1)).toEqual(record);
		expect(
			await readConnection(home, "https://other.example.test", connectedAtMs),
		).toBeUndefined();
		expect(
			await readConnection(home, url, connectedAtMs + CONNECTION_REUSE_MS),
		).toBeUndefined();
		expect(await readConnection(home, url, connectedAtMs - 1)).toBeUndefined();
		await removeConnection(home);
		expect(await readConnection(home, url, connectedAtMs)).toBeUndefined();
	});

	it("ignores a record it cannot read", async () => {
		const home = tempDir("hf-connection-");
		mkdirSync(join(home, ".harnessforce"));
		writeFileSync(join(home, ".harnessforce", "connected.json"), "{");
		expect(await readConnection(home, url, connectedAtMs)).toBeUndefined();
	});
});
