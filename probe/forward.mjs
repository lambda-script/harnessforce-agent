import {
	appendFileSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import {
	health,
	IS_WINDOWS,
	isAlive,
	log,
	PROCESS_HEADER,
	paths,
	peerPid,
	readConfig,
	TOKEN_HEADER,
} from "./lib/common.mjs";

// 試作の転送口。recordごとにsessionを決め、hookが`send`と記録したsessionのrecordだけを、属性を削って下流の受け口へ送る。
// 試作はOTLP/HTTPのJSONだけを読む（protobufの読み書きはOSに依らないため、実装で行う）。

const [stateDir, launchedBy = "manual"] = process.argv.slice(2);
const p = paths(stateDir);
const config = readConfig(stateDir);
const token = readFileSync(p.token, "utf8").trim();
const say = (message) => log(stateDir, "forward", message);

const STRIPPED = new Set([
	"user.email",
	"user.account_id",
	"cwd",
	"arguments",
	"output",
	"prompt",
	"response",
	"error.message",
]);
const HOLD_MS = 30_000;

// 登録した接続元のprocess（`pid:startedAt`）。
const sources = new Set();
let lastRequestAt = Date.now();
const traceSessions = new Map();
const peers = new Map();
let held = [];
let pendingSends = 0;

const attr = (attributes, key) => {
	const value = (attributes ?? []).find((item) => item.key === key)?.value;
	return value?.stringValue ?? value?.intValue;
};

function readSessions() {
	const sessions = new Map();
	let names = [];
	try {
		names = readdirSync(p.sessions);
	} catch {}
	for (const name of names) {
		try {
			sessions.set(
				name.replace(/\.json$/, ""),
				JSON.parse(readFileSync(join(p.sessions, name), "utf8")),
			);
		} catch {}
	}
	return sessions;
}

function* recordsOf(signal, payload) {
	if (signal === "logs")
		for (const resource of payload.resourceLogs ?? [])
			for (const scope of resource.scopeLogs ?? [])
				for (const record of scope.logRecords ?? [])
					yield {
						name: attr(record.attributes, "event.name") ?? "",
						conversation: attr(record.attributes, "conversation.id"),
						trace: record.traceId || undefined,
						record,
					};
	if (signal === "traces")
		for (const resource of payload.resourceSpans ?? [])
			for (const scope of resource.scopeSpans ?? [])
				for (const record of scope.spans ?? [])
					yield {
						name: record.name,
						conversation: attr(record.attributes, "conversation.id"),
						trace: record.traceId || undefined,
						record,
					};
	if (signal === "metrics")
		for (const resource of payload.resourceMetrics ?? [])
			for (const scope of resource.scopeMetrics ?? [])
				for (const record of scope.metrics ?? []) {
					const points = Object.values(record)
						.flatMap((value) => value?.dataPoints ?? [])
						.flatMap((point) => point.attributes ?? []);
					yield {
						name: record.name,
						conversation: attr(points, "conversation.id"),
						record,
					};
				}
}

// sessionを決める3段: `conversation.id`、同じ`trace_id`のspan、接続の相手のprocess。
function resolve(item, sessions) {
	if (item.conversation)
		return { session: item.conversation, by: "conversation" };
	const viaTrace = item.trace && traceSessions.get(item.trace);
	if (viaTrace) return { session: viaTrace, by: "trace" };
	if (item.peer !== undefined) {
		const owned = [...sessions].filter(
			([, session]) => session.agent?.pid === item.peer && !session.parent,
		);
		if (
			owned.length === 1 &&
			!/app-server/.test(owned[0][1].agent.commandLine ?? "")
		)
			return { session: owned[0][0], by: "peer" };
	}
	return undefined;
}

const strip = (value) =>
	Array.isArray(value)
		? value.filter((item) => !(item && STRIPPED.has(item.key))).map(strip)
		: value && typeof value === "object"
			? Object.fromEntries(
					Object.entries(value).map(([key, entry]) => [key, strip(entry)]),
				)
			: value;

function send(item, session) {
	pendingSends += 1;
	const body = JSON.stringify({
		signal: item.signal,
		session,
		name: item.name,
		by: item.by,
		record: strip(item.record),
	});
	const request = http.request(
		`${config.sinkUrl}/probe/${item.signal}`,
		{ method: "POST", headers: { "content-type": "application/json" } },
		(response) => {
			response.resume();
			response.on("end", () => {
				pendingSends -= 1;
			});
		},
	);
	request.on("error", () => {
		pendingSends -= 1;
	});
	request.end(body);
}

function settle(item, sessions, isLast) {
	const resolved = resolve(item, sessions);
	const decision = resolved && sessions.get(resolved.session)?.decision;
	if (resolved === undefined || decision === undefined) {
		if (!isLast) return false;
		note(item, resolved, "dropped_undecided");
		return true;
	}
	item.by = resolved.by;
	if (decision === "send") send(item, resolved.session);
	note(item, resolved, decision === "send" ? "sent" : "dropped_not_allowed");
	return true;
}

function note(item, resolved, outcome) {
	appendFileSync(
		p.received,
		`${JSON.stringify({
			at: item.at,
			signal: item.signal,
			name: item.name,
			conversation: item.conversation,
			peer: item.peer,
			session: resolved?.session,
			by: resolved?.by,
			outcome,
		})}\n`,
	);
}

function drain(isLast = false) {
	const sessions = readSessions();
	held = held.filter(
		(item) => !settle(item, sessions, isLast || Date.now() - item.at > HOLD_MS),
	);
}

async function accept(signal, body, socket) {
	let payload;
	try {
		payload = JSON.parse(body);
	} catch {
		say(`undecodable ${signal} body of ${body.length} bytes`);
		return;
	}
	const peer = await peers.get(socket.remotePort);
	const items = [...recordsOf(signal, payload)].map((item) => ({
		...item,
		signal,
		peer,
		at: Date.now(),
	}));
	for (const item of items)
		if (item.conversation && item.trace)
			traceSessions.set(item.trace, item.conversation);
	held.push(...items);
	drain();
}

const server = https.createServer(
	{ key: readFileSync(p.key), cert: readFileSync(p.cert) },
	(request, response) => {
		if (request.headers[TOKEN_HEADER] !== token) {
			response.writeHead(401).end();
			return;
		}
		if (request.url === "/harnessforce/health") {
			const source = request.headers[PROCESS_HEADER];
			if (typeof source === "string") sources.add(source);
			response.writeHead(200, { "content-type": "application/json" });
			response.end(
				JSON.stringify({
					pid: process.pid,
					launchedBy,
					sources: sources.size,
				}),
			);
			return;
		}
		const signal = /^\/v1\/(logs|traces|metrics)$/.exec(request.url ?? "")?.[1];
		if (request.method !== "POST" || !signal) {
			response.writeHead(404).end();
			return;
		}
		lastRequestAt = Date.now();
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			// 受けた要求には成功を返し、下流への送信は非同期に行う。相手のprocessを引き終えるまでだけ、最大250 ms待つ。
			void Promise.race([
				peers.get(request.socket.remotePort),
				new Promise((resolve) => setTimeout(resolve, 250)),
			]).then(() => {
				response.writeHead(200, { "content-type": "application/json" });
				response.end("{}");
			});
			void accept(
				signal,
				Buffer.concat(chunks).toString("utf8"),
				request.socket,
			);
		});
	},
);

