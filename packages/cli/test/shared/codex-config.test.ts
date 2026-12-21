import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	codexConfigPath,
	mergeCodexConfig,
	parseCodexConfig,
	readCodexConfig,
	withoutHarnessforce,
	withoutHarnessforceCodex,
	writeCodexConfig,
} from "../../src/shared/codex-config.js";

// 検証する値だけを読むため、形は緩く扱う。
// biome-ignore lint/suspicious/noExplicitAny: parserが返す任意の形のtableを深く辿る。
type Config = Record<string, any>;

// CLIの固定の場所の起動用のscript（correlation.md「CLIの固定の場所」）。
const FIXED = "/home/u/.local/share/harnessforce/bin/harnessforce";

const input = {
	connection: "https://hf.example.test",
	ingestEndpoint: "https://ingest.example.test/base",
	headersHelper: "harnessforce otel-headers --local",
	forward: { port: 14318, caCertPath: "/home/u/.harnessforce/forward/ca.pem" },
	logUserPrompt: false,
	logAgentResponses: false,
	heads: { command: "harnessforce", commandWindows: "harnessforce.cmd" },
	isOurHead: (head: string) =>
		head === "harnessforce" || head === "harnessforce.cmd" || head === FIXED,
	mcp: true,
};

// Codexのexporterは、端末の転送口へ向ける。CAだけを信頼させるため`tls`の`ca-certificate`を書く。
// keyは書かず、Authorizationは`headers_helper`が転送口のtokenとして付ける（correlation.md「Codex」）。
const exporterTo = (path: string, port = 14318) => ({
	"otlp-http": {
		endpoint: `https://127.0.0.1:${port}/${path}`,
		protocol: "binary",
		tls: { "ca-certificate": "/home/u/.harnessforce/forward/ca.pem" },
	},
});
const EXPORTER = exporterTo("v1/logs");
const TRACE_EXPORTER = exporterTo("v1/traces");
const METRICS_EXPORTER = exporterTo("v1/metrics");
const HEADERS_HELPER = "harnessforce otel-headers --local";
const HANDLER = {
	type: "command",
	command: "harnessforce hook session-start",
	commandWindows: "harnessforce.cmd hook session-start",
	timeout: 10,
};

// correlation.md「Codexのhook」: 最初のpromptで登録を再送するhandler。
const USER_PROMPT_SUBMIT_HANDLER = {
	type: "command",
	command: "harnessforce hook user-prompt-submit",
	commandWindows: "harnessforce.cmd hook user-prompt-submit",
	timeout: 10,
	async: true,
};

// correlation.md「Codexのhook」: subagentのthreadを登録するhandler。
const SUBAGENT_START_HANDLER = {
	type: "command",
	command: "harnessforce hook subagent-start",
	commandWindows: "harnessforce.cmd hook subagent-start",
	timeout: 10,
	async: true,
};

const POST_TOOL_USE_HANDLER = {
	type: "command",
	command: "harnessforce hook post-tool-use",
	commandWindows: "harnessforce.cmd hook post-tool-use",
	timeout: 10,
	async: true,
};
const STOP_HANDLER = {
	type: "command",
	command: "harnessforce hook stop",
	commandWindows: "harnessforce.cmd hook stop",
	timeout: 10,
	async: true,
};
// 過去の仕事を自前で数えるBashのcommandを拒むhandler。拒否を返すため、agentを待たせる。
const PRE_TOOL_USE_HANDLER = {
	type: "command",
	command: "harnessforce hook pre-tool-use",
	commandWindows: "harnessforce.cmd hook pre-tool-use",
	timeout: 10,
};
// correlation.md「agentの待ち」: 待ちの始まりと終わりを送るhandler。
const SESSION_WAIT_HANDLER = {
	type: "command",
	command: "harnessforce hook session-wait",
	commandWindows: "harnessforce.cmd hook session-wait",
	timeout: 10,
	async: true,
};
const SESSION_END_HANDLER = {
	type: "command",
	command: "harnessforce hook session-wait",
	commandWindows: "harnessforce.cmd hook session-wait",
	timeout: 10,
};
const WAIT_GROUP = { hooks: [SESSION_WAIT_HANDLER] };
// correlation.md「sessionの作業位置」: apply_patchとBashのtoolとturnの終わりを観測するhandler。
const WORK_LOCATION_GROUP = {
	matcher: "^(apply_patch|Bash)$",
	hooks: [POST_TOOL_USE_HANDLER],
};

const merged = (text: string, overrides: Partial<typeof input> = {}) =>
	parse(mergeCodexConfig(text, { ...input, ...overrides }).text) as Config;

