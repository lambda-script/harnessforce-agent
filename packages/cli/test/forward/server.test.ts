import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import https from "node:https";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isKeyRejected } from "../../src/allow/copy.js";
import { writeSessionDecision } from "../../src/allow/records.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import { REPLACED_VALUE } from "../../src/forward/attributes.js";
import { checkHealth } from "../../src/forward/health.js";
import { type ForwardDeps, runForwarder } from "../../src/forward/server.js";
import { forwardPaths, prepareMaterial } from "../../src/forward/store.js";
import { createAuthority } from "../../src/forward/x509.js";
import { SELECTED } from "../support/allow.js";
import { fakeKeychain } from "../support/cli.js";
import {
	attr,
	attributesOf,
	bytes,
	fixed64,
	len,
	recordsOf,
	request,
	str,
	stringField,
} from "./otlp-fixture.js";

// client-collection-control.md「Codex」「転送口の起動」「二重起動の防止と終了」: `runForwarder`を、実際のTLSの受け口、
// 実際のfile、実際の記録の読み書きで動かし、上流（注入したfetch）へ届いたbyte列を確かめる結合test。

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

const WORKSPACE = "ws1";
const OTHER_WORKSPACE = "ws2";
const ORIGIN = "https://ingest.example.test";
const KEY = "KEY-ws1-0123456789";
const OTHER_KEY = "KEY-ws2-9876543210";
const SEND = "SESSION-send-0001";
const DENIED = "SESSION-denied-0002";
const UNDECIDED = "SESSION-undecided-0003";
const LATE = "SESSION-late-0004";

const EMAIL = "SENTINEL-EMAIL-4d1f@example.invalid";
const ACCOUNT = "SENTINEL-ACCOUNT-8c2e";
const CWD = "/SENTINEL-CWD-7a90/work";
const UNLISTED = "SENTINEL-UNLISTED-31bb";
const HOST = "SENTINEL-HOST-52de";
const ERROR_MESSAGE = "SENTINEL-ERROR-91af";
const PROMPT = "SENTINEL-PROMPT-c3d4";
const RESPONSE = "SENTINEL-RESPONSE-e5f6";
const ARGUMENTS = "SENTINEL-ARGUMENTS-0a1b";
const OUTPUT = "SENTINEL-OUTPUT-2c3d";
const NEVER_SENT = [EMAIL, ACCOUNT, CWD, UNLISTED, HOST, ERROR_MESSAGE];
const CONTENT = [PROMPT, RESPONSE, ARGUMENTS, OUTPUT];

const trace = (fill: number) => new Uint8Array(16).fill(fill);
const TRACE_SEND = trace(0x11);
const TRACE_DENIED = trace(0x22);
const TRACE_UNKNOWN = trace(0x33);

const resource = bytes(
	attr(1, "service.name", "codex_cli_rs"),
	attr(1, "host.name", HOST),
	attr(1, "user.email", EMAIL),
);
const scope = bytes(str(1, "codex_otel"), str(2, "0.172.0"));

const logRecord = (
	event: string,
	session: string | undefined,
	extra: Uint8Array[] = [],
	traceId?: Uint8Array,
) =>
	bytes(
		fixed64(1, 7),
		attr(6, "event.name", event),
		...(session === undefined ? [] : [attr(6, "conversation.id", session)]),
		...extra,
		...(traceId === undefined ? [] : [len(9, traceId)]),
	);

const span = (
	name: string,
	traceId: Uint8Array,
	session: string | undefined,
	extra: Uint8Array[] = [],
) =>
	bytes(
		len(1, traceId),
		len(
			2,
			Uint8Array.from({ length: 8 }, (_, index) => index + 1),
		),
		str(5, name),
		...(session === undefined ? [] : [attr(9, "conversation.id", session)]),
		...extra,
	);

const logs = (...records: Uint8Array[]) => request(resource, scope, records);

type Call = { url: URL; headers: Record<string, string>; body: Buffer };
type Source = { pid: number; startedAt: string };