// 接続の相手のprocessは、接続を受けた時点で引く。要求を読み終えた後では、相手が終わっていることがある。
server.on("connection", (socket) => {
	const key = socket.remotePort;
	const started = Date.now();
	const candidates = [...sources].map((source) => Number(source.split(":")[0]));
	peers.set(
		key,
		peerPid(key, config.port, candidates).then((pid) => {
			say(`peer of port ${key} is ${pid} (${Date.now() - started} ms)`);
			return pid;
		}),
	);
	socket.once("close", () => setTimeout(() => peers.delete(key), 60_000));
});

server.on("error", async (error) => {
	const state = await health(stateDir, undefined);
	say(
		`cannot listen on ${config.port}: ${error.code}; the port answers health as ${state.kind}`,
	);
	process.exit(state.kind === "ok" ? 0 : 1);
});

async function shouldExit() {
	if (IS_WINDOWS) return false;
	if (Date.now() - lastRequestAt < config.idleMs) return false;
	for (const source of sources) {
		const [pid, ...startedAt] = source.split(":");
		if (await isAlive(Number(pid), startedAt.join(":"))) return false;
	}
	return true;
}

server.listen({ host: "127.0.0.1", port: config.port, exclusive: true }, () => {
	writeFileSync(p.pid, `${process.pid}\n`);
	say(`listening on ${config.port}, launched by ${launchedBy}`);
	setInterval(drain, 500);
	setInterval(async () => {
		if (!(await shouldExit())) return;
		// 送信待ちを送り切り、保持中は捨てる。
		drain(true);
		const until = Date.now() + 5_000;
		while (pendingSends > 0 && Date.now() < until)
			await new Promise((resolve) => setTimeout(resolve, 50));
		say("exiting: every registered source ended and no request arrived");
		process.exit(0);
	}, 1_000);
});