describe("Codex config.toml path", () => {
	it("lives in ~/.codex unless CODEX_HOME is an absolute path", () => {
		expect(codexConfigPath({}, "/home/u")).toBe(
			join("/home/u", ".codex", "config.toml"),
		);
		expect(codexConfigPath({ CODEX_HOME: "/cx" }, "/home/u")).toBe(
			join("/cx", "config.toml"),
		);
		expect(codexConfigPath({ CODEX_HOME: "cx" }, "/home/u")).toBe(
			join("/home/u", ".codex", "config.toml"),
		);
	});
});

describe("merging the harnessforce items into config.toml", () => {
	it("writes the nine items into an empty file", () => {
		expect(merged("")).toEqual({
			otel: {
				exporter: EXPORTER,
				trace_exporter: TRACE_EXPORTER,
				metrics_exporter: METRICS_EXPORTER,
				headers_helper: HEADERS_HELPER,
				headers_helper_refresh_interval_ms: 60000,
				log_user_prompt: false,
				log_agent_responses: false,
			},
			hooks: {
				SessionStart: [{ hooks: [HANDLER] }],
				UserPromptSubmit: [{ hooks: [USER_PROMPT_SUBMIT_HANDLER] }, WAIT_GROUP],
				SubagentStart: [{ hooks: [SUBAGENT_START_HANDLER] }],
				PreToolUse: [{ matcher: "^Bash$", hooks: [PRE_TOOL_USE_HANDLER] }],
				PostToolUse: [WORK_LOCATION_GROUP, WAIT_GROUP],
				Stop: [{ hooks: [STOP_HANDLER] }, WAIT_GROUP],
				PermissionRequest: [WAIT_GROUP],
				SessionEnd: [{ hooks: [SESSION_END_HANDLER] }],
			},
			mcp_servers: { harnessforce: { url: "https://hf.example.test/mcp" } },
		});
	});

	it("leaves every other key, table and comment alone", () => {
		const text = `# my codex
model = "gpt-5"

[otel]
environment = "prod" # keep
log_user_prompt = false
metrics_exporter = "none"

[hooks.PreCompact]
x = 1

[[hooks.SessionStart]]
matcher = "startup"
[[hooks.SessionStart.hooks]]
type = "command"
command = "other"

[mcp_servers.other]
url = "https://o.example.test"

[tui]
theme = "dark"
`;
		const result = mergeCodexConfig(text, input).text;
		expect(result).toContain("# my codex");
		expect(result).toContain('environment = "prod" # keep');
		const config = parse(result) as Config;
		expect(config.model).toBe("gpt-5");
		expect(config.tui).toEqual({ theme: "dark" });
		expect(config.hooks.PreCompact).toEqual({ x: 1 });
		expect(config.otel).toEqual({
			environment: "prod",
			log_user_prompt: false,
			log_agent_responses: false,
			metrics_exporter: "none",
			exporter: EXPORTER,
			trace_exporter: TRACE_EXPORTER,
			headers_helper: HEADERS_HELPER,
			headers_helper_refresh_interval_ms: 60000,
		});
		expect(config.hooks.SessionStart).toEqual([
			{
				matcher: "startup",
				hooks: [{ type: "command", command: "other" }],
			},
			{ hooks: [HANDLER] },
		]);
		expect(config.mcp_servers).toEqual({
			other: { url: "https://o.example.test" },
			harnessforce: { url: "https://hf.example.test/mcp" },
		});
	});

	it("adds its UserPromptSubmit group next to the user's own", () => {
		const config = merged(`[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = "my-prompt-hook"
`);
		expect(config.hooks.UserPromptSubmit).toEqual([
			{ hooks: [{ type: "command", command: "my-prompt-hook" }] },
			{ hooks: [USER_PROMPT_SUBMIT_HANDLER] },
			WAIT_GROUP,
		]);
	});

	it("sends every signal to the forwarder whatever the ingest endpoint is", () => {
		for (const ingestEndpoint of [
			"https://ingest.example.test",
			"https://u:p@ingest.example.test/base/?q=1#f",
		]) {
			const config = parse(
				mergeCodexConfig("", { ...input, ingestEndpoint }).text,
			) as Config;
			expect(config.otel.exporter).toEqual(EXPORTER);
			expect(config.otel.trace_exporter).toEqual(TRACE_EXPORTER);
			expect(config.otel.metrics_exporter).toEqual(METRICS_EXPORTER);
		}
	});

	it("keeps an exporter the user pointed at another collector", () => {
		const text = `[otel.metrics_exporter.otlp-http]
endpoint = "https://collector.example.test/v1/metrics"
protocol = "binary"
`;
		const config = parse(mergeCodexConfig(text, input).text) as Config;
		expect(config.otel.metrics_exporter["otlp-http"].endpoint).toBe(
			"https://collector.example.test/v1/metrics",
		);
		expect(config.otel.exporter).toEqual(EXPORTER);
	});

	it("moves the exporters to a new port and keeps the user's other collector", () => {
		const first = mergeCodexConfig("", input).text;
		const second = mergeCodexConfig(first, {
			...input,
			forward: { ...input.forward, port: 14500 },
			previousForwardPort: 14318,
		}).text;
		const config = parse(second) as Config;
		expect(config.otel.exporter).toEqual(exporterTo("v1/logs", 14500));
	});

	it("replaces an endpoint written without the logs path by an earlier login", () => {
		const earlier =
			'[otel.exporter.otlp-http]\nendpoint = "https://ingest.example.test/base"\nprotocol = "binary"\n';
		const config = parse(
			mergeCodexConfig(earlier, {
				...input,
				ingestEndpoint: "https://ingest.example.test/base",
			}).text,
		) as Config;
		expect(config.otel.exporter).toEqual(EXPORTER);
		expect(config.otel.trace_exporter).toEqual(TRACE_EXPORTER);
	});

	// correlation.md「Codexのheaders helper」: 前の版のloginが平文で書いたkeyは、再実行で消える。
	it("removes the plaintext key an earlier login wrote into the exporters", () => {
		const earlier = `[otel.exporter.otlp-http]
endpoint = "https://ingest.example.test/base/v1/logs"
protocol = "binary"

[otel.exporter.otlp-http.headers]
Authorization = "Bearer hf_ik_ws1_old"

[otel.trace_exporter.otlp-http]
endpoint = "https://ingest.example.test/base/v1/traces"
protocol = "binary"

[otel.trace_exporter.otlp-http.headers]
Authorization = "Bearer hf_ik_ws1_old"
`;
		const result = mergeCodexConfig(earlier, input).text;
		expect(result).not.toContain("hf_ik_ws1_old");
		const config = parse(result) as Config;
		expect(config.otel.exporter).toEqual(EXPORTER);
		expect(config.otel.trace_exporter).toEqual(TRACE_EXPORTER);
		expect(config.otel.headers_helper).toBe(HEADERS_HELPER);
	});

	it("replaces only the previously written items on a re-run", () => {
		const first = mergeCodexConfig(
			'[otel]\nenvironment = "prod"\n',
			input,
		).text;
		const second = mergeCodexConfig(first, {
			...input,
			connection: "https://other.example.test",
			ingestEndpoint: "https://ingest2.example.test",
			headersHelper: `${FIXED} otel-headers --local`,
		}).text;
		const config = parse(second) as Config;
		expect(config.otel).toEqual({
			environment: "prod",
			log_user_prompt: false,
			log_agent_responses: false,
			exporter: EXPORTER,
			trace_exporter: TRACE_EXPORTER,
			metrics_exporter: METRICS_EXPORTER,
			headers_helper: `${FIXED} otel-headers --local`,
			headers_helper_refresh_interval_ms: 60000,
		});
		expect(config.hooks.SessionStart).toEqual([{ hooks: [HANDLER] }]);
		expect(config.mcp_servers).toEqual({
			harnessforce: { url: "https://other.example.test/mcp" },
		});
		expect(
			second.match(/hooks\.SessionStart/g)?.length ?? 0,
		).toBeLessThanOrEqual(2);
	});

	it("keeps a matcher and other handlers of the group it wrote before", () => {
		const text = `[[hooks.SessionStart]]
matcher = "startup"
[[hooks.SessionStart.hooks]]
type = "command"
command = "harnessforce hook session-start"
timeout = 600
[[hooks.SessionStart.hooks]]
type = "command"
command = "mine"
`;
		expect(merged(text).hooks.SessionStart).toEqual([
			{
				matcher: "startup",
				hooks: [HANDLER, { type: "command", command: "mine" }],
			},
		]);
	});

	// correlation.md「Codexのhook」: Bashの観測を加える前のloginが書いた`matcher`を置き換える。
	it("replaces the PostToolUse matcher that an earlier login wrote", () => {
		const text = `[[hooks.PostToolUse]]
matcher = "^apply_patch$"
[[hooks.PostToolUse.hooks]]
type = "command"
command = "harnessforce hook post-tool-use"
timeout = 10
async = true
`;
		expect(merged(text).hooks.PostToolUse).toEqual([
			WORK_LOCATION_GROUP,
			WAIT_GROUP,
		]);
	});

	it("replaces the earlier matcher of a group it shares with a handler of the user", () => {
		const text = `[[hooks.PostToolUse]]
matcher = "^apply_patch$"
[[hooks.PostToolUse.hooks]]
type = "command"
command = "harnessforce hook post-tool-use"
timeout = 10
[[hooks.PostToolUse.hooks]]
type = "command"
command = "mine"
`;
		expect(merged(text).hooks.PostToolUse).toEqual([
			{
				matcher: "^(apply_patch|Bash)$",
				hooks: [POST_TOOL_USE_HANDLER, { type: "command", command: "mine" }],
			},
			WAIT_GROUP,
		]);
	});

	it("keeps a PostToolUse matcher that the user changed", () => {
		const text = `[[hooks.PostToolUse]]
matcher = "^(apply_patch|Write)$"
[[hooks.PostToolUse.hooks]]
type = "command"
command = "harnessforce hook post-tool-use"
timeout = 10
`;
		expect(merged(text).hooks.PostToolUse).toEqual([
			{ matcher: "^(apply_patch|Write)$", hooks: [POST_TOOL_USE_HANDLER] },
			WAIT_GROUP,
		]);
	});

	it("refreshes every harnessforce handler in place without adding groups", () => {
		const handler = `[[hooks.SessionStart]]
[[hooks.SessionStart.hooks]]
type = "command"
command = "harnessforce hook session-start"
timeout = 600
`;
		expect(merged(handler + handler).hooks.SessionStart).toEqual([
			{ hooks: [HANDLER] },
			{ hooks: [HANDLER] },
		]);
	});

	it("keeps the other keys of an existing harnessforce MCP server", () => {
		const text = `[mcp_servers.harnessforce]
url = "https://old.example.test/mcp"
startup_timeout_sec = 30
`;
		expect(merged(text).mcp_servers.harnessforce).toEqual({
			url: "https://hf.example.test/mcp",
			startup_timeout_sec: 30,
		});
	});

	it("writes both content switches, false when not asked", () => {
		expect(merged("").otel).toMatchObject({
			log_user_prompt: false,
			log_agent_responses: false,
		});
		expect(
			merged("", { logUserPrompt: true, logAgentResponses: true }).otel,
		).toMatchObject({ log_user_prompt: true, log_agent_responses: true });
	});

	it("overwrites an earlier value so a re-run can stop sending", () => {
		const { otel } = merged(
			"[otel]\nlog_user_prompt = true\nlog_agent_responses = true\n",
		);
		expect(otel).toMatchObject({
			log_user_prompt: false,
			log_agent_responses: false,
		});
	});

	it("does not set log_guardian_assessments", () => {
		const { otel } = merged("", { logUserPrompt: true });
		expect(otel.log_guardian_assessments).toBeUndefined();
	});

	it.each([
		["not TOML", "[otel"],
		["otel is not a table", 'otel = "x"\n'],
		["hooks is not a table", "hooks = 1\n"],
		["SessionStart is not an array", "[hooks]\nSessionStart = 1\n"],
		["mcp_servers is not a table", "mcp_servers = []\n"],
	])("refuses when the file is %s", (_name, text) => {
		expect(() => mergeCodexConfig(text, input).text).toThrow();
	});

	it("does not leak file content in the error", () => {
		const secret = "hf_ik_old_secret";
		let message = "";
		try {
			mergeCodexConfig(`token = "${secret}"\n[otel`, input).text;
		} catch (error) {
			message = String(error);
		}
		expect(message).not.toContain(secret);
	});
});

