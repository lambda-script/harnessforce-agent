import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	allowRepositories,
	mergeDeviceConfig,
	writeAllowCopy,
} from "../support/allow.js";
import { runCli } from "../support/cli.js";
import { SESSION_CONTEXT_NONE_LINE } from "../../src/shared/messages.js";

// client-collection-control.md「許可の正本と同意」「構成によらない選択」: 端末の同意と、構成によらない選択を変えるcommand。
// どれも`config.json`だけを書き、通信もkeychainの読み出しもしない（`runCli`の既定のkeychainは使うと失敗する）。

const WEB = "github.com/acme/web";
const KEEP_VERSION =
	"Older versions of the Harnessforce CLI ignore require-link and omit-config-and-usage. Do not downgrade the CLI, and keep the plugin version pinned\n";
const USAGE_START = "Usage: harnessforce config preset";

const configOf = (home: string) =>
	JSON.parse(
		readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
	) as Record<string, unknown>;

const config = (home: string, ...args: string[]) =>
	runCli(["config", ...args], {
		homeDir: home,
		fetch: async () => {
			throw new Error("must not fetch");
		},
	});

// `ws1`がENG（p-eng）とOPS（p-ops）にrepositoryを割り当てた端末。
function home(included: unknown = "all") {
	const dir = tempDir("hf-config-home-");
	mergeDeviceConfig(dir, { include_projects: { ws1: included } });
	allowRepositories(dir, "ws1", [
		{ repository: WEB, project_id: "p-eng", project_key: "ENG" },
		{
			repository: "github.com/acme/ops",
			project_id: "p-ops",
			project_key: "OPS",
		},
	]);
	return dir;
}

describe("harnessforce config set mcp", () => {
	it("tells to apply on with `login --mcp on`, because a plain login keeps a plugin turned off in /plugin", async () => {
		const dir = home();
		expect(await config(dir, "set", "mcp", "on")).toEqual({
			code: 0,
			out: "mcp is on\nRun `harnessforce login --mcp on` to apply it to the agent settings\n",
			err: "",
		});
		expect(configOf(dir).mcp).toBe(true);
	});

	it("tells to apply off with a plain login", async () => {
		const dir = home();
		expect(await config(dir, "set", "mcp", "off")).toEqual({
			code: 0,
			out: "mcp is off\nRun `harnessforce login` to apply it to the agent settings\n",
			err: "",
		});
	});
});

describe("harnessforce config set require-link / omit-config-and-usage", () => {
	it.each([
		["require-link", "require_link"],
		["omit-config-and-usage", "omit_config_and_usage"],
	])(
		"saves %s and says not to downgrade the CLI while it is on",
		async (name, key) => {
			const dir = home();
			expect(await config(dir, "get", name)).toEqual({
				code: 0,
				out: "off\n",
				err: "",
			});
			expect(await config(dir, "set", name, "on")).toEqual({
				code: 0,
				out: `${name} is on\n${KEEP_VERSION}`,
				err: "",
			});
			expect(configOf(dir)[key]).toBe(true);
			expect(await config(dir, "get", name)).toEqual({
				code: 0,
				out: `on\n${KEEP_VERSION}`,
				err: "",
			});
			expect(await config(dir, "set", name, "off")).toEqual({
				code: 0,
				out: `${name} is off\n`,
				err: "",
			});
			expect(configOf(dir)[key]).toBe(false);
		},
	);

	// 鍵が無い、または真偽値でない値は、送らない側（on）として読む。
	it("reads a missing or malformed value as on", async () => {
		const dir = tempDir("hf-config-home-");
		mergeDeviceConfig(dir, { require_link: "no" });
		expect((await config(dir, "get", "require-link")).out).toBe("on\n");
		expect((await config(dir, "get", "omit-config-and-usage")).out).toBe(
			"on\n",
		);
	});

	it("keeps the keys it does not know and the other choices", async () => {
		const dir = home();
		mergeDeviceConfig(dir, {
			future_key: { nested: [1, 2] },
			send_content: false,
		});
		await config(dir, "set", "require-link", "on");
		expect(configOf(dir)).toMatchObject({
			format_version: 1,
			future_key: { nested: [1, 2] },
			send_content: false,
			require_link: true,
		});
	});

	it("marks a value the user chose as no longer the default from before", async () => {
		const dir = home();
		mergeDeviceConfig(dir, {
			legacy_defaults: ["require_link", "omit_config_and_usage"],
		});
		await config(dir, "set", "require-link", "off");
		expect(configOf(dir).legacy_defaults).toEqual(["omit_config_and_usage"]);
	});

	it("changes nothing in a config.json it cannot read", async () => {
		const dir = tempDir("hf-config-home-");
		mkdirSync(join(dir, ".harnessforce"));
		writeFileSync(join(dir, ".harnessforce", "config.json"), "{");
		expect(await config(dir, "set", "require-link", "on")).toEqual({
			code: 1,
			out: "",
			err: "Cannot read the device settings (`~/.harnessforce/config.json`), so the setting was not changed\n",
		});
		expect(
			readFileSync(join(dir, ".harnessforce", "config.json"), "utf8"),
		).toBe("{");
	});

	it.each([
		[["set", "require-link"]],
		[["set", "require-link", "maybe"]],
		[["set", "require-link", "on", "extra"]],
		[["get", "require-link", "extra"]],
		[["set", "session-context", "off"]],
		[["get", "session-context", "none"]],
	])("answers %j with the usage and changes nothing", async (args) => {
		const dir = home();
		const before = configOf(dir);
		const result = await config(dir, ...args);
		expect(result.code).not.toBe(0);
		expect(result.err).toContain(USAGE_START);
		expect(configOf(dir)).toEqual(before);
	});
});

