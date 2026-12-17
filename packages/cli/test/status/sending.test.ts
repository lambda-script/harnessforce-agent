import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createImportGit } from "../../src/import/repository.js";
import type { CliDeps } from "../../src/main.js";
import {
	gitRepository,
	initializedHome,
	initializedKeychain,
	NOW,
	startImportServer,
} from "../import/harness.js";
import { writeAllowCopy } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// 端末から何が、どこへ、なぜ送られるかの1行。`config get send-content`と`config preset`が同じ端末で違うことを言わないことも、
// 同じ端末で確かめる。

const NOT_LOGGED_IN =
	"You are not logged in to Harnessforce. Run `harnessforce login`\n";
const METADATA =
	"session registration, work locations, config snapshot, usage summary (Claude Code only), and logs, metrics and traces";
const WITH_CONTENT =
	"with prompts, responses, and tool input and output (only the categories the Workspace stores)";
const WITHOUT_CONTENT = "without prompts, responses, or tool input and output";
const NO_PRESET =
	"No preset is chosen on this machine, so it sends nothing. Choose one with `harnessforce config preset metadata|team`\n";

const METADATA_CHOICE = {
	preset: "metadata",
	preset_version: 1,
	send_content: false,
	mcp: false,
	session_context: "minimal",
	require_link: true,
	omit_config_and_usage: false,
	links: { "github.com/acme/web": { workspace_id: "ws1" } },
};
const TEAM_CHOICE = {
	preset: "team",
	preset_version: 1,
	send_content: true,
	mcp: true,
	session_context: "full",
	require_link: false,
	omit_config_and_usage: false,
};

const runIn = (home: string, deps: Partial<CliDeps>) => (argv: string[]) =>
	runCli(argv, {
		homeDir: home,
		now: () => new Date(NOW),
		managedDir: managedDir(null),
		cwd: gitRepository(),
		importGit: createImportGit(process.platform, process.env, process.cwd()),
		keychain: fakeKeychain().keychain,
		...deps,
	});

const sentLines = (out: string) =>
	out.split("\n").filter((line) => line.startsWith("Sent from here"));

// loginした端末。choiceは`config.json`の送信の選択を置き換える。
async function loggedIn(
	choice: Record<string, unknown>,
	deps: Partial<CliDeps> = {},
) {
	const hf = await startImportServer({
		onboarding: {
			status: 200,
			body: {
				workspace_name: "Acme",
				role: "owner",
				has_seat: true,
				steps: [],
			},
		},
	});
	const { home } = initializedHome({
		HARNESSFORCE_URL: hf.appUrl,
		HARNESSFORCE_ENDPOINT: `${hf.ingestUrl}/`,
		HARNESSFORCE_WORKSPACE_ID: "ws1",
	});
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		JSON.stringify({
			format_version: 1,
			agents: ["claude_code", "codex"],
			include_projects: { ws1: "all" },
			forward_port: 14318,
			...choice,
		}),
	);
	writeAllowCopy(home, "ws1", ["github.com/acme/web"], new Date(NOW));
	const run = runIn(home, {
		keychain: initializedKeychain(hf.origin).keychain,
		...deps,
	});
	return { run, home, to: `to Workspace ws1 at ${hf.origin}` };
}