type Boot = {
	agents?: string[];
	sendContent?: boolean;
	// `config.toml`の`[otel]`の`log_user_prompt`と`log_agent_responses`。
	codexContent?: boolean;
	platform?: NodeJS.Platform;
	idleMs?: number;
	pinnedOrigin?: string;
	upstreamStatus?: number;
	workspaces?: Record<string, { key: string; origin: string }>;
};

const homes: string[] = [];
const running: { stop: () => Promise<number> }[] = [];
const blockers: Server[] = [];

type Harness = Awaited<ReturnType<typeof boot>>;

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => resolve(port));
		});
	});
}

function writeConfig(
	home: string,
	port: number,
	{ agents = ["codex"], sendContent = false }: Boot,
) {
	mkdirSync(join(home, ".harnessforce"), { recursive: true });
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		JSON.stringify({
			format_version: 1,
			...SELECTED,
			agents,
			ingest_endpoint: `${ORIGIN}/`,
			forward_port: port,
			send_content: sendContent,
		}),
	);
}

async function boot(options: Boot = {}) {
	const home = mkdtempSync(join(tmpdir(), "hf-forward-home-"));
	homes.push(home);
	const port = await freePort();
	const platform = options.platform ?? "linux";
	writeConfig(home, port, options);
	if (options.codexContent !== undefined) {
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(
			join(home, ".codex", "config.toml"),
			`[otel]\nlog_user_prompt = ${options.codexContent}\nlog_agent_responses = ${options.codexContent}\n`,
		);
	}
	const clock = { ms: Date.now() };
	await prepareMaterial(home, { platform: "linux", env: {} }, clock.ms);
	const paths = forwardPaths(home);
	const caCert = readFileSync(paths.caCert, "utf8");
	const token = readFileSync(paths.token, "utf8").trim();

	const workspaces = options.workspaces ?? {
		[WORKSPACE]: { key: KEY, origin: options.pinnedOrigin ?? ORIGIN },
	};
	const items: Record<string, string> = {};
	for (const [id, { key, origin }] of Object.entries(workspaces)) {
		items[ingestKeyAccount(id)] = key;
		items[ingestOriginAccount(id)] = origin;
	}
	const calls: Call[] = [];
	const alive = new Map<number, string>();
	const state = { isUnsupported: false };
	const deps: ForwardDeps = {
		env: {},
		homeDir: home,
		defaultUrl: "https://app.example.test",
		platform,
		keychain: fakeKeychain({ items }).keychain,
		fetch: async (url, init) => {
			calls.push({
				url,
				headers: init.headers as Record<string, string>,
				body: init.body as Buffer,
			});
			return new Response(null, { status: options.upstreamStatus ?? 200 });
		},
		now: () => new Date(clock.ms),
		// 待ち時間は進めない。送信待ちの完了を待つ競争で、sleepが先に勝たないようにする。
		sleep: () => new Promise<void>(() => {}),
		readProcess: async (pid) => {
			const startedAt = alive.get(pid);
			return startedAt === undefined
				? undefined
				: { parentPid: 1, name: "codex", startedAt, commandLine: "codex" };
		},
		peerLookup: async () => undefined,
		isUnsupported: async () => state.isUnsupported,
		startedBy: "test-suite",
		idleMs: options.idleMs,
	};

	let exit: number | undefined;
	const done = runForwarder(deps).then((code) => {
		exit = code;
		return code;
	});

	const call = (
		path: string,
		{
			method = "GET",
			body,
			headers = {},
			ca = caCert,
			bearer = token,
		}: {
			method?: string;
			body?: Uint8Array;
			headers?: Record<string, string>;
			ca?: string | null;
			bearer?: string | null;
		} = {},
	) =>
		new Promise<{ status: number; text: string }>((resolve, reject) => {
			const outgoing = https.request(
				{
					host: "127.0.0.1",
					port,
					path,
					method,
					ca: ca ?? undefined,
					agent: false,
					headers: {
						...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
						...(body ? { "content-type": "application/x-protobuf" } : {}),
						...headers,
					},
				},
				(response) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.on("end", () =>
						resolve({
							status: response.statusCode ?? 0,
							text: Buffer.concat(chunks).toString("utf8"),
						}),
					);
				},
			);
			outgoing.on("error", reject);
			outgoing.end(body ? Buffer.from(body) : undefined);
		});

	const harness = {
		home,
		port,
		caCert,
		token,
		clock,
		calls,
		alive,
		state,
		deps,
		done,
		exitCode: () => exit,
		call,
		post: (path: string, body: Uint8Array) =>
			call(path, { method: "POST", body }),
		register: async (source: Source) => {
			alive.set(source.pid, source.startedAt);
			return call("/harnessforce/health", {
				headers: {
					"harnessforce-agent-process": `${source.pid}:${source.startedAt}`,
				},
			});
		},
		decide: (session: string, result: "send" | "excluded") =>
			writeSessionDecision(
				home,
				"codex",
				session,
				{
					result,
					workspaceId: WORKSPACE,
					project: {},
					repository: "github.com/example/repo",
				},
				clock.ms,
			),
		log: () => {
			try {
				return readFileSync(paths.log, "utf8");
			} catch {
				return "";
			}
		},
		// 終了の経路の1つ（この版のCLIが非対応）で止める。
		stop: async () => {
			if (exit !== undefined) return exit;
			state.isUnsupported = true;
			clock.ms += 61_000;
			return done;
		},
	};
	running.push(harness);
	await waitFor(async () => (await checkHealthOf(harness)).kind === "ok");
	return harness;
}

