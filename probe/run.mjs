import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	health,
	IS_WINDOWS,
	paths,
	readConfig,
	sleep,
	TOKEN_HEADER,
} from "./lib/common.mjs";
import { createCa, createServerCertificate } from "./lib/x509.mjs";

// 試作の転送口、helper、hookを、実物のCodex（認証は渡さず、modelは手元の代役）で場面ごとに動かし、合否を出力する。

const script = (name) => fileURLToPath(new URL(name, import.meta.url));
const CODEX_JS = process.env.CODEX_JS;
if (!CODEX_JS) throw new Error("CODEX_JS is not set");
const MARK = {
	prompt: "PROMPTMARK-K3",
	toolOutput: "TOOLOUT-QQ7",
	response: "ASSIST-ZZ9",
};
const only = process.env.PROBE_ONLY?.split(",");

const results = [];
function check(id, isOk, detail = "") {
	results.push({ id, ok: isOk, detail });
	console.log(`${isOk ? "PASS" : "FAIL"} ${id}${detail ? ` — ${detail}` : ""}`);
}
const info = (id, detail) => {
	results.push({ id, ok: null, detail });
	console.log(`INFO ${id} — ${detail}`);
};

const freePort = () =>
	new Promise((resolve) => {
		const server = net.createServer();
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});

// 下流の受け口（Harnessforceのingestの代わり）。
const sink = [];
const sinkServer = http.createServer((request, response) => {
	const chunks = [];
	request.on("data", (chunk) => chunks.push(chunk));
	request.on("end", () => {
		sink.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
		response.end("{}");
	});
});
await new Promise((resolve) => sinkServer.listen(0, "127.0.0.1", resolve));