// client-collection-control.md「session contextの量」: `none`を選ぶ前と選んだ後に、Issueへの自動の紐付けが減ることを示す。
const NONE_LINE =
	"With session context none, Harnessforce stops linking Sessions to Issues automatically. Sessions are linked only when you start the agent with `harnessforce run --issue`, or through pull requests.\n";

describe("harnessforce config get|set session-context", () => {
	it("reads none on a machine that never chose", async () =>
		expect(await config(home(), "get", "session-context")).toEqual({
			code: 0,
			out: `none\n${SESSION_CONTEXT_NONE_LINE}\n`,
			err: "",
		}));

	it("saves none and says that Sessions are no longer linked automatically", async () => {
		const dir = home();
		expect(await config(dir, "set", "session-context", "none")).toEqual({
			code: 0,
			out: `session-context is none\n${NONE_LINE}`,
			err: "",
		});
		expect(configOf(dir).session_context).toBe("none");
		expect((await config(dir, "get", "session-context")).out).toBe(
			`none\n${NONE_LINE}`,
		);
	});

	it.each(["minimal", "full"])("saves %s", async (level) => {
		const dir = home();
		expect(await config(dir, "set", "session-context", level)).toEqual({
			code: 0,
			out: `session-context is ${level}\n`,
			err: "",
		});
		expect(configOf(dir).session_context).toBe(level);
	});

	it("is no longer a default of the version before this specification once chosen", async () => {
		const dir = home();
		mergeDeviceConfig(dir, { legacy_defaults: ["session_context", "mcp"] });
		await config(dir, "set", "session-context", "minimal");
		expect(configOf(dir).legacy_defaults).toEqual(["mcp"]);
	});
});