const checkHealthOf = (harness: {
	port: number;
	caCert: string;
	token: string;
}) =>
	checkHealth({
		port: harness.port,
		caCert: harness.caCert,
		token: harness.token,
		agentProcess: undefined,
	});

async function waitFor(
	condition: () => boolean | Promise<boolean>,
	timeoutMs = 8_000,
) {
	const limit = Date.now() + timeoutMs;
	while (Date.now() < limit) {
		if (await condition()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("the condition did not hold in time");
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const callsOf = (harness: Harness, signal: string) =>
	harness.calls.filter((item) => item.url.pathname === `/v1/${signal}`);

/** 上流が受けたlogsのrecordの属性。 */
const sentLogs = (harness: Harness) =>
	callsOf(harness, "logs").flatMap((item) =>
		recordsOf(item.body).map((record) => attributesOf(record, 6)),
	);

const sentSessions = (harness: Harness) =>
	sentLogs(harness).map(
		(attributes) =>
			attributes.find((item) => item.key === "conversation.id")?.value,
	);

const sentSpanNames = (harness: Harness) =>
	callsOf(harness, "traces").flatMap((item) =>
		recordsOf(item.body).map((record) => stringField(record, 5)),
	);

const everything = (harness: Harness) =>
	Buffer.concat(
		harness.calls.map((item) =>
			Buffer.concat([
				Buffer.from(JSON.stringify(item.headers)),
				Buffer.from(item.url.href),
				item.body,
			]),
		),
	);

afterEach(async () => {
	for (const harness of running.splice(0)) await harness.stop();
	for (const server of blockers.splice(0)) server.close();
	for (const home of homes.splice(0))
		rmSync(home, { recursive: true, force: true });
});

describe("runForwarder: health", () => {
	it("refuses a request without the token or with a wrong one, and answers the right one with the count of sources", async () => {
		const harness = await boot();

		const missing = await harness.call("/harnessforce/health", {
			bearer: null,
		});
		const wrong = await harness.call("/harnessforce/health", {
			bearer: `${harness.token}x`,
		});
		const accepted = await harness.call("/harnessforce/health");

		expect(missing.status).toBe(401);
		expect(wrong.status).toBe(401);
		expect(accepted.status).toBe(200);
		expect(JSON.parse(accepted.text)).toEqual({
			started_by: "test-suite",
			sources: 0,
		});
	});

	it("counts each Codex process named by the agent-process header once", async () => {
		const harness = await boot();

		const first = await harness.register({ pid: 4242, startedAt: "t-a" });
		await harness.register({ pid: 4343, startedAt: "t-b" });
		const again = await harness.register({ pid: 4242, startedAt: "t-a" });

		expect(JSON.parse(first.text).sources).toBe(1);
		expect(JSON.parse(again.text).sources).toBe(2);
	});

	it("does not answer a client that trusts another CA, and answers one that trusts the CA of the forwarder", async () => {
		const harness = await boot();
		const stranger = createAuthority(harness.clock.ms);

		await expect(
			harness.call("/harnessforce/health", { ca: stranger.cert }),
		).rejects.toThrow();
		await expect(
			harness.call("/harnessforce/health", { ca: null }),
		).rejects.toThrow();
		expect(
			await checkHealth({
				port: harness.port,
				caCert: stranger.cert,
				token: harness.token,
				agentProcess: undefined,
			}),
		).toEqual({ kind: "untrusted" });
		expect((await harness.call("/harnessforce/health")).status).toBe(200);
	});

	it("refuses an OTLP request without the token", async () => {
		const harness = await boot();

		const refused = await harness.call("/v1/logs", {
			method: "POST",
			body: logs(logRecord("codex.user_prompt", SEND)),
			bearer: null,
		});

		expect(refused.status).toBe(401);
	});
});

describe("runForwarder: sorting records by the verdict of the session", () => {
	it("sends only the records of the session the hook decided to send", async () => {
		const harness = await boot();
		await harness.decide(SEND, "send");
		await harness.decide(DENIED, "excluded");

		const answered = await harness.post(
			"/v1/logs",
			logs(
				logRecord("codex.user_prompt", DENIED, [attr(6, "model", "m-denied")]),
				logRecord("codex.user_prompt", UNDECIDED, [attr(6, "model", "m-none")]),
				logRecord("codex.user_prompt", SEND, [attr(6, "model", "m-send")]),
			),
		);

		expect(answered.status).toBe(200);
		await waitFor(() => harness.calls.length >= 1);
		await pause(300);
		expect(sentSessions(harness)).toEqual([SEND]);
		expect(everything(harness).includes("m-denied")).toBe(false);
		expect(everything(harness).includes("m-none")).toBe(false);
	});

	it("never sends a record whose session has no decision once the hold of 30 seconds ends, even if the hook records it later", async () => {
		const harness = await boot();
		await harness.decide(SEND, "send");
		await harness.post(
			"/v1/logs",
			logs(
				logRecord("codex.user_prompt", UNDECIDED, [attr(6, "model", "m-held")]),
			),
		);
		await pause(700);
		expect(harness.calls).toHaveLength(0);

		harness.clock.ms += 31_000;
		// 次の要求の振り分けが、保持の切れたrecordを捨てる。
		await harness.post("/v1/logs", logs(logRecord("codex.user_prompt", SEND)));
		await waitFor(() => harness.calls.length >= 1);
		await harness.decide(UNDECIDED, "send");
		await harness.post("/v1/logs", logs(logRecord("codex.user_prompt", SEND)));
		await waitFor(() => harness.calls.length >= 2);
		await pause(1_200);

		expect(sentSessions(harness)).toEqual([SEND, SEND]);
		expect(everything(harness).includes("m-held")).toBe(false);
	});

	it("sends a held record when the hook records its session within the 30 seconds", async () => {
		const harness = await boot();
		await harness.post(
			"/v1/logs",
			logs(logRecord("codex.user_prompt", LATE, [attr(6, "model", "m-late")])),
		);
		await pause(700);
		expect(harness.calls).toHaveLength(0);

		await harness.decide(LATE, "send");

		await waitFor(() => harness.calls.length >= 1);
		expect(sentSessions(harness)).toEqual([LATE]);
	});

	it("decides a span without conversation.id by the trace of a record that has one", async () => {
		const harness = await boot();
		await harness.decide(SEND, "send");
		await harness.decide(DENIED, "excluded");

		await harness.post(
			"/v1/logs",
			logs(
				logRecord("codex.user_prompt", SEND, [], TRACE_SEND),
				logRecord("codex.user_prompt", DENIED, [], TRACE_DENIED),
			),
		);
		await waitFor(() => harness.calls.length >= 1);
		await harness.post(
			"/v1/traces",
			request(resource, scope, [
				span("codex.sampling", TRACE_SEND, undefined),
				span("codex.compaction", TRACE_DENIED, undefined),
				span("session_task.turn", TRACE_UNKNOWN, undefined),
			]),
		);
		await waitFor(() => callsOf(harness, "traces").length >= 1);
		await pause(300);

		expect(sentSpanNames(harness)).toEqual(["codex.sampling"]);
		expect(sentSessions(harness)).toEqual([SEND]);
	});

	it("drops the held records of an undecided session when it exits, and sends nothing for them", async () => {
		const harness = await boot({ idleMs: 2_000 });
		await harness.post(
			"/v1/logs",
			logs(
				logRecord("codex.user_prompt", UNDECIDED, [attr(6, "model", "m-x")]),
			),
		);
		harness.clock.ms += 3_000;

		expect(await harness.done).toBe(0);

		expect(harness.calls).toHaveLength(0);
	}, 15_000);
});

describe("runForwarder: nothing sensitive leaves the machine", () => {
	const sensitiveEvents = () =>
		logs(
			logRecord("codex.user_prompt", SEND, [
				attr(6, "model", "m-kept"),
				attr(6, "prompt", PROMPT),
				attr(6, "user.email", EMAIL),
				attr(6, "cwd", CWD),
				attr(6, "unlisted.attribute", UNLISTED),
			]),
			logRecord("codex.agent_response", SEND, [
				attr(6, "response", RESPONSE),
				attr(6, "user.account_id", ACCOUNT),
			]),
			logRecord("codex.tool_result", SEND, [
				attr(6, "tool_name", "shell"),
				attr(6, "arguments", ARGUMENTS),
				attr(6, "output", OUTPUT),
				attr(6, "cwd", CWD),
			]),
			logRecord("codex.api_request", SEND, [
				attr(6, "error.message", ERROR_MESSAGE),
				attr(6, "user.email", EMAIL),
			]),
			logRecord("codex.unlisted_event", SEND, [
				attr(6, "user.account_id", ACCOUNT),
				attr(6, "prompt", UNLISTED),
			]),
		);

	const sensitiveSpans = () =>
		request(resource, scope, [
			span("codex.sampling", TRACE_SEND, SEND, [
				attr(9, "cwd", CWD),
				attr(9, "user.email", EMAIL),
				attr(9, "unlisted.attribute", UNLISTED),
			]),
			span("run_sampling_request", TRACE_SEND, SEND, [attr(9, "cwd", CWD)]),
		]);

	const sendAll = async (harness: Harness) => {
		await harness.decide(SEND, "send");
		await harness.post("/v1/logs", sensitiveEvents());
		await harness.post("/v1/traces", sensitiveSpans());
		await waitFor(
			() =>
				callsOf(harness, "logs").length >= 1 &&
				callsOf(harness, "traces").length >= 1,
		);
		await pause(300);
	};

	it("sends the kept metadata but none of the sensitive values or content from a metadata device", async () => {
		// 端末が本文を送らないと選べば、Codexの設定が本文を出す側でも送らない。
		const harness = await boot({ sendContent: false, codexContent: true });

		await sendAll(harness);

		const sent = everything(harness);
		expect(sentLogs(harness)).toHaveLength(4);
		expect(sent.includes("m-kept")).toBe(true);
		expect(sent.includes("shell")).toBe(true);
		for (const value of [...NEVER_SENT, ...CONTENT])
			expect(sent.includes(value), value).toBe(false);
		expect(sent.includes("codex.unlisted_event")).toBe(false);
		expect(sentSpanNames(harness)).toEqual(["codex.sampling"]);
	});

	it("sends the content attributes the list allows, and nothing else sensitive, from a team device", async () => {
		const harness = await boot({ sendContent: true, codexContent: true });

		await sendAll(harness);

		const sent = everything(harness);
		for (const value of CONTENT) expect(sent.includes(value), value).toBe(true);
		for (const value of NEVER_SENT)
			expect(sent.includes(value), value).toBe(false);
		expect(sent.includes(REPLACED_VALUE)).toBe(true);
		expect(sent.includes("codex.unlisted_event")).toBe(false);
	});

	it("keeps the content off when the Codex configuration does not log it, even if the device sends content", async () => {
		const harness = await boot({ sendContent: true, codexContent: false });

		await sendAll(harness);

		const sent = everything(harness);
		for (const value of [...NEVER_SENT, ...CONTENT])
			expect(sent.includes(value), value).toBe(false);
	});
});

describe("runForwarder: the content setting of the session's own CODEX_HOME", () => {
	const QUIET = "SESSION-quiet-home-0005";
	const LOUD = "SESSION-loud-home-0006";
	const QUIET_PROMPT = "SENTINEL-QUIET-PROMPT-71c0";
	const LOUD_PROMPT = "SENTINEL-LOUD-PROMPT-93e2";

	const writeCodexHome = (dir: string, logs: boolean) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "config.toml"),
			`[otel]\nlog_user_prompt = ${logs}\nlog_agent_responses = ${logs}\n`,
		);
	};

	const decideIn = (harness: Harness, session: string, codexHome?: string) =>
		writeSessionDecision(
			harness.home,
			"codex",
			session,
			{
				result: "send",
				workspaceId: WORKSPACE,
				project: {},
				repository: "github.com/example/repo",
			},
			harness.clock.ms,
			codexHome === undefined ? {} : { codexHome },
		);

	const prompts = () =>
		logs(
			logRecord("codex.user_prompt", QUIET, [attr(6, "prompt", QUIET_PROMPT)]),
			logRecord("codex.user_prompt", LOUD, [attr(6, "prompt", LOUD_PROMPT)]),
		);

	it("applies to each session the [otel] setting of the CODEX_HOME its hook recorded, not the one the forwarder started with", async () => {
		// 転送口を起動した`~/.codex`は本文を出さない。もう1つの`CODEX_HOME`は出す。
		const harness = await boot({ sendContent: true, codexContent: false });
		const loudHome = join(harness.home, "codex-loud");
		writeCodexHome(loudHome, true);
		await decideIn(harness, QUIET, join(harness.home, ".codex"));
		await decideIn(harness, LOUD, loudHome);

		await harness.post("/v1/logs", prompts());
		await waitFor(() => sentLogs(harness).length >= 2);

		const sent = everything(harness);
		expect(sent.includes(LOUD_PROMPT)).toBe(true);
		expect(sent.includes(QUIET_PROMPT)).toBe(false);
	});

	// client-collection-control.md「config directoryごとの設定」: `CODEX_HOME`のscopeは端末の本文の送信を狭める。
	it("sends no content and states send_content off for a CODEX_HOME whose scope turns content off", async () => {
		const harness = await boot({ sendContent: true, codexContent: true });
		const quietHome = join(harness.home, "codex-scoped");
		writeCodexHome(quietHome, true);
		const configPath = join(harness.home, ".harnessforce", "config.json");
		writeFileSync(
			configPath,
			JSON.stringify({
				...JSON.parse(readFileSync(configPath, "utf8")),
				scopes: { [quietHome]: { send_content: false } },
			}),
		);
		await decideIn(harness, QUIET, quietHome);
		await decideIn(harness, LOUD, join(harness.home, ".codex"));

		await harness.post("/v1/logs", prompts());
		await waitFor(() => sentLogs(harness).length >= 2);

		const sent = everything(harness);
		expect(sent.includes(LOUD_PROMPT)).toBe(true);
		expect(sent.includes(QUIET_PROMPT)).toBe(false);
		const headers = callsOf(harness, "logs").map(
			(call) => call.headers["Harnessforce-Send-Content"],
		);
		expect(headers.sort()).toEqual(["off", "on"]);
	});

	it("uses the CODEX_HOME of the forwarder for a session recorded without one", async () => {
		const harness = await boot({ sendContent: true, codexContent: true });
		const quietHome = join(harness.home, "codex-quiet");
		writeCodexHome(quietHome, false);
		await decideIn(harness, QUIET, quietHome);
		await decideIn(harness, LOUD);

		await harness.post("/v1/logs", prompts());
		await waitFor(() => sentLogs(harness).length >= 2);

		const sent = everything(harness);
		expect(sent.includes(LOUD_PROMPT)).toBe(true);
		expect(sent.includes(QUIET_PROMPT)).toBe(false);
	});
});

