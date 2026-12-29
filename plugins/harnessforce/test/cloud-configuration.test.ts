import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	type Harness,
	type HarnessOptions,
	harness,
	isConfigSnapshot,
	isUsageSummary,
	pluginData,
	REPO,
	scratchpad,
} from "./support.js";

const CLOUD_INGEST = "https://stg-ingest.harnessforce.dev";
const TEAM = { preset: "team", send_content: false };

// claude.aiのaccountに足したpluginを持つcloudのVMのhome directory。
function syncedHome() {
	const home = tempDir("hf-home-");
	const root = join(home, ".claude/plugins/synced/account_1/lambda-harness");
	for (const dir of [".claude-plugin", "skills/review"])
		mkdirSync(join(root, dir), { recursive: true });
	writeFileSync(
		join(root, ".claude-plugin/plugin.json"),
		JSON.stringify({ name: "lambda-harness", version: "0.55.0" }),
	);
	writeFileSync(join(root, "skills/review/SKILL.md"), "review");
	writeFileSync(
		`${root}.meta.json`,
		JSON.stringify({ marketplace_name: "lambda-harness" }),
	);
	return home;
}

function cloud(options: HarnessOptions = {}) {
	const pad = scratchpad();
	const data = pluginData();
	const h = harness({
		cloudIngest: CLOUD_INGEST,
		homeDir: syncedHome(),
		...options,
		env: {
			CLAUDE_CODE_REMOTE: "true",
			CLAUDE_PLUGIN_DATA: data,
			...options.env,
		},
	});
	const run = (event: string, input: Record<string, unknown> = {}) =>
		runHook(
			event,
			JSON.stringify({
				session_id: "s-1",
				cwd: REPO.cwd,
				scratchpad_dir: pad,
				...input,
			}),
			h.deps,
		);
	const start = () => run("session-start", { source: "startup" });
	const useSkill = () =>
		run("post-tool-use", {
			tool_name: "Skill",
			tool_input: { skill: "lambda-harness:review" },
		});
	return { h, pad, run, start, useSkill };
}

const requestsTo = (h: Harness, path: string) =>
	h.requests.filter((r) => new URL(r.url).pathname.endsWith(path));
const SKILL_ID = "lambda-harness@lambda-harness:review";

describe("what a cloud session sends for the configuration of its key", () => {
	it("reads the configuration of the key without a key of its own", async () => {
		const { h, start } = cloud();
		await start();
		const [read] = requestsTo(h, "/v1/key-configuration");
		expect(read?.url).toBe(`${CLOUD_INGEST}/v1/key-configuration`);
		expect(read?.init.method).toBe("GET");
		expect(new Headers(read?.init.headers).get("authorization")).toBeNull();
	});

	it("sends the config snapshot and the usage of each turn with a team key", async () => {
		const { h, start, run, useSkill } = cloud({ keyConfiguration: TEAM });
		await start();
		const [snapshot] = h.bodiesTo("/v1/config-snapshots")[0] ?? [];
		expect(isConfigSnapshot(snapshot)).toBe(true);
		expect(JSON.stringify(snapshot)).toContain(SKILL_ID);
		expect(h.bodiesTo("/v1/sessions")[0]?.[0]).toMatchObject({
			send_configuration: { config_and_usage: true },
		});

		await useSkill();
		await run("stop");
		await useSkill();
		await run("stop");
		// 何も増えていないturnは送らない。
		await run("stop");
		const sent = h.bodiesTo("/v1/session-usage").map((body) => body[0]);
		expect(sent).toHaveLength(2);
		expect(isUsageSummary(sent[1])).toBe(true);
		// sessionの始めからの累積を送る。
		expect(sent[1]).toMatchObject({
			skills: { items: [{ name: SKILL_ID, calls: 2, failures: 0 }] },
		});
	});

	it.each([
		["a metadata key", { preset: "metadata", send_content: false }],
		["an unreadable configuration", null],
		["an unknown preset", { preset: "all", send_content: true }],
	])("sends neither with %s", async (_, keyConfiguration) => {
		const { h, start, run, useSkill } = cloud({ keyConfiguration });
		await start();
		await useSkill();
		await run("stop");
		await run("session-end");
		expect(requestsTo(h, "/v1/config-snapshots")).toEqual([]);
		expect(requestsTo(h, "/v1/session-usage")).toEqual([]);
		expect(h.bodiesTo("/v1/sessions")[0]?.[0]).toMatchObject({
			send_configuration: { config_and_usage: false },
		});
	});

	// VMの起動直後はingestへの要求が間に合わないことがある。
	it("reads again with the first prompt when the start could not read it", async () => {
		const { h, start, run, useSkill } = cloud({ keyConfiguration: null });
		await start();
		h.keyConfiguration.current = TEAM;
		await run("user-prompt-submit", { prompt_id: "p-1" });
		expect(requestsTo(h, "/v1/config-snapshots")).toHaveLength(1);
		expect(h.bodiesTo("/v1/sessions")[1]?.[0]).toMatchObject({
			first_prompt_id: "p-1",
			send_configuration: { config_and_usage: true },
		});
		await useSkill();
		await run("stop");
		expect(requestsTo(h, "/v1/session-usage")).toHaveLength(1);
	});

	it("does not build the repository rules in a VM that will not last", async () => {
		const { h, start } = cloud({ keyConfiguration: TEAM });
		await start();
		expect(h.rulesBuilds).toEqual([]);
	});
});

