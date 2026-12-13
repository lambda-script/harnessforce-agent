import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import { gunzipSync } from "node:zlib";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import type { AgentProcess, ReadProcess } from "../allow/agent-process.js";
import { rejectCopy } from "../allow/copy.js";
import { readProcessSessions } from "../allow/records.js";
import { readDeviceSettings } from "../config/device-settings.js";
import type { Keychain } from "../credentials/keychain.js";
import { codexHomeOf } from "../shared/codex-config.js";
import type { ContentChoice } from "./attributes.js";
import {
	forwardEligibility,
	readContentChoice,
	type SessionContent,
} from "./config.js";
import {
	AGENT_PROCESS_HEADER,
	agentProcessHeaderValue,
	checkHealth,
	FORWARD_HOST,
	HEALTH_PATH,
	parseAgentProcessHeader,
} from "./health.js";
import { readUpstream, type Upstream } from "./keys.js";
import { appendForwardLog } from "./log.js";
import {
	buildRequest,
	type OtlpRecord,
	type Signal,
	splitRequest,
} from "./otlp.js";
import type { PeerLookup } from "./peer.js";
import { type Verdict, verdictOf } from "./sessions.js";
import {
	isForwardDirPrivate,
	type Material,
	materialForServing,
} from "./store.js";

// client-collection-control.md「Codex」: 端末の転送口（`harnessforce forward`）。CodexのOTLPを`127.0.0.1`で受け、
// recordごとにsessionを決め、hookが`send`と記録したsessionのrecordだけを、属性の一覧に絞ってHarnessforceへ送る。

export type ForwardDeps = {
	env: Env;
	homeDir: string;
	defaultUrl: string;
	platform: NodeJS.Platform;
	keychain: Keychain;
	fetch: Fetch;
	now: () => Date;
	sleep: (ms: number) => Promise<void>;
	readProcess: ReadProcess;
	peerLookup: PeerLookup;
	// CLIの状態のfileが`unsupported`か。
	isUnsupported: () => Promise<boolean>;
	// 起動した経路（`login`、`helper`、hookのevent名）。
	startedBy: string;
	// 接続元がすべて終わった後、要求が無いまま終了するまでの時間。testが短くする。
	idleMs?: number;
};

// sessionが決まらないrecordを保持する時間と、件数とmemoryの上限。hookの記録が最初のexportより後に作られるためと、
// 同じtraceの`conversation.id`を持つspanが後の送信で届くために保持する。
const HOLD_MS = 30_000;
const MAX_HELD_RECORDS = 20_000;
const MAX_HELD_BYTES = 32 * 1024 * 1024;
// 接続元が終わった直後に次のCodexを起動しても、転送口を起動し直さずに済む長さ。
const IDLE_MS = 5 * 60_000;
// 端末の設定とkeyを読み直す間隔。
const REFRESH_MS = 60_000;
const DRAIN_INTERVAL_MS = 500;
// 応答を返す前に、接続の相手のprocessを引き終えるのを待つ上限。Codexは終了時に応答を待つため、長く待たせない。
const PEER_WAIT_MS = 250;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const SEND_TIMEOUT_MS = 10_000;
// 終了の前に、送信待ちを送り切るのを待つ上限。
const FLUSH_LIMIT_MS = 5_000;
// `trace_id`からsessionを引く対応の件数の上限。古いものから捨てる。
const MAX_TRACES = 20_000;
const MAX_VERDICTS = 2_000;
// 認証もTLSも済む前の接続が起動させる、相手のprocessの検索の同時数と、覚える接続の数の上限。
const MAX_PEER_LOOKUPS = 8;
const MAX_PEERS = 512;
const PROTOBUF = "application/x-protobuf";

const SIGNALS: Record<string, Signal> = {
	"/v1/logs": "logs",
	"/v1/traces": "traces",
	"/v1/metrics": "metrics",
};

type Peer = { pid: number; startedAt: string; isDaemon: boolean };
type Held = {
	record: OtlpRecord;
	receivedAtMs: number;
	peer: Peer | undefined;
};
type Settings = {
	isUnsupported: boolean;
	isEligible: boolean;
};