describe("runForwarder: the request to Harnessforce", () => {
	it.each([
		[true, "on"],
		[false, "off"],
	])(
		"sends the Workspace key as the only credential, pins the destination, and states send_content=%s as %s",
		async (sendContent, header) => {
			const harness = await boot({ sendContent });
			await harness.decide(SEND, "send");

			// Codexが付けるAuthorizationは転送口のtokenである。
			await harness.post(
				"/v1/logs",
				logs(logRecord("codex.user_prompt", SEND)),
			);
			await waitFor(() => harness.calls.length >= 1);

			const [sent] = harness.calls;
			const names = Object.keys(sent?.headers ?? {}).map((name) =>
				name.toLowerCase(),
			);
			expect(sent?.url.origin).toBe(ORIGIN);
			expect(sent?.url.pathname).toBe("/v1/logs");
			expect(sent?.headers.Authorization).toBe(`Bearer ${KEY}`);
			expect(names.filter((name) => name === "authorization")).toHaveLength(1);
			expect(sent?.headers["Harnessforce-Send-Content"]).toBe(header);
			expect(sent?.headers["Content-Type"]).toBe("application/x-protobuf");
			expect(everything(harness).includes(harness.token)).toBe(false);
		},
	);

	it("sends nothing for a Workspace whose pinned origin differs from the destination, and still sends the other Workspace", async () => {
		const harness = await boot({
			workspaces: {
				[WORKSPACE]: { key: KEY, origin: "https://evil.example.test" },
				[OTHER_WORKSPACE]: { key: OTHER_KEY, origin: ORIGIN },
			},
		});
		await harness.decide(SEND, "send");
		await writeSessionDecision(
			harness.home,
			"codex",
			LATE,
			{
				result: "send",
				workspaceId: OTHER_WORKSPACE,
				project: {},
				repository: "github.com/example/other",
			},
			harness.clock.ms,
		);

		await harness.post(
			"/v1/logs",
			logs(
				logRecord("codex.user_prompt", SEND),
				logRecord("codex.user_prompt", LATE),
			),
		);
		await waitFor(() => harness.calls.length >= 1);
		await pause(500);

		expect(harness.calls).toHaveLength(1);
		expect(harness.calls[0]?.headers.Authorization).toBe(`Bearer ${OTHER_KEY}`);
		expect(sentSessions(harness)).toEqual([LATE]);
	});
});