describe("harnessforce status: what this machine sends from here", () => {
	it("says nothing is sent on a machine that chose nothing, as config get and config preset do", async () => {
		const run = runIn(tempDir("hf-home-"), {});
		expect(await run(["status"])).toEqual({
			code: 0,
			out: "Sent from here (github.com/acme/web): nothing (this machine is not logged in to Harnessforce, and no preset is chosen; run `harnessforce login`)\n",
			err: NOT_LOGGED_IN,
		});
		expect(await run(["config", "get", "send-content"])).toEqual({
			code: 0,
			out: "off\n",
			err: "",
		});
		expect((await run(["config", "preset"])).out).toBe(NO_PRESET);
	});

	// `harnessforce login --connect-only`の後、構成を選ぶ前の端末。
	it("says nothing is sent on a machine that logged in without choosing a preset", async () => {
		const { run } = await loggedIn({});
		const { code, out } = await run(["status"]);
		expect(code).toBe(0);
		expect(sentLines(out)).toEqual([
			"Sent from here (github.com/acme/web): nothing (no collection preset has been chosen on this machine; run `harnessforce login`)",
		]);
		expect(out).toContain("send-content: off (not chosen)\n");
		expect((await run(["config", "get", "send-content"])).out).toBe("off\n");
	});

	it("says what the metadata preset sends, where and why", async () => {
		const { run, to } = await loggedIn(METADATA_CHOICE);
		const { code, out } = await run(["status"]);
		expect(code).toBe(0);
		expect(sentLines(out)).toEqual([
			`Sent from here (github.com/acme/web): Claude Code and Codex send ${METADATA}, ${WITHOUT_CONTENT}, ${to} (preset metadata is chosen)`,
		]);
		expect((await run(["config", "get", "send-content"])).out).toBe("off\n");
	});

	it("says what the team preset sends, where and why", async () => {
		const { run, to } = await loggedIn(TEAM_CHOICE);
		const { code, out } = await run(["status"]);
		expect(code).toBe(0);
		expect(sentLines(out)).toEqual([
			`Sent from here (github.com/acme/web): Claude Code and Codex send ${METADATA}, ${WITH_CONTENT}, ${to} (preset team is chosen)`,
		]);
		expect((await run(["config", "get", "send-content"])).out).toBe("on\n");
	});

	it("names the choices that differ from the preset", async () => {
		const { run, to } = await loggedIn({
			...TEAM_CHOICE,
			send_content: false,
			omit_config_and_usage: true,
		});
		expect(sentLines((await run(["status"])).out)).toEqual([
			`Sent from here (github.com/acme/web): Claude Code and Codex send session registration, work locations, and logs, metrics and traces, ${WITHOUT_CONTENT}, ${to} (preset team is chosen, send-content is off on this machine, and omit-config-and-usage is on)`,
		]);
	});

	it("says a machine from before presets keeps sending", async () => {
		const { run, to } = await loggedIn({
			send_content: true,
			require_link: false,
			omit_config_and_usage: false,
			legacy_defaults: ["send_content"],
		});
		expect(sentLines((await run(["status"])).out)).toEqual([
			`Sent from here (github.com/acme/web): Claude Code and Codex send ${METADATA}, ${WITH_CONTENT}, ${to} (this machine sends as it did before presets, and send-content is on on this machine)`,
		]);
		expect((await run(["config", "get", "send-content"])).out).toBe("on\n");
	});

	it("says nothing is sent from an excluded repository", async () => {
		const { run } = await loggedIn({
			...TEAM_CHOICE,
			exclude_repositories: { ws1: ["github.com/acme/web"] },
		});
		const { code, out } = await run(["status"]);
		expect(code).toBe(0);
		expect(sentLines(out)).toEqual([
			"Sent from here (github.com/acme/web): nothing (this repository is excluded on this machine; run `harnessforce config remove exclude-repository acme/web`)",
		]);
	});

	describe("with managed settings", () => {
		it.each([
			["on", "1", METADATA_CHOICE, WITH_CONTENT, "metadata"],
			["off", "0", TEAM_CHOICE, WITHOUT_CONTENT, "team"],
		])(
			"says managed settings turn content %s over this machine's choice",
			async (value, flag, choice, content, preset) => {
				const { run, to } = await loggedIn(choice, {
					managedDir: managedDir({
						env: {
							OTEL_LOG_USER_PROMPTS: flag,
							OTEL_LOG_ASSISTANT_RESPONSES: flag,
							OTEL_LOG_TOOL_DETAILS: flag,
							OTEL_LOG_TOOL_CONTENT: flag,
						},
					}),
				});
				const { out } = await run(["status"]);
				const codex = value === "on" ? WITHOUT_CONTENT : WITH_CONTENT;
				// managed settingsはClaude Codeのもので、Codexは端末の選択に従う。
				expect(sentLines(out)).toEqual([
					`Sent from here (github.com/acme/web): Claude Code sends ${METADATA}, ${content}, ${to} (preset ${preset} is chosen, and managed settings turn content ${value}); Codex sends session registration, work locations, config snapshot, and logs, metrics and traces, ${codex}, ${to} (preset ${preset} is chosen)`,
				]);
				expect(out).toContain(`send-content: ${value} (managed settings)\n`);
			},
		);

		// Workspace用のkeyを配った端末は、構成を選ばず、loginもしなくても送る。
		it.each([
			["1", "on", WITH_CONTENT, "managed settings turn content on"],
			["0", "off", WITHOUT_CONTENT, "managed settings turn content off"],
			[undefined, "off", WITHOUT_CONTENT, "no setting turns content on"],
		])(
			"says what a Workspace key sends without a preset or a login (OTEL_LOG_USER_PROMPTS %s)",
			async (flag, value, content, reason) => {
				const run = runIn(tempDir("hf-home-"), {
					managedDir: managedDir({
						env: {
							HARNESSFORCE_INGEST_KEY: "hf_ik_ws1_workspace",
							HARNESSFORCE_ENDPOINT: "https://ingest.example.test/",
							...(flag === undefined ? {} : { OTEL_LOG_USER_PROMPTS: flag }),
						},
					}),
				});
				const { code, out } = await run(["status"]);
				expect(code).toBe(0);
				expect(out).toBe(
					`Sent from here (github.com/acme/web): Claude Code sends ${METADATA}, ${content}, to the Workspace of the managed key at https://ingest.example.test (managed settings ship a Workspace key, and ${reason}); Codex sends nothing (this machine is not logged in to Harnessforce, and no preset is chosen; run \`harnessforce login\`)\n`,
				);
				expect((await run(["config", "get", "send-content"])).out).toBe(
					`${value}\n`,
				);
				const preset = (await run(["config", "preset"])).out;
				expect(preset).not.toContain("sends nothing");
				expect(preset).toContain("Workspace key");
			},
		);

		// CodexのhookもWorkspace用のkeyで登録を送る。テレメトリは転送口が利用者のloginで送る。
		it("says what the Codex hooks send with the Workspace key", async () => {
			const home = tempDir("hf-home-");
			mkdirSync(join(home, ".codex"));
			const run = runIn(home, {
				managedDir: managedDir({
					env: {
						HARNESSFORCE_INGEST_KEY: "hf_ik_ws1_workspace",
						HARNESSFORCE_ENDPOINT: "https://ingest.example.test/",
					},
				}),
			});
			expect((await run(["status"])).out).toContain(
				"; Codex sends session registration, work locations, and config snapshot, without prompts, responses, or tool input and output, to the Workspace of the managed key at https://ingest.example.test (managed settings ship a Workspace key)\n",
			);
		});
	});

	it("exits 0 and says what an agent would send when it cannot read the keychain", async () => {
		const { run, to } = await loggedIn(TEAM_CHOICE, {
			keychain: fakeKeychain({ available: false }).keychain,
		});
		const { code, out, err } = await run(["status"]);
		expect(code).toBe(0);
		expect(out).toBe(
			`Sent from here (github.com/acme/web): nothing while the OS keychain that holds the key cannot be read. An agent that can read it: Claude Code and Codex send ${METADATA}, ${WITH_CONTENT}, ${to} (preset team is chosen)\n`,
		);
		expect(err).not.toBe("");
	});

	it("says nothing is sent when the keychain has no key for the Workspace", async () => {
		const { run } = await loggedIn(TEAM_CHOICE, {
			keychain: fakeKeychain().keychain,
		});
		expect(await run(["status"])).toEqual({
			code: 0,
			out: "Sent from here (github.com/acme/web): nothing (the OS keychain has no key for Workspace ws1; run `harnessforce login`)\n",
			err: NOT_LOGGED_IN,
		});
	});

	it("says nothing is sent when the device settings cannot be read", async () => {
		const { run, home } = await loggedIn(TEAM_CHOICE);
		writeFileSync(join(home, ".harnessforce", "config.json"), "{");
		expect(sentLines((await run(["status"])).out)).toEqual([
			"Sent from here (github.com/acme/web): nothing (the device settings, `~/.harnessforce/config.json`, cannot be read)",
		]);
	});

	// 配布済みのCodexのsetup skillは、`status --json`の失敗でloginしていない端末を見分ける。
	it("still fails with --json on a machine that is not logged in", async () => {
		const run = runIn(tempDir("hf-home-"), {});
		expect(await run(["status", "--json"])).toEqual({
			code: 1,
			out: "",
			err: NOT_LOGGED_IN,
		});
	});

	it("changes no file on a machine that chose nothing", async () => {
		const { run, home } = await loggedIn({});
		const path = join(home, ".harnessforce", "config.json");
		const before = readFileSync(path, "utf8");
		await run(["status"]);
		await run(["config", "get", "send-content"]);
		expect(readFileSync(path, "utf8")).toBe(before);
	});
});

describe("harnessforce config get send-content without a preset", () => {
	it("prints off for a saved on, and says why on stderr", async () => {
		const { run } = await loggedIn({ send_content: true });
		expect(await run(["config", "get", "send-content"])).toEqual({
			code: 0,
			out: "off\n",
			err: "send-content is saved as on, but no preset is chosen on this machine, so it sends nothing. Choose one with `harnessforce config preset metadata|team`\n",
		});
	});
});