// 同じWorkspaceへ同じsignalで送り、同じ本文の区分を当てるrecordの束。
type Batch = {
	workspaceId: string;
	signal: Signal;
	codexHome: string;
	records: OtlpRecord[];
};

// 共有のdaemonの起動の引数。daemonは複数のsessionのrecordを同じ接続で送るため、相手のprocessでは振り分けない。
const DAEMON_ARGUMENT = /(^|\s)app-server(\s|$)/;

const sourceKey = (source: AgentProcess) => agentProcessHeaderValue(source);

function hasToken(request: IncomingMessage, token: string): boolean {
	const given = Buffer.from(request.headers.authorization ?? "");
	const expected = Buffer.from(`Bearer ${token}`);
	return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readBody(request: IncomingMessage): Promise<Buffer | undefined> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY_BYTES) return undefined;
		chunks.push(chunk as Buffer);
	}
	const body = Buffer.concat(chunks);
	return request.headers["content-encoding"] === "gzip"
		? gunzipSync(body, { maxOutputLength: MAX_BODY_BYTES })
		: body;
}

/**
 * 転送口を動かし、終了コードを返す。受け始められなければすぐに返り、受け始めた後は終了の条件
 * （「二重起動の防止と終了」）に当たるまで返らない。
 */
export async function runForwarder(deps: ForwardDeps): Promise<number> {
	const { homeDir } = deps;
	const say = (message: string) =>
		appendForwardLog(homeDir, "forward", message, deps.now());
	const fail = async (reason: string) => {
		await say(`failed: ${reason}`);
		return 1;
	};
	if (await deps.isUnsupported()) return 5;
	const eligibility = forwardEligibility(await readDeviceSettings(homeDir));
	if (eligibility.kind === "off") return fail(eligibility.reason);
	const os = { platform: deps.platform, env: deps.env };
	if (!(await isForwardDirPrivate(homeDir, os)))
		return fail("the forwarder directory is readable by other users");
	const material = await materialForServing(
		homeDir,
		os,
		deps.now().getTime(),
	).catch(() => undefined);
	if (!material)
		return fail(
			"the certificate or the token is missing; run harnessforce login",
		);
	return serve(deps, material, eligibility.port, say, fail);
}