describe("runForwarder: a Workspace that refuses the key", () => {
	it("forgets the copy of the Workspace and sends nothing more after a 401", async () => {
		const harness = await boot({ upstreamStatus: 401 });
		await harness.decide(SEND, "send");

		await harness.post("/v1/logs", logs(logRecord("codex.user_prompt", SEND)));
		await waitFor(() => harness.calls.length >= 1);
		await pause(300);

		expect(await isKeyRejected(harness.home, WORKSPACE)).toBe(true);
	});
});

describe("runForwarder: a second start on the same port", () => {
	it("returns 0 without serving when the first forwarder answers its health", async () => {
		const first = await boot();

		const second = await runForwarder(first.deps);

		expect(second).toBe(0);
		expect(first.exitCode()).toBeUndefined();
		expect((await first.call("/harnessforce/health")).status).toBe(200);
	});

	it("returns 1 when another process holds the port and does not answer as the forwarder", async () => {
		const first = await boot();
		await first.stop();
		const blocker = createServer((socket) => socket.destroy());
		blockers.push(blocker);
		await new Promise<void>((resolve) =>
			blocker.listen(first.port, "127.0.0.1", resolve),
		);

		first.state.isUnsupported = false;
		const code = await runForwarder(first.deps);

		expect(code).toBe(1);
		expect(first.log()).toContain(
			`failed: port ${first.port} is used by another process`,
		);
	});
});