describe("harnessforce config add|remove include-project", () => {
	it("agrees to a project by its key and saves the project id", async () => {
		const dir = home([]);
		expect(await config(dir, "add", "include-project", "ENG")).toEqual({
			code: 0,
			out: "This machine now sends the repositories of Project ENG\n",
			err: "",
		});
		expect(configOf(dir).include_projects).toEqual({ ws1: ["p-eng"] });
		await config(dir, "add", "include-project", "OPS");
		await config(dir, "add", "include-project", "ENG");
		expect(configOf(dir).include_projects).toEqual({ ws1: ["p-ops", "p-eng"] });
	});

	it("withdraws the agreement", async () => {
		const dir = home(["p-eng", "p-ops"]);
		expect(await config(dir, "remove", "include-project", "ENG")).toEqual({
			code: 0,
			out: "This machine no longer sends the repositories of Project ENG\n",
			err: "",
		});
		expect(configOf(dir).include_projects).toEqual({ ws1: ["p-ops"] });
	});

	// この仕様より前の端末は、すべてのProject（後から作るProjectも含む）に同意したものとして記録されている。
	describe("on a machine that agreed to every project", () => {
		it("keeps the agreement to every project when one is added", async () => {
			const dir = home("all");
			expect((await config(dir, "add", "include-project", "ENG")).code).toBe(0);
			expect(configOf(dir).include_projects).toEqual({ ws1: "all" });
		});

		it("keeps only the other projects it has now when one is removed", async () => {
			const dir = home("all");
			mergeDeviceConfig(dir, { legacy_defaults: ["include_projects"] });
			await config(dir, "remove", "include-project", "ENG");
			expect(configOf(dir)).toMatchObject({
				include_projects: { ws1: ["p-ops"] },
				legacy_defaults: [],
			});
		});
	});

	it("does not agree to a project no logged-in Workspace has", async () => {
		const dir = home([]);
		expect(await config(dir, "add", "include-project", "NOPE")).toEqual({
			code: 1,
			out: "",
			err: "Project NOPE has no repository assigned in a Workspace this machine is logged in to. Run `harnessforce login` to refresh the list, or check the Project key\n",
		});
		expect(configOf(dir).include_projects).toEqual({ ws1: [] });
	});

	it("asks for the Workspace when two have a project with the key", async () => {
		const dir = home([]);
		writeAllowCopy(dir, "ws2", [
			{
				repository: "github.com/other/web",
				project_id: "p-eng-2",
				project_key: "ENG",
			},
		]);
		expect(await config(dir, "add", "include-project", "ENG")).toEqual({
			code: 1,
			out: "",
			err: "More than one Workspace has a Project ENG. Add `--workspace <workspace id>`: ws1, ws2\n",
		});
		expect(
			(await config(dir, "add", "include-project", "ENG", "--workspace", "ws2"))
				.code,
		).toBe(0);
		expect(configOf(dir).include_projects).toEqual({
			ws1: [],
			ws2: ["p-eng-2"],
		});
	});

	// Projectの欄を返さないserverの一覧では、keyからidを引けない。
	it("cannot agree by key while the server's list has no project fields", async () => {
		const dir = tempDir("hf-config-home-");
		mergeDeviceConfig(dir, { include_projects: { ws1: [] } });
		allowRepositories(dir, "ws1", [WEB]);
		expect((await config(dir, "add", "include-project", "ENG")).code).toBe(1);
	});

	it("does not print terminal control characters of a project key", async () => {
		const result = await config(
			home([]),
			"add",
			"include-project",
			"\u001b[2JX",
		);
		expect(result.err).not.toContain("\u001b");
	});
});

describe("harnessforce config add|remove exclude-repository", () => {
	it("stops sending a repository in every logged-in Workspace", async () => {
		const dir = home();
		writeAllowCopy(dir, "ws2", []);
		expect(await config(dir, "add", "exclude-repository", "Acme/Web")).toEqual({
			code: 0,
			out: `${WEB} is excluded: nothing is sent from it on this machine\n`,
			err: "",
		});
		await config(dir, "add", "exclude-repository", "github.com/acme/web");
		expect(configOf(dir).exclude_repositories).toEqual({
			ws1: [WEB],
			ws2: [WEB],
		});
		const check = await runCli(["check", "--json"], {
			homeDir: dir,
			cwd: "/work/web",
			git: (async (_cwd: string, args: readonly string[]) =>
				args[0] === "remote" && args.length === 1
					? "origin"
					: args[0] === "remote"
						? "git@github.com:acme/web.git"
						: "true") as never,
		});
		expect(JSON.parse(check.out).result).toBe("excluded");
	});

	it("sends it again after remove", async () => {
		const dir = home();
		await config(dir, "add", "exclude-repository", "acme/web");
		expect(
			await config(dir, "remove", "exclude-repository", "acme/web"),
		).toEqual({ code: 0, out: `${WEB} is no longer excluded\n`, err: "" });
		expect(configOf(dir).exclude_repositories).toEqual({ ws1: [] });
	});

	it("does not exclude on a machine that is not logged in", async () => {
		expect(
			await config(
				tempDir("hf-config-home-"),
				"add",
				"exclude-repository",
				"acme/web",
			),
		).toEqual({
			code: 1,
			out: "",
			err: "You are not logged in to Harnessforce. Run `harnessforce login`\n",
		});
	});

	it.each([["web"], ["a/b/c/d"], ["acme//web"]])(
		"answers the name %s with the usage",
		async (name) => {
			const result = await config(home(), "add", "exclude-repository", name);
			expect(result.code).not.toBe(0);
			expect(result.err).toContain(USAGE_START);
		},
	);
});