describe("installing the CLI in a cloud session", () => {
	const fail = (pad: string) =>
		writeFileSync(join(pad, "cli-install-s-1.exit"), "1");
	const messages = (h: Harness) =>
		h
			.out()
			.split("\n")
			.filter((line) => line.includes("could not install its CLI"))
			.map((line) => JSON.parse(line));

	it("starts the install once at the start of the session and registers without it", async () => {
		const { h, pad, start, run } = cloud();
		await start();
		await run("session-start", { source: "resume" });
		expect(h.cliInstalls).toEqual([
			{
				cwd: REPO.cwd,
				version: "0.7.0",
				resultFile: join(pad, "cli-install-s-1.exit"),
			},
		]);
		expect(requestsTo(h, "/v1/sessions")).toHaveLength(1);
	});

	it.each<[string, HarnessOptions]>([
		["the CLI is there", { hasCli: true }],
		["the build names its own ingest", { dev: true }],
		["the session runs on a machine", { env: { CLAUDE_CODE_REMOTE: "" } }],
	])("installs nothing when %s", async (_, options) => {
		const { h, start } = cloud(options);
		await start();
		expect(h.cliInstalls).toEqual([]);
	});

	it("says how to add it in one line, once, with the first prompt after the failure", async () => {
		const { h, pad, start, run } = cloud();
		await start();
		await run("user-prompt-submit", { prompt_id: "p-1" });
		expect(messages(h)).toEqual([]);
		fail(pad);
		await run("user-prompt-submit", { prompt_id: "p-2" });
		await run("user-prompt-submit", { prompt_id: "p-3" });
		await run("stop");
		const [shown, ...rest] = messages(h);
		expect(rest).toEqual([]);
		expect(shown.systemMessage).toBe(
			"Harnessforce could not install its CLI in this cloud session. To add it, install the npm package `@harnessforce/cli` (version 0.7.0 or later) globally in the setup script of this cloud environment",
		);
		expect(shown.hookSpecificOutput).toEqual({
			hookEventName: "UserPromptSubmit",
			additionalContext: shown.systemMessage,
		});
	});

	// 最初のpromptの後に失敗が分かるsessionは、turnの終わりに示し、送信は続ける。
	it("says it at the end of the turn and keeps sending", async () => {
		const { h, pad, start, run, useSkill } = cloud({ keyConfiguration: TEAM });
		await start();
		fail(pad);
		await useSkill();
		await run("stop");
		expect(messages(h)).toHaveLength(1);
		expect(requestsTo(h, "/v1/session-usage")).toHaveLength(1);
	});

	it("takes an install that never ends as failed after its deadline", async () => {
		const { h, start, run } = cloud();
		await start();
		h.deps.now = () => new Date("2026-09-26T00:06:00Z");
		await run("stop");
		expect(messages(h)).toHaveLength(1);
	});

	it("says nothing when the CLI can be found after all", async () => {
		const { h, pad, start, run } = cloud();
		await start();
		fail(pad);
		h.deps.hasCli = async () => true;
		await run("stop");
		expect(messages(h)).toEqual([]);
	});
});