describe("reading and writing config.toml", () => {
	it("reads a missing file as empty", async () =>
		expect(
			await readCodexConfig(join(tempDir("hf-codex-"), "config.toml")),
		).toBe(""));

	it("writes the file with mode 0600 and creates the directory", async () => {
		const path = join(tempDir("hf-codex-"), "nested", "config.toml");
		await writeCodexConfig(path, "a = 1\n");
		expect(readFileSync(path, "utf8")).toBe("a = 1\n");
		if (process.platform !== "win32")
			expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("narrows the mode of an existing wider file to 0600", async () => {
		const path = join(tempDir("hf-codex-"), "config.toml");
		writeFileSync(path, "a = 1\n", { mode: 0o644 });
		await writeCodexConfig(path, "a = 2\n");
		if (process.platform !== "win32")
			expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("leaves no temporary file behind when the replacement fails", async () => {
		const dir = tempDir("hf-codex-");
		// renameの宛先がdirectoryだと置き換えに失敗する。
		mkdirSync(join(dir, "config.toml"));
		await expect(
			writeCodexConfig(join(dir, "config.toml"), "a = 1\n"),
		).rejects.toThrow();
		expect(readdirSync(dir)).toEqual(["config.toml"]);
	});
});

// correlation.md「Codex」: 固定の場所のcommandがあれば、hookのcommandの先頭をその絶対pathにする。
describe("hook commands from the fixed location", () => {
	const fixedInput = {
		...input,
		heads: { command: FIXED, commandWindows: "harnessforce.cmd" },
	};

	it("starts each hook command with the launcher path", () => {
		const config = parse(mergeCodexConfig("", fixedInput).text) as Config;
		expect(config.hooks.SessionStart[0].hooks[0].command).toBe(
			`${FIXED} hook session-start`,
		);
		expect(config.hooks.Stop[0].hooks[0].command).toBe(`${FIXED} hook stop`);
	});

	it("replaces the name form written by an earlier login instead of adding a second handler", () => {
		const earlier = mergeCodexConfig("", input).text;
		const config = parse(mergeCodexConfig(earlier, fixedInput).text) as Config;
		expect(config.hooks.SessionStart).toHaveLength(1);
		expect(config.hooks.SessionStart[0].hooks).toEqual([
			expect.objectContaining({ command: `${FIXED} hook session-start` }),
		]);
	});

	it("removes the launcher form on logout", () => {
		const text = mergeCodexConfig('model = "gpt-5"\n', {
			...fixedInput,
			headersHelper: `${FIXED} otel-headers --local`,
		}).text;
		const config = parse(withoutHarnessforce(text, input.isOurHead)) as Config;
		expect(config).toEqual({
			model: "gpt-5",
			otel: {},
			mcp_servers: {},
			hooks: {},
		});
	});
});

// correlation.md「harnessforce logout」: `headers_helper`は`harnessforce login`の書く形だけを消す。
describe("removing the headers helper on logout", () => {
	const helperOf = (helper: string) =>
		(
			parse(
				withoutHarnessforce(
					`[otel]\nheaders_helper = ${JSON.stringify(helper)}\n`,
					input.isOurHead,
				),
			) as Config
		).otel.headers_helper;

	it.each([
		HEADERS_HELPER,
		"harnessforce.cmd otel-headers --agent codex",
		`${FIXED} otel-headers --agent codex`,
	])("removes %s", (helper) => expect(helperOf(helper)).toBeUndefined());

	it.each([
		"/usr/local/bin/my-helper",
		"harnessforce otel-headers",
		"/opt/other/harnessforce otel-headers --agent codex",
	])("keeps %s", (helper) => expect(helperOf(helper)).toBe(helper));
});

// client-collection-control.md「loginが聞くこと、書くもの」: loginが書き換えてよい項目を除いた残りで、Harnessforceの値以外の変更を見つける。
describe("the configuration without Harnessforce's items", () => {
	const strip = (text: string) =>
		withoutHarnessforceCodex(parseCodexConfig(text), input);

	it("is the same before and after a login", () => {
		const before = `model = "gpt-5"

[otel]
environment = "prod"

[mcp_servers.other]
url = "https://other.example.test/mcp"

[[hooks.Stop]]
[[hooks.Stop.hooks]]
type = "command"
command = "my-stop-hook"
`;
		const after = mergeCodexConfig(before, input).text;
		expect(after).not.toBe(before);
		expect(strip(after)).toEqual(strip(before));
	});

	it("differs when another MCP server, a user hook, or another [otel] key changes", () => {
		const base = mergeCodexConfig('[otel]\nenvironment = "prod"\n', input).text;
		expect(strip(base.replace('"prod"', '"dev"'))).not.toEqual(strip(base));
		expect(
			strip(
				`${base}\n[mcp_servers.other]\nurl = "https://other.example.test/mcp"\n`,
			),
		).not.toEqual(strip(base));
	});

	// 本文の区分はlogsのexporterの設定である。利用者のcollectorへ向けたlogsでは、利用者の値として変えない。
	it("keeps the content settings of logs the user sends to another collector", () => {
		const mine = `[otel]
log_user_prompt = true
log_agent_responses = true

[otel.exporter.otlp-http]
endpoint = "http://collector.example.test:4318/v1/logs"
protocol = "binary"
`;
		const config = parse(mergeCodexConfig(mine, input).text) as Config;
		expect(config.otel.exporter["otlp-http"].endpoint).toBe(
			"http://collector.example.test:4318/v1/logs",
		);
		expect(config.otel.log_user_prompt).toBe(true);
		expect(config.otel.log_agent_responses).toBe(true);
		expect(
			strip(mine.replace("log_user_prompt = true", "log_user_prompt = false")),
		).not.toEqual(strip(mine));
	});
});