describe("runForwarder: exit when idle", () => {
	const SOURCE = { pid: 4242, startedAt: "t-a" };

	it("exits only after every registered source has ended and no request arrived for idleMs", async () => {
		const harness = await boot({ idleMs: 2_000 });
		await harness.register(SOURCE);
		harness.clock.ms += 3_000;

		await pause(2_300);
		expect(harness.exitCode()).toBeUndefined();

		harness.alive.delete(SOURCE.pid);
		expect(await harness.done).toBe(0);
		expect(harness.log()).toContain(
			"exiting: every Codex process ended and no request arrived",
		);
	}, 15_000);

	it("keeps running while a request arrived within idleMs, even when the source has ended", async () => {
		const harness = await boot({ idleMs: 2_000 });
		await harness.register(SOURCE);
		harness.alive.delete(SOURCE.pid);

		await harness.post("/v1/logs", logs(logRecord("codex.user_prompt", SEND)));
		harness.clock.ms += 1_000;
		await pause(2_300);

		expect(harness.exitCode()).toBeUndefined();
	}, 15_000);

	it("does not exit on a platform of win32 even when the sources ended and the time passed, and exits when Codex is no longer selected", async () => {
		const harness = await boot({ platform: "win32", idleMs: 2_000 });
		await harness.register(SOURCE);
		harness.alive.delete(SOURCE.pid);
		harness.clock.ms += 10_000;

		await pause(2_300);
		expect(harness.exitCode()).toBeUndefined();

		writeConfig(harness.home, harness.port, { agents: ["claude_code"] });
		harness.clock.ms += 61_000;
		expect(await harness.done).toBe(0);
		expect(harness.log()).toContain(
			"exiting: logged out, or Codex is no longer a selected agent",
		);
	}, 15_000);
});