function serve(
	deps: ForwardDeps,
	material: Material,
	port: number,
	say: (message: string) => Promise<void>,
	fail: (reason: string) => Promise<number>,
): Promise<number> {
	const { homeDir } = deps;
	const idleMs = deps.idleMs ?? IDLE_MS;
	const sources = new Map<string, AgentProcess>();
	const peers = new Map<number, Promise<Peer | undefined>>();
	const traces = new Map<string, string>();
	const verdicts = new Map<string, Verdict>();
	const upstreams = new Map<string, Promise<Upstream | undefined>>();
	const pending = new Set<Promise<void>>();
	let held: Held[] = [];
	let heldBytes = 0;
	let lastRequestAtMs = deps.now().getTime();
	let settings: Settings = { isUnsupported: false, isEligible: true };
	// `CODEX_HOME`ごとの本文の区分。設定を読み直す間隔ごとに捨て、読み直す。
	const contents = new Map<string, Promise<SessionContent>>();
	// sessionの記録が`CODEX_HOME`を持たない（前の版のhookが記録した）ときは、転送口を起動した環境変数のものを使う。
	const ownCodexHome = codexHomeOf(deps.env, homeDir);
	let settingsReadAtMs = 0;
	let isDraining = false;

	const refreshSettings = async () => {
		const nowMs = deps.now().getTime();
		if (nowMs - settingsReadAtMs < REFRESH_MS) return;
		settingsReadAtMs = nowMs;
		upstreams.clear();
		contents.clear();
		const [isUnsupported, device] = await Promise.all([
			deps.isUnsupported().catch(() => true),
			readDeviceSettings(homeDir),
		]);
		settings = {
			isUnsupported,
			isEligible: forwardEligibility(device).kind === "ok",
		};
	};

	const contentOf = (codexHome: string) => {
		const known = contents.get(codexHome);
		if (known) return known;
		const reading = readContentChoice(homeDir, codexHome);
		contents.set(codexHome, reading);
		return reading;
	};

	let runningLookups = 0;
	const lookUpPeer = async (remotePort: number): Promise<Peer | undefined> => {
		// 検索はprocessの起動か`/proc`の走査を伴う。上限を超える接続の相手は引かず、3段目で決めない。
		if (runningLookups >= MAX_PEER_LOOKUPS) return undefined;
		runningLookups += 1;
		try {
			return await lookUpPeerNow(remotePort);
		} finally {
			runningLookups -= 1;
		}
	};
	const lookUpPeerNow = async (
		remotePort: number,
	): Promise<Peer | undefined> => {
		const candidates = [...sources.values()].map((source) => source.pid);
		const pid = await deps
			.peerLookup(remotePort, port, candidates)
			.catch(() => undefined);
		if (pid === undefined) return undefined;
		const info = await deps.readProcess(pid).catch(() => undefined);
		return info
			? {
					pid,
					startedAt: info.startedAt,
					isDaemon: DAEMON_ARGUMENT.test(info.commandLine),
				}
			: undefined;
	};

	const remember = <K, V>(map: Map<K, V>, key: K, value: V, limit: number) => {
		map.set(key, value);
		if (map.size <= limit) return;
		const oldest = map.keys().next();
		if (!oldest.done) map.delete(oldest.value);
	};

	// 3段目: 相手のprocessが共有のdaemonでなく、生涯で記録したsessionが1つだけの場合の、そのsession。
	// 同じ相手のprocessの記録は、drainの間隔の内は読み直さない。
	const peerSessions = new Map<
		string,
		{ readAtMs: number; sessions: Promise<string[]> }
	>();
	const sessionOfPeer = async (peer: Peer | undefined, nowMs: number) => {
		if (!peer || peer.isDaemon) return undefined;
		const key = `${peer.pid}:${peer.startedAt}`;
		let entry = peerSessions.get(key);
		if (!entry || nowMs - entry.readAtMs >= DRAIN_INTERVAL_MS) {
			entry = {
				readAtMs: nowMs,
				sessions: readProcessSessions(homeDir, peer),
			};
			remember(peerSessions, key, entry, MAX_PEERS);
		}
		const sessions = await entry.sessions;
		return sessions.length === 1 ? sessions[0] : undefined;
	};

	const sessionOf = async ({ record, peer }: Held, nowMs: number) =>
		record.conversationId ??
		(record.traceId === undefined ? undefined : traces.get(record.traceId)) ??
		(await sessionOfPeer(peer, nowMs));

	const verdictFor = async (sessionId: string) => {
		const known = verdicts.get(sessionId);
		if (known) return known;
		const verdict = await verdictOf(homeDir, sessionId);
		if (verdict) remember(verdicts, sessionId, verdict, MAX_VERDICTS);
		return verdict;
	};

	const upstreamOf = (workspaceId: string) => {
		const known = upstreams.get(workspaceId);
		if (known) return known;
		const reading = readUpstream(deps, workspaceId);
		upstreams.set(workspaceId, reading);
		return reading;
	};

	const send = ({ workspaceId, signal, codexHome, records }: Batch) => {
		const sending = (async () => {
			const upstream = await upstreamOf(workspaceId);
			// keyが無い、または送信先がそのWorkspaceに固定したoriginと違うsessionのrecordは、送らずに捨てる。
			if (!upstream) return;
			const { choice, isContentOn } = await contentOf(codexHome);
			const body = buildRequest(signal, records, choice);
			if (!body) return;
			// sessionの`CODEX_HOME`のscopeが端末の本文の送信を狭めた場合も、本文を送らないことをserverへ示す
			// （client-collection-control.md「config directoryごとの設定」）。
			const response = await deps.fetch(upstream.url(signal), {
				method: "POST",
				headers: {
					...upstream.headers,
					...(isContentOn ? {} : { "Harnessforce-Send-Content": "off" }),
					"Content-Type": PROTOBUF,
				},
				body: Buffer.from(body),
				signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
			});
			if (response.status === 401) {
				// 本人による失効とMembershipの削除を区別できないため、そのWorkspaceの写しを消し、以後送らない。
				await rejectCopy(homeDir, workspaceId).catch(() => undefined);
				verdicts.clear();
				upstreams.delete(workspaceId);
			}
			if (!response.ok)
				await say(`sending ${signal} was answered with ${response.status}`);
			else await upstream.migrate();
		})().catch(async (error) => {
			await say(
				`sending ${signal} failed (${error instanceof Error ? error.name : "unknown"})`,
			);
		});
		pending.add(sending);
		void sending.finally(() => pending.delete(sending));
	};

	// 保持中のrecordのうち、sessionが決まったものを送るか捨て、決まらないものは保持の上限まで残す。
	const drain = async (isLast = false) => {
		if (isDraining) return;
		isDraining = true;
		try {
			await refreshSettings();
			const nowMs = deps.now().getTime();
			const batches = new Map<string, Batch>();
			const kept: Held[] = [];
			// 同じdrainの中では、同じsessionと同じ相手のprocessの判定を、fileから読み直さない。
			const memo = new Map<string, Promise<Verdict | undefined>>();
			const verdictOnce = (sessionId: string) => {
				const known = memo.get(sessionId);
				if (known) return known;
				const reading = verdictFor(sessionId);
				memo.set(sessionId, reading);
				return reading;
			};
			for (const item of held) {
				const sessionId = await sessionOf(item, nowMs).catch(() => undefined);
				const verdict =
					sessionId === undefined ? undefined : await verdictOnce(sessionId);
				if (!verdict) {
					if (!isLast && nowMs - item.receivedAtMs < HOLD_MS) kept.push(item);
					continue;
				}
				if (verdict.kind !== "send") continue;
				const codexHome = verdict.codexHome ?? ownCodexHome;
				const key = `${verdict.workspaceId}\n${item.record.signal}\n${codexHome}`;
				const batch = batches.get(key) ?? {
					workspaceId: verdict.workspaceId,
					signal: item.record.signal,
					codexHome,
					records: [],
				};
				batch.records.push(item.record);
				batches.set(key, batch);
			}
			held = kept;
			heldBytes = kept.reduce((sum, item) => sum + item.record.size, 0);
			if (settings.isUnsupported || !settings.isEligible) return;
			for (const batch of batches.values()) send(batch);
		} finally {
			isDraining = false;
		}
	};

	const hold = (records: OtlpRecord[], peer: Peer | undefined) => {
		const receivedAtMs = deps.now().getTime();
		for (const record of records) {
			if (record.conversationId !== undefined && record.traceId !== undefined)
				remember(traces, record.traceId, record.conversationId, MAX_TRACES);
			held.push({ record, receivedAtMs, peer });
			heldBytes += record.size;
		}
		// 上限を超えた分は、古いものから捨てる。
		while (held.length > MAX_HELD_RECORDS || heldBytes > MAX_HELD_BYTES) {
			const dropped = held.shift();
			if (!dropped) break;
			heldBytes -= dropped.record.size;
		}
	};

	const answerHealth = (request: IncomingMessage, response: ServerResponse) => {
		const header = request.headers[AGENT_PROCESS_HEADER];
		const source = parseAgentProcessHeader(
			typeof header === "string" ? header : undefined,
		);
		if (source) sources.set(sourceKey(source), source);
		response.writeHead(200, { "content-type": "application/json" });
		response.end(
			JSON.stringify({ started_by: deps.startedBy, sources: sources.size }),
		);
	};

	const accept = async (
		signal: Signal,
		request: IncomingMessage,
		response: ServerResponse,
	) => {
		lastRequestAtMs = deps.now().getTime();
		const peerOf = peers.get(request.socket.remotePort ?? -1);
		const body = await readBody(request).catch(() => undefined);
		// 受けた要求には即座に成功を返し、Harnessforceへの送信は非同期に行う。応答しない受け口では、Codexの終了が遅れる。
		await Promise.race([peerOf, deps.sleep(PEER_WAIT_MS)]);
		response.writeHead(200, { "content-type": PROTOBUF });
		response.end();
		if (!body || settings.isUnsupported || !settings.isEligible) return;
		let records: OtlpRecord[];
		try {
			records = splitRequest(signal, body);
		} catch {
			await say(`a ${signal} request of ${body.length} bytes cannot be read`);
			return;
		}
		hold(records, await peerOf);
		await drain();
	};

	const handle = (request: IncomingMessage, response: ServerResponse) => {
		if (!hasToken(request, material.token)) {
			response.writeHead(401).end();
			return;
		}
		if (request.method === "GET" && request.url === HEALTH_PATH) {
			answerHealth(request, response);
			return;
		}
		const signal = SIGNALS[request.url ?? ""];
		if (request.method !== "POST" || signal === undefined) {
			response.writeHead(404).end();
			return;
		}
		// CodexのOTLPは`protocol = "binary"`で届く。それ以外の形は読まずに断る。
		if (!String(request.headers["content-type"] ?? "").startsWith(PROTOBUF)) {
			response.writeHead(415).end();
			return;
		}
		void accept(signal, request, response).catch(() => {
			if (!response.headersSent) response.writeHead(500);
			response.end();
		});
	};

	const isAlive = async (source: AgentProcess) => {
		const info = await deps.readProcess(source.pid).catch(() => undefined);
		return info !== undefined && info.startedAt === source.startedAt;
	};

	// LinuxとmacOS: 登録した接続元がすべて終わり、最後の要求から`idleMs`の間要求が無い。
	const isIdle = async () => {
		if (deps.now().getTime() - lastRequestAtMs < idleMs) return false;
		for (const [key, source] of sources) {
			if (await isAlive(source)) return false;
			sources.delete(key);
		}
		return true;
	};

	return new Promise<number>((resolve) => {
		const server = https.createServer(
			{ key: material.server.key, cert: material.server.cert },
			handle,
		);
		// 接続の相手のprocessは、接続を受けた時点で引く。要求を読み終えた後では、相手が終わっていることがある。
		server.on("connection", (socket) => {
			const remotePort = socket.remotePort;
			if (remotePort === undefined) return;
			remember(peers, remotePort, lookUpPeer(remotePort), MAX_PEERS);
			socket.once("close", () => {
				setTimeout(() => peers.delete(remotePort), HOLD_MS).unref();
			});
		});
		server.on("error", async (error: NodeJS.ErrnoException) => {
			// 番号を取れなかった。同じ転送口が既に動いていれば、何もせずに終わる。
			const health = await checkHealth({
				port,
				caCert: material.authority.cert,
				token: material.token,
				agentProcess: undefined,
			});
			resolve(
				health.kind === "ok"
					? 0
					: await fail(
							error.code === "EADDRINUSE" || error.code === "EACCES"
								? `port ${port} is used by another process`
								: `cannot listen on port ${port} (${error.code ?? "unknown"})`,
						),
			);
		});

		const stop = async (reason: string, flushes: boolean) => {
			clearInterval(drainTimer);
			clearInterval(exitTimer);
			// 送信待ちを送り切る間に、新しい接続元を登録しないよう、先に受け口を閉じる。
			server.close();
			if (flushes) {
				// 送信待ちを送り切り、sessionが決まらずに保持しているrecordは送らずに捨てる。
				await drain(true).catch(() => undefined);
				await Promise.race([
					Promise.allSettled([...pending]),
					deps.sleep(FLUSH_LIMIT_MS),
				]);
			}
			await say(`exiting: ${reason}`);
			server.close();
			server.closeAllConnections?.();
			resolve(0);
		};

		let drainTimer: ReturnType<typeof setInterval>;
		let exitTimer: ReturnType<typeof setInterval>;
		// 他のprocessが同じ番号を取れないよう、排他でbindする。
		server.listen({ host: FORWARD_HOST, port, exclusive: true }, () => {
			void say(
				`listening on ${FORWARD_HOST}:${port}, started by ${deps.startedBy}`,
			);
			drainTimer = setInterval(
				() => void drain().catch(() => undefined),
				DRAIN_INTERVAL_MS,
			);
			exitTimer = setInterval(() => {
				void (async () => {
					await refreshSettings();
					if (settings.isUnsupported)
						return stop("this version of the CLI is unsupported", false);
					// Windowsの転送口はidleで終了しない。helperが転送口を起動できず、次のCodexの最初のhookより前のrecordが欠けるためである。
					if (deps.platform === "win32") {
						if (!settings.isEligible)
							return stop(
								"logged out, or Codex is no longer a selected agent",
								false,
							);
						return;
					}
					if (await isIdle())
						return stop(
							"every Codex process ended and no request arrived",
							true,
						);
				})().catch(() => undefined);
			}, 1_000);
		});
	});
}