// modelの代役（OpenAIのResponses API）。1回目はtoolの呼び出し、toolの結果を受けた後は応答の文を返す。
const model = { command: "", requests: 0, tools: new Set() };
const shellArgs = {
	exec_command: (cmd) => ({ cmd }),
	shell_command: (command) => ({ command }),
	shell: (cmd) => ({
		command: IS_WINDOWS
			? ["powershell.exe", "-NoProfile", "-Command", cmd]
			: ["bash", "-lc", cmd],
	}),
};
const modelServer = http.createServer((request, response) => {
	const chunks = [];
	request.on("data", (chunk) => chunks.push(chunk));
	request.on("end", () => {
		if (request.method !== "POST" || !request.url.startsWith("/v1/responses")) {
			response.writeHead(404).end("{}");
			return;
		}
		model.requests += 1;
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
		if (process.env.PROBE_DEBUG) console.log("model request", JSON.stringify({...body, input: undefined}).slice(0, 1500));
		for (const tool of body.tools ?? [])
			model.tools.add(tool.name ?? tool.type);
		const hasOutput = (body.input ?? []).some(
			(item) => item.type === "function_call_output",
		);
		const tool = Object.keys(shellArgs).find((name) => model.tools.has(name));
		const item =
			tool && !hasOutput && model.command
				? {
						type: "function_call",
						id: "fc_probe_1",
						call_id: "call_probe_1",
						name: tool,
						arguments: JSON.stringify(shellArgs[tool](model.command)),
					}
				: {
						type: "message",
						id: "msg_probe_1",
						role: "assistant",
						content: [{ type: "output_text", text: MARK.response }],
					};
		const events = [
			[
				"response.created",
				{ type: "response.created", response: { id: "resp_probe" } },
			],
			[
				"response.output_item.done",
				{ type: "response.output_item.done", output_index: 0, item },
			],
			[
				"response.completed",
				{
					type: "response.completed",
					response: {
						id: "resp_probe",
						usage: {
							input_tokens: 10,
							input_tokens_details: null,
							output_tokens: 10,
							output_tokens_details: null,
							total_tokens: 20,
						},
					},
				},
			],
		];
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(
			events
				.map(
					([event, data]) =>
						`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
				)
				.join(""),
		);
	});
});
await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));

// 端末: 一時のhome、`CODEX_HOME`、許可したrepositoryと許可していないrepositoryのdirectory。
const root = realpathSync(
	mkdtempSync(join(process.env.PROBE_TMP ?? tmpdir(), "hfp-")),
);
const home = join(root, "home");
const codexHome = join(home, ".codex");
const stateDir = join(home, ".harnessforce", "forward");
const allowed = join(root, "allowed");
const other = join(root, "other");
for (const dir of [home, allowed, other]) mkdirSync(dir, { recursive: true });
writeFileSync(
	join(root, "echo.mjs"),
	`console.log(${JSON.stringify(MARK.toolOutput)});\n`,
);
const echoCommand = `node ${join(root, "echo.mjs")}`;
const p = paths(stateDir);
const port = await freePort();
const env = {
	...process.env,
	HOME: home,
	USERPROFILE: home,
	CODEX_HOME: codexHome,
	PROBE_MODEL_KEY: "probe-stub",
};
delete env.OPENAI_API_KEY;

const run = (file, args, options = {}) =>
	new Promise((resolve) => {
		const started = Date.now();
		const child = spawn(file, args, {
			cwd: options.cwd ?? allowed,
			env: options.env ?? env,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
			windowsVerbatimArguments: options.windowsVerbatim === true,
		});
		const timer = setTimeout(
			() => child.kill("SIGKILL"),
			options.timeoutMs ?? 150_000,
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		options.onSpawn?.(child);
		// 終了の後、stdoutとstderrのpipeが閉じるのを5秒まで待つ。子孫がpipeを握り続けると閉じない。
		let hasClosed = false;
		child.on("close", () => {
			hasClosed = true;
		});
		child.on("exit", async (code) => {
			clearTimeout(timer);
			const ms = Date.now() - started;
			for (let i = 0; i < 50 && !hasClosed; i += 1) await sleep(100);
			resolve({ code, stdout, stderr, ms, pipesClosed: hasClosed });
		});
	});

function login(extra = []) {
	execFileSync(
		process.execPath,
		[
			script("login.mjs"),
			stateDir,
			"--codex-home",
			codexHome,
			"--port",
			String(port),
			"--sink",
			`http://127.0.0.1:${sinkServer.address().port}`,
			"--allowed",
			allowed,
			"--model-url",
			`http://127.0.0.1:${modelServer.address().port}`,
			...(process.env.PROBE_LAUNCH_MODE
				? ["--launch-mode", process.env.PROBE_LAUNCH_MODE]
				: []),
			...extra,
		],
		{ env, stdio: "inherit" },
	);
}

const codexArgs = (extra = []) => [
	CODEX_JS,
	"exec",
	"--skip-git-repo-check",
	"--dangerously-bypass-hook-trust",
	"--dangerously-bypass-approvals-and-sandbox",
	// 既定のmodelでは、代役への要求にtoolの一覧が入らず、toolが動かない。
	"-m",
	"gpt-5.1-codex",
	"-c",
	'model_provider="probe"',
	"-c",
	'model_providers.probe.name="probe"',
	"-c",
	`model_providers.probe.base_url="http://127.0.0.1:${modelServer.address().port}/v1"`,
	"-c",
	'model_providers.probe.wire_api="responses"',
	"-c",
	'model_providers.probe.env_key="PROBE_MODEL_KEY"',
	...extra,
	`${MARK.prompt} run the tool`,
];
async function codexExec(options = {}) {
	model.command = options.command ?? echoCommand;
	const result = await run(
		options.file ?? process.execPath,
		options.args ?? codexArgs(),
		options,
	);
	result.finished = `${result.stdout}${result.stderr}`.includes(MARK.response);
	return result;
}

const forwarderPid = () => {
	try {
		return Number(readFileSync(p.pid, "utf8"));
	} catch {
		return undefined;
	}
};
const pidAlive = (pid) => {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const isUp = async () => (await health(stateDir, undefined)).kind === "ok";
async function stopForwarder() {
	const pid = forwarderPid();
	if (pidAlive(pid)) process.kill(pid, "SIGKILL");
	for (
		let i = 0;
		i < 100 && (await health(stateDir, undefined, 300)).kind !== "absent";
		i += 1
	)
		await sleep(100);
	rmSync(p.pid, { force: true });
}
async function startForwarder() {
	spawn(process.execPath, [script("forward.mjs"), stateDir, "runner"], {
		detached: true,
		stdio: "ignore",
		windowsHide: true,
	}).unref();
	for (let i = 0; i < 100 && !(await isUp()); i += 1) await sleep(100);
}
const received = () =>
	existsSync(p.received)
		? readFileSync(p.received, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line))
		: [];
const sessions = () =>
	existsSync(p.sessions)
		? readdirSync(p.sessions).map((name) => ({
				id: name.replace(/\.json$/, ""),
				...JSON.parse(readFileSync(join(p.sessions, name), "utf8")),
			}))
		: [];
const forwardLog = () => (existsSync(p.log) ? readFileSync(p.log, "utf8") : "");
function reset() {
	sink.length = 0;
	rmSync(p.received, { force: true });
	rmSync(p.sessions, { recursive: true, force: true });
	rmSync(p.log, { force: true });
}
// 転送口が保持中のrecordを決め終えるまで待つ。
const settle = () => sleep(2_500);
const names = (signal, items = sink) =>
	items
		.filter((item) => item.signal === signal)
		.map((item) => item.name)
		.sort();
const countBy = (list) => {
	const counts = {};
	for (const item of list) counts[item] = (counts[item] ?? 0) + 1;
	return counts;
};
const dump = (label, text) => console.log(`--- ${label}\n${text}\n---`);

const scenes = {};
const scene = (name, body) => {
	scenes[name] = body;
};
const launchMode = () => readConfig(stateDir).launchMode;

// 転送口が動いている状態の`codex exec`（比べる基準）。
let warmLogs = [];
scene("exec-warm", async () => {
	await stopForwarder();
	reset();
	await startForwarder();
	const result = await codexExec();
	await settle();
	check(
		"exec-warm.finished",
		result.finished,
		`exit ${result.code}, ${result.ms} ms, tools ${[...model.tools].join(",")}`,
	);
	if (!result.finished)
		dump("codex output", `${result.stdout}\n${result.stderr}`.slice(-3000));
	warmLogs = names("logs");
	const text = JSON.stringify(sink);
	check(
		"exec-warm.logs-arrived",
		warmLogs.includes("codex.user_prompt") &&
			warmLogs.includes("codex.tool_result"),
		JSON.stringify(countBy(warmLogs)),
	);
	check(
		"exec-warm.traces-arrived",
		names("traces").length > 0,
		`${names("traces").length} spans`,
	);
	const metrics = sink.filter((item) => item.signal === "metrics");
	check(
		"exec-warm.metrics-routed-by-peer",
		metrics.length > 0 && metrics.every((item) => item.by === "peer"),
		`${metrics.length} metrics`,
	);
	check(
		"exec-warm.no-identifiers",
		!/user\.email|user\.account_id|"cwd"/.test(text),
	);
	check(
		"exec-warm.no-content-markers",
		!Object.values(MARK).some((mark) => text.includes(mark)),
	);
	const [session] = sessions();
	const peers = [...new Set(received().map((item) => item.peer))];
	check(
		"exec-warm.peer-process-is-agent",
		session?.agent?.pid !== undefined &&
			peers.length === 1 &&
			peers[0] === session.agent.pid,
		`peers ${JSON.stringify(peers)}, hook agent ${session?.agent?.pid} via ${session?.agent?.chain?.join(" <- ")}`,
	);
	info(
		"exec-warm.peer-lookup",
		forwardLog()
			.split("\n")
			.filter((line) => line.includes("peer of port"))
			.map((line) => line.replace(/^.*peer of/, "peer of"))
			.join("; "),
	);
});

// 転送口が止まった状態からの`codex exec`。helper（Windowsはhook）が起動し、起動の直後のrecordを失わないこと。
scene("exec-cold", async () => {
	await stopForwarder();
	reset();
	const result = await codexExec();
	await settle();
	const pid = forwarderPid();
	check(
		"exec-cold.finished",
		result.finished,
		`exit ${result.code}, ${result.ms} ms`,
	);
	if (!result.finished)
		dump("codex output", `${result.stdout}\n${result.stderr}`.slice(-3000));
	check(
		"exec-cold.forwarder-survives-the-launcher",
		pidAlive(pid) && (await isUp()),
		`forwarder ${pid}, launched: ${forwardLog()
			.split("\n")
			.filter((line) => /started the forwarder|listening/.test(line))
			.join(" | ")}`,
	);
	const cold = names("logs");
	const missing = Object.entries(countBy(warmLogs)).filter(
		([name, count]) => (countBy(cold)[name] ?? 0) < count,
	);
	check(
		"exec-cold.no-record-lost",
		warmLogs.length > 0 && missing.length === 0,
		`cold ${cold.length} logs, warm ${warmLogs.length}; missing ${JSON.stringify(missing)}`,
	);
	check(
		"exec-cold.startup-records",
		cold.includes("codex.conversation_starts"),
		JSON.stringify(countBy(cold)),
	);
	info(
		"exec-cold.helper-log",
		forwardLog()
			.split("\n")
			.filter((line) => line.includes("helper["))
			.join(" | "),
	);
	await sleep(3_000);
	check("exec-cold.forwarder-still-alive-after-3s", pidAlive(pid));
	check(
		"exec-cold.pipes-of-codex-close",
		result.pipesClosed,
		"the stdout and stderr of Codex reach their end while the forwarder lives",
	);
	if (!IS_WINDOWS) return;
	// 比べる: Node.jsのspawnで直接起動した転送口は、Codexのpipeを握り続けるか。
	await stopForwarder();
	reset();
	writeFileSync(join(stateDir, "direct-spawn"), "");
	const direct = await codexExec();
	rmSync(join(stateDir, "direct-spawn"));
	info(
		"exec-cold.direct-spawn",
		`with a forwarder spawned directly by the hook: codex finished ${direct.finished}, pipes closed ${direct.pipesClosed}, forwarder alive ${pidAlive(forwarderPid())}`,
	);
});

// 許可したrepositoryと許可していないrepositoryのsessionを同時に動かす。
scene("exec-two-sessions", async () => {
	reset();
	if (!(await isUp())) await startForwarder();
	const [first, second] = await Promise.all([
		codexExec(),
		codexExec({ cwd: other }),
	]);
	await settle();
	check("two.finished", first.finished && second.finished);
	const recorded = sessions();
	const sent = recorded.find((session) => session.decision === "send");
	const refused = recorded.find((session) => session.decision !== "send");
	check(
		"two.decisions-recorded",
		Boolean(sent && refused),
		JSON.stringify(
			recorded.map((session) => [session.decision, session.agent?.pid]),
		),
	);
	const sinkSessions = countBy(sink.map((item) => item.session));
	check(
		"two.only-the-allowed-session-is-sent",
		Object.keys(sinkSessions).length === 1 && sinkSessions[sent?.id] > 0,
		JSON.stringify(sinkSessions),
	);
	const outcomes = countBy(
		received().map(
			(item) =>
				`${item.session === refused?.id ? "refused" : item.session === sent?.id ? "allowed" : "none"}:${item.outcome}`,
		),
	);
	check(
		"two.refused-records-are-dropped",
		(outcomes["refused:dropped_not_allowed"] ?? 0) > 0 &&
			!outcomes["refused:sent"],
		JSON.stringify(outcomes),
	);
	check(
		"two.no-other-path",
		!JSON.stringify(sink)
			.toLowerCase()
			.includes(other.toLowerCase().replaceAll("\\", "\\\\")),
	);
});

// 同時に起動しても転送口は1つ。
scene("double-start", async () => {
	await stopForwarder();
	reset();
	const launcher =
		launchMode() === "hook"
			? () =>
					new Promise((resolve) => {
						const child = spawn(
							process.execPath,
							[script("hook.mjs"), stateDir, "Stop"],
							{ env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
						);
						child.stdin.end("{}");
						child.on("close", resolve);
					})
			: () => run(process.execPath, [script("helper.mjs"), stateDir]);
	await Promise.all([launcher(), launcher(), launcher(), launcher()]);
	for (let i = 0; i < 150 && !(await isUp()); i += 1) await sleep(100);
	await sleep(1_000);
	const listening = forwardLog()
		.split("\n")
		.filter((line) => line.includes("listening on")).length;
	const started = forwardLog()
		.split("\n")
		.filter((line) => line.includes("started the forwarder")).length;
	check(
		"double-start.one-forwarder",
		listening === 1 && (await isUp()),
		`${started} launches, ${listening} listening`,
	);
});

// helperとhookのstdoutとpipe: 転送口を起動しても、stdoutに余計な出力が無く、pipeがすぐ閉じること。
scene("launcher-stdio", async () => {
	await stopForwarder();
	reset();
	if (launchMode() === "hook") {
		const result = await new Promise((resolve) => {
			const started = Date.now();
			const child = spawn(
				process.execPath,
				[script("hook.mjs"), stateDir, "SessionStart"],
				{ env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
			);
			let out = "";
			child.stdout.on("data", (chunk) => {
				out += chunk;
			});
			child.stderr.on("data", (chunk) => {
				out += chunk;
			});
			child.stdin.end(
				JSON.stringify({ session_id: "stdio-probe", cwd: allowed }),
			);
			child.on("close", (code) =>
				resolve({ code, out, ms: Date.now() - started }),
			);
		});
		for (let i = 0; i < 150 && !(await isUp()); i += 1) await sleep(100);
		check(
			"launcher-stdio.hook-writes-nothing-and-ends",
			result.out === "" &&
				result.code === 0 &&
				result.ms < 8_000 &&
				(await isUp()),
			`exit ${result.code}, ${result.ms} ms, output ${JSON.stringify(result.out)}`,
		);
	} else {
		const result = await run(process.execPath, [
			script("helper.mjs"),
			stateDir,
		]);
		const token = readFileSync(p.token, "utf8").trim();
		check(
			"launcher-stdio.helper-prints-only-the-header-and-ends",
			result.stdout.trim() === JSON.stringify({ [TOKEN_HEADER]: token }) &&
				result.code === 0 &&
				result.ms < 8_000 &&
				(await isUp()),
			`exit ${result.code}, ${result.ms} ms`,
		);
	}
});

// CAの固定: 受け口の番号を先に取った偽の受け口（平文と、CAの違うTLS）へ1件も送らない。
scene("tls-pinning", async () => {
	for (const kind of ["plain", "other-ca"]) {
		await stopForwarder();
		reset();
		let requests = 0;
		let connections = 0;
		let fake;
		if (kind === "plain") {
			fake = http.createServer((request, response) => {
				requests += 1;
				response.end("{}");
			});
		} else {
			const ca = createCa("Another CA");
			const server = createServerCertificate(ca);
			fake = https.createServer(
				{ key: server.key, cert: server.cert },
				(request, response) => {
					requests += 1;
					response.end("{}");
				},
			);
		}
		fake.on("connection", () => {
			connections += 1;
		});
		fake.on("clientError", () => {});
		fake.on("tlsClientError", () => {});
		await new Promise((resolve) => fake.listen(port, "127.0.0.1", resolve));
		// helperが健全性の確かめで失敗する場合と、tokenを返してCodexが送ろうとする場合の両方。
		const refusing =
			launchMode() === "helper"
				? await run(process.execPath, [script("helper.mjs"), stateDir])
				: undefined;
		writeFileSync(join(stateDir, "always-token"), "");
		writeFileSync(join(stateDir, "no-hook-spawn"), "");
		const result = await codexExec();
		rmSync(join(stateDir, "always-token"));
		rmSync(join(stateDir, "no-hook-spawn"));
		await new Promise((resolve) => {
			fake.closeAllConnections();
			fake.close(resolve);
		});
		check(
			`tls-pinning.${kind}.codex-sends-nothing`,
			result.finished && requests === 0 && connections > 0,
			`${connections} connections, ${requests} requests, codex ${result.ms} ms`,
		);
		if (refusing)
			check(
				`tls-pinning.${kind}.helper-fails`,
				refusing.code === 1 && refusing.stdout === "",
				`exit ${refusing.code}`,
			);
	}
});

// 置き場所の権限。
scene("permissions", async () => {
	if (IS_WINDOWS) {
		const acl = execFileSync("icacls", [stateDir], { encoding: "utf8" });
		const tokenAcl = execFileSync("icacls", [p.token], { encoding: "utf8" });
		// `<path> <account>:(<rights>)`の行と、続きの`<account>:(<rights>)`の行から、accountを取り出す。
		const entries = (text) =>
			[...text.matchAll(/([^\s\\]+\\[^\s\\:]+|[A-Z ]+\\[^:]+):\(/g)].map(
				(match) => match[1].trim(),
			);
		const user =
			`${process.env.USERDOMAIN}\\${process.env.USERNAME}`.toLowerCase();
		const accounts = [...entries(acl), ...entries(tokenAcl)];
		check(
			"permissions.only-the-user",
			accounts.length >= 2 && accounts.every((account) => account.toLowerCase() === user),
			`${acl.trim().replace(/\r?\n/g, " ; ")} | ${tokenAcl.trim().replace(/\r?\n/g, " ; ")}`,
		);
	} else {
		const modes = [stateDir, p.token, p.caKey, p.key].map((path) =>
			(statSync(path).mode & 0o777).toString(8),
		);
		check(
			"permissions.modes",
			modes.join(",") === "700,600,600,600",
			modes.join(","),
		);
	}
});

// LinuxとmacOS: 登録した接続元が終わり、要求が無くなると終了する。接続元が生きている間は終了しない。
scene("idle-exit", async () => {
	if (launchMode() !== "helper") return;
	await stopForwarder();
	reset();
	const config = readConfig(stateDir);
	writeFileSync(p.config, JSON.stringify({ ...config, idleMs: 3_000 }));
	const result = await codexExec();
	const pid = forwarderPid();
	await sleep(1_000);
	const aliveSoon = pidAlive(pid);
	await sleep(6_000);
	check(
		"idle-exit.exits-after-sources-end",
		result.finished && aliveSoon && !pidAlive(pid),
		forwardLog()
			.split("\n")
			.filter((line) => line.includes("exiting"))
			.join(""),
	);
	// 接続元が生きている間: helperを、長く生きる親から呼ぶ。
	const holder = spawn(
		process.execPath,
		[
			"-e",
			`require("node:child_process").execFileSync(process.execPath, [${JSON.stringify(script("helper.mjs"))}, ${JSON.stringify(stateDir)}]); setTimeout(() => {}, 12000)`,
		],
		{ env, stdio: "ignore" },
	);
	for (let i = 0; i < 150 && !(await isUp()); i += 1) await sleep(100);
	const held = forwarderPid();
	await sleep(7_000);
	const aliveWhileSource = pidAlive(held);
	holder.kill("SIGKILL");
	await sleep(6_000);
	check(
		"idle-exit.stays-while-a-source-lives",
		aliveWhileSource && !pidAlive(held),
		`alive while the source lived: ${aliveWhileSource}`,
	);
	writeFileSync(p.config, JSON.stringify(config));
});

// Windows: helperは転送口を起動せず、8秒の内にtokenを返して0で終わる。
scene("helper-waits", async () => {
	if (launchMode() !== "hook") return;
	await stopForwarder();
	reset();
	const result = await run(process.execPath, [script("helper.mjs"), stateDir]);
	const token = readFileSync(p.token, "utf8").trim();
	check(
		"helper-waits.returns-the-token-within-8s",
		result.code === 0 &&
			result.stdout.includes(token) &&
			result.ms < 8_500 &&
			result.ms > 5_000 &&
			!(await isUp()),
		`exit ${result.code}, ${result.ms} ms`,
	);
});

// Windows: hookがtimeoutすると転送口も止まり、次のhookが起動し直す。
scene("hook-timeout", async () => {
	if (launchMode() !== "hook") return;
	await stopForwarder();
	reset();
	login(["--hook-timeout", "7"]);
	// loginが起動した転送口が上がるのを待ってから止め、hookに起動させる。
	for (let i = 0; i < 100 && !(await isUp()); i += 1) await sleep(100);
	await stopForwarder();
	reset();
	writeFileSync(join(stateDir, "hook-sleep-ms"), "20000");
	const result = await codexExec();
	await settle();
	const lines = forwardLog().split("\n");
	const listening = lines
		.filter((line) => line.includes("] listening on"))
		.map((line) => Number(/forward\[(\d+)\]/.exec(line)?.[1]));
	const first = listening[0];
	dump(
		"forward.log of hook-timeout",
		lines
			.filter((line) => !line.includes("peer of port"))
			.join("\n")
			.slice(0, 3000),
	);
	dump("codex output of hook-timeout", `${result.stdout}\n${result.stderr}`.slice(-2500));
	check(
		"hook-timeout.forwarder-of-the-timed-out-hook-ends",
		result.finished && first !== undefined && !pidAlive(first),
		`forwarders ${JSON.stringify(listening)}; the first, started by the SessionStart hook that ran into the timeout, is alive: ${pidAlive(first)}`,
	);
	const hookTimes = lines
		.filter((line) => line.includes("started the forwarder"))
		.map((line) => /hook:\w+\[\d+\].*\(\+\d+ ms\)/.exec(line)?.[0]);
	info("hook-timeout.launch-cost", hookTimes.join(" | "));
	info(
		"hook-timeout.later-hooks-of-the-same-run",
		`forwarders launched in the run of the timed-out hook: ${JSON.stringify(listening)}; hooks that logged: ${[...new Set(lines.map((line) => /hook:(\w+)\[/.exec(line)?.[1]).filter(Boolean))].join(",")}`,
	);
	// 次のCodexのhookが起動し直し、recordが届くこと。
	sink.length = 0;
	const next = await codexExec();
	await settle();
	const restarted = forwarderPid();
	check(
		"hook-timeout.next-hook-restarts",
		next.finished && restarted !== first && pidAlive(restarted) && (await isUp()),
		`forwarder ${restarted} after ${first}`,
	);
	check(
		"hook-timeout.next-run-sends",
		names("logs").includes("codex.user_prompt") &&
			names("logs").includes("codex.conversation_starts"),
		JSON.stringify(countBy(names("logs"))),
	);
	login();
	for (let i = 0; i < 100 && !(await isUp()); i += 1) await sleep(100);
});

// Windows: Codexのtoolとして実行したloginが起動した転送口が、toolの終わりで止まらないこと。
scene("login-as-tool", async () => {
	if (launchMode() !== "hook") return;
	for (const sandbox of ["bypass", "workspace-write", "windows-sandbox", "read-only"]) {
		await stopForwarder();
		reset();
		writeFileSync(join(stateDir, "no-hook-spawn"), "");
		const args =
			sandbox === "bypass"
				? codexArgs()
				: [
						...codexArgs().filter(
							(arg) => arg !== "--dangerously-bypass-approvals-and-sandbox",
						),
						"--sandbox",
						sandbox === "windows-sandbox" ? "workspace-write" : sandbox,
						...(sandbox === "windows-sandbox"
							? ["-c", 'windows.sandbox="unelevated"']
							: []),
					];
		const result = await codexExec({
			command: `node ${script("login.mjs")} ${stateDir} --spawn-only`,
			args,
		});
		rmSync(join(stateDir, "no-hook-spawn"));
		for (let i = 0; i < 50 && !(await isUp()); i += 1) await sleep(100);
		const launched = forwardLog().includes("login[");
		const pid = forwarderPid();
		await sleep(3_000);
		const text = `launched by login: ${launched}, forwarder ${pid} alive ${pidAlive(pid)}, exit ${result.code}`;
		// sandboxがloginの実行そのものを拒んだ場合は、転送口の生き残りを確かめられない。
		if (!launched) {
			info(
				`login-as-tool.${sandbox}.not-run`,
				`Codex or its sandbox did not let the tool run login; ${text}`,
			);
			dump("codex output", `${result.stdout}\n${result.stderr}`.slice(-1500));
			continue;
		}
		check(
			`login-as-tool.${sandbox}.forwarder-survives-the-tool`,
			result.finished && pidAlive(pid) && (await isUp()),
			text,
		);
	}
});

// Windows: Codexが外側のjob objectに入っている場合。jobの終わりで転送口が止まるか、次のhookが起動し直すか。
scene("outer-job", async () => {
	if (!IS_WINDOWS) return;
	for (const flags of ["kill-on-close", "kill-on-close,breakaway-ok"]) {
		await stopForwarder();
		reset();
		const result = await codexExec({
			file: "python",
			args: [script("win/jobrun.py"), flags, process.execPath, ...codexArgs()],
		});
		const pid = forwarderPid();
		await sleep(2_000);
		const alive = pidAlive(pid);
		info(
			`outer-job.${flags}.forwarder-after-the-job-ends`,
			`codex finished ${result.finished}, forwarder ${pid} ${alive ? "is alive" : "ended with the job"}; ${result.stderr
				.split(/\r?\n/)
				.filter((line) => line.startsWith("jobrun"))
				.join(" | ")}`,
		);
		reset();
		const next = await codexExec();
		await settle();
		const logs = names("logs");
		check(
			`outer-job.${flags}.next-codex-restarts-and-sends`,
			next.finished &&
				(await isUp()) &&
				logs.includes("codex.user_prompt") &&
				logs.includes("codex.tool_result"),
			JSON.stringify(countBy(logs)),
		);
	}
});

// Windows: 排他のbind。Node.jsの既定のlistenの番号を、`SO_REUSEADDR`を付けた他のprocessが取れないこと。
scene("exclusive-bind", async () => {
	if (!IS_WINDOWS) return;
	if (!(await isUp())) await startForwarder();
	const result = await run("python", [script("win/bind.py"), String(port)]);
	check(
		"exclusive-bind.others-cannot-take-the-port",
		result.stdout.includes("reuseaddr=refused") &&
			result.stdout.includes("plain=refused"),
		result.stdout.trim().replace(/\r?\n/g, "; "),
	);
});

// 起動の口: shellを変えても、helperとhookが同じに働くこと。
scene("launch-surfaces", async () => {
	const shells = IS_WINDOWS
		? [
				["cmd.exe", ["/d", "/s", "/c"]],
				["powershell.exe", ["-NoProfile", "-Command"]],
				["pwsh.exe", ["-NoProfile", "-Command"]],
			]
		: [
				["/bin/bash", ["-c"]],
				["/bin/zsh", ["-c"]],
				["/bin/sh", ["-c"]],
			];
	for (const [shell, flags] of shells) {
		if (!IS_WINDOWS && !existsSync(shell)) continue;
		await stopForwarder();
		reset();
		const quoted = [process.execPath, ...codexArgs()].map((arg) =>
			shell === "cmd.exe" ? `"${arg.replaceAll('"', '\\"')}"` : `'${arg}'`,
		);
		const line =
			shell === "cmd.exe"
				? quoted.join(" ")
				: `${shell.includes("p") && IS_WINDOWS ? "& " : ""}${quoted.join(" ")}`;
		const isCmd = shell === "cmd.exe";
		const result = await codexExec({
			file: shell,
			args: isCmd ? ["/d", "/s", "/c", `"${line}"`] : [...flags, line],
			windowsVerbatim: isCmd,
		});
		await settle();
		const logs = names("logs");
		check(
			`launch-surfaces.${shell.replace(/^.*\//, "")}`,
			result.finished &&
				logs.includes("codex.user_prompt") &&
				logs.includes("codex.conversation_starts"),
			`exit ${result.code}, ${logs.length} logs, agent chain ${sessions()[0]?.agent?.chain?.join(" <- ")}`,
		);
		if (!result.finished)
			dump("codex output", `${result.stdout}\n${result.stderr}`.slice(-2000));
	}
});

// 対話のTUI。転送口が止まった状態から起動し、promptを1回送る。端末を閉じた後に転送口が残るかも見る。
scene("tui", async () => {
	await stopForwarder();
	reset();
	model.command = echoCommand;
	const tui = [
		process.execPath,
		CODEX_JS,
		"--dangerously-bypass-hook-trust",
		"--dangerously-bypass-approvals-and-sandbox",
	];
	const prompt = `${MARK.prompt} run the tool`;
	let answered = false;
	let detail = "";
	if (IS_WINDOWS) {
		const result = await run(
			"python",
			[script("win/tui.py"), allowed, prompt, MARK.response, ...tui],
			{ timeoutMs: 200_000 },
		);
		answered = result.code === 0;
		detail = result.stderr.trim().replace(/\r?\n/g, " | ").slice(-600);
	} else {
		const tmuxEnv = { ...env };
		delete tmuxEnv.TMUX;
		delete tmuxEnv.TMUX_PANE;
		const tm = (...args) =>
			execFileSync("tmux", ["-L", `hfp-${process.pid}`, "-f", "/dev/null", ...args], {
				encoding: "utf8",
				env: tmuxEnv,
			});
		const screen = () => tm("capture-pane", "-p", "-t", "probe");
		const waitFor = async (text, seconds) => {
			for (let i = 0; i < seconds * 5; i += 1) {
				if (screen().includes(text)) return true;
				await sleep(200);
			}
			return false;
		};
		tm("new-session", "-d", "-s", "probe", "-x", "140", "-y", "40", "-c", allowed, tui.map((arg) => `'${arg}'`).join(" "));
		try {
			if (await waitFor("Ask Codex", 60)) {
				tm("send-keys", "-t", "probe", "-l", prompt);
				await sleep(1_500);
				tm("send-keys", "-t", "probe", "Enter");
				answered = await waitFor(MARK.response, 90);
			}
			detail = screen().split("\n").filter((line) => line.trim()).slice(-6).join(" | ").slice(-600);
			await sleep(4_000);
		} finally {
			try {
				tm("kill-server");
			} catch {}
		}
	}
	await settle();
	const logs = names("logs");
	check("tui.answered", answered, detail);
	check(
		"tui.records-from-the-prompt-arrive",
		logs.includes("codex.user_prompt") && logs.includes("codex.tool_result"),
		JSON.stringify(countBy(logs)),
	);
	const metrics = sink.filter((item) => item.signal === "metrics").length;
	const startup = logs.includes("codex.conversation_starts");
	if (launchMode() === "helper")
		check("tui.startup-records-arrive", startup, `${metrics} metrics`);
	else
		info("tui.startup-records", `codex.conversation_starts ${startup ? "arrived" : "is missing (the forwarder starts at the first hook)"}; ${metrics} metrics`);
	const undecided = countBy(received().filter((item) => item.outcome === "dropped_undecided").map((item) => `${item.signal}:${item.name}`));
	info("tui.dropped-undecided", JSON.stringify(undecided).slice(0, 500));
	await sleep(3_000);
	const pid = forwarderPid();
	check("tui.forwarder-survives-the-closed-terminal", pidAlive(pid) && (await isUp()), `forwarder ${pid}; ${forwardLog().split("\n").filter((line) => /started the forwarder|listening|exiting/.test(line)).map((line) => line.replace(/^\S+ /, "")).join(" | ")}`);
});

console.log(
	`platform ${process.platform} ${process.arch}, node ${process.version}`,
);
console.log(
	execFileSync(process.execPath, [CODEX_JS, "--version"], {
		encoding: "utf8",
	}).trim(),
);
login();
console.log(`launch mode ${launchMode()}, port ${port}, root ${root}`);
for (const [name, body] of Object.entries(scenes)) {
	if (only && !only.includes(name)) continue;
	console.log(`\n=== ${name}`);
	try {
		// 1つの場面が止まっても、残りの場面を動かす。
		await Promise.race([
			body(),
			sleep(360_000).then(() => {
				throw new Error("the scene did not end in 6 minutes");
			}),
		]);
	} catch (error) {
		check(`${name}.completed`, false, String(error?.stack ?? error));
		dump("forward.log", forwardLog().slice(-3000));
	}
}
if (process.env.PROBE_HOLD) {
	console.log(`holding: HOME=${home} CODEX_HOME=${codexHome} PROBE_MODEL_KEY=probe-stub cwd=${allowed}`);
	await sleep(Number(process.env.PROBE_HOLD));
}
await stopForwarder();
sinkServer.close();
modelServer.close();
console.log("\nPROBE-RESULTS-BEGIN");
console.log(JSON.stringify({ platform: process.platform, results }));
console.log("PROBE-RESULTS-END");
const failed = results.filter((result) => result.ok === false);
console.log(
	`${results.length - failed.length} of ${results.length} did not fail; failed: ${failed.map((result) => result.id).join(", ") || "none"}`,
);
process.exit(0);