describe("runForwarder: a device that is out of scope", () => {
	it.each([
		["Codex is not a selected agent", ["claude_code"]],
		["Codex is not a selected agent", []],
	])(
		"does not start and returns 1 with the reason in the log (%s)",
		async (reason, agents) => {
			const home = mkdtempSync(join(tmpdir(), "hf-forward-home-"));
			homes.push(home);
			const port = await freePort();
			writeConfig(home, port, { agents });
			await prepareMaterial(home, { platform: "linux", env: {} }, Date.now());
			let isFetched = false;
			const deps: ForwardDeps = {
				env: {},
				homeDir: home,
				defaultUrl: "https://app.example.test",
				platform: "linux",
				keychain: fakeKeychain().keychain,
				fetch: async () => {
					isFetched = true;
					return new Response(null, { status: 200 });
				},
				now: () => new Date(),
				sleep: () => new Promise<void>(() => {}),
				readProcess: async () => undefined,
				peerLookup: async () => undefined,
				isUnsupported: async () => false,
				startedBy: "test-suite",
			};

			const code = await runForwarder(deps);

			expect(code).toBe(1);
			expect(isFetched).toBe(false);
			expect(readFileSync(forwardPaths(home).log, "utf8")).toContain(
				`failed: ${reason}`,
			);
			await expect(
				checkHealth({
					port,
					caCert: readFileSync(forwardPaths(home).caCert, "utf8"),
					token: readFileSync(forwardPaths(home).token, "utf8").trim(),
					agentProcess: undefined,
				}),
			).resolves.toEqual({ kind: "absent" });
		},
	);
});
