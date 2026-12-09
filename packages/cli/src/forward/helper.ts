import type { Env } from "@harnessforce/agent-core/types";
import type { AgentProcess } from "../allow/agent-process.js";
import { readDeviceSettings } from "../config/device-settings.js";
import { forwardEligibility } from "./config.js";
import { checkHealth, type Health } from "./health.js";
import { type ForwardLaunch, launchForwarder } from "./launch.js";
import { acquireForwardLock } from "./lock.js";
import { appendForwardLog, type ForwardLogWriter } from "./log.js";
import { isForwardDirPrivate, readClientMaterial } from "./store.js";

// client-collection-control.md「転送口の起動」: Codexの`headers_helper`（`harnessforce otel-headers --local`）と、
// Windowsのhookとloginからの起動。helperは転送口だけが知るtokenのheaderを返し、利用者用のIngestKeyを出力しない。

export type LocalDeps = {
	env: Env;
	homeDir: string;
	platform: NodeJS.Platform;
	now: () => Date;
	sleep: (ms: number) => Promise<void>;
	// 祖先のCodexのprocess。特定できなければundefined。
	agentProcess: () => Promise<AgentProcess | undefined>;
	// 自身を起動し直すcommand。
	self: ForwardLaunch["self"];
	stdout: (text: string) => void;
};

// Codexは、helperが10秒を超えるとそのprocessの送信を1件も行わない。
const HELPER_LIMIT_MS = 8_000;
const START_WAIT_MS = 5_000;
const LOCK_LIMIT_MS = 6_000;
const POLL_MS = 100;
const EXIT_FAILED = 1;

export const REASONS = {
	open: "the forwarder directory is readable by other users",
	material: "the certificate or the token is missing; run harnessforce login",
	untrusted: (port: number) => `port ${port} is used by another process`,
	refused: "the forwarder refused the token; run harnessforce login",
	launch: "the forwarder could not be started",
	slow: "the forwarder did not start listening within 5 seconds",
	noAnswer: "the forwarder did not answer within 8 seconds",
	lock: "forward.lock could not be taken",
} as const;

type Ready = {
	port: number;
	caCert: string;
	token: string;
	check: () => Promise<Health>;
};

type Prepared =
	| { kind: "ready"; ready: Ready }
	| { kind: "failed"; reason: string };

async function prepare(deps: LocalDeps): Promise<Prepared> {
	const eligibility = forwardEligibility(
		await readDeviceSettings(deps.homeDir),
	);
	if (eligibility.kind === "off")
		return { kind: "failed", reason: eligibility.reason };
	if (!(await isForwardDirPrivate(deps.homeDir, deps)))
		return { kind: "failed", reason: REASONS.open };
	const material = await readClientMaterial(deps.homeDir);
	if (!material) return { kind: "failed", reason: REASONS.material };
	const agentProcess = await deps.agentProcess().catch(() => undefined);
	const { port } = eligibility;
	return {
		kind: "ready",
		ready: {
			port,
			...material,
			check: () => checkHealth({ port, ...material, agentProcess }),
		},
	};
}

const failureOf = (health: Health, port: number): string | undefined => {
	if (health.kind === "untrusted") return REASONS.untrusted(port);
	if (health.kind === "refused") return REASONS.refused;
	return undefined;
};

// 健全性の確かめを、成功するか、TLSかtokenで拒まれるか、期限に達するまで繰り返す。
async function waitForHealth(
	ready: Ready,
	untilMs: number,
	deps: Pick<LocalDeps, "sleep">,
): Promise<Health> {
	for (;;) {
		const health = await ready.check();
		if (health.kind !== "absent" || Date.now() >= untilMs) return health;
		await deps.sleep(POLL_MS);
	}
}

/**
 * `harnessforce otel-headers --local`。tokenのheaderを出力して0で終わるか、何も出力せずに1で終わる。
 * LinuxとmacOSでは、転送口が動いていなければ起動し、受け始めたことを確かめてから成功を返す。Codexはexportの前に
 * helperの最初の結果を待つため、起動の直後のrecordを失わない。
 * Windowsでは転送口を起動しない。Codexがhelperを入れるjob objectは、helperの終わりで全processを殺すためである。
 * hookが起動するのを開始から8秒まで待ち、応答が無くてもtokenを返して0で終わる。0以外で終わると、Codexは
 * helperの次の成功（60秒後）まで送信を止めるためである。
 */
export async function localOtelHeaders(deps: LocalDeps): Promise<number> {
	const startedAtMs = Date.now();
	const log = (reason: string) =>
		appendForwardLog(deps.homeDir, "helper", `failed: ${reason}`, deps.now());
	const prepared = await prepare(deps);
	if (prepared.kind === "failed") {
		await log(prepared.reason);
		return EXIT_FAILED;
	}
	const { ready } = prepared;
	const succeed = () => {
		deps.stdout(
			`${JSON.stringify({ Authorization: `Bearer ${ready.token}` })}\n`,
		);
		return 0;
	};
	const give = async (health: Health, slow: string) => {
		if (health.kind === "ok") return succeed();
		await log(failureOf(health, ready.port) ?? slow);
		return EXIT_FAILED;
	};
	if (deps.platform === "win32") {
		const health = await waitForHealth(
			ready,
			startedAtMs + HELPER_LIMIT_MS,
			deps,
		);
		if (health.kind !== "absent") return give(health, REASONS.noAnswer);
		await log(REASONS.noAnswer);
		return succeed();
	}
	const release = await acquireForwardLock(
		deps.homeDir,
		LOCK_LIMIT_MS,
		deps.sleep,
	);
	if (!release) {
		await log(REASONS.lock);
		return EXIT_FAILED;
	}
	try {
		const first = await ready.check();
		if (first.kind !== "absent") return give(first, REASONS.slow);
		const isLaunched = await launchForwarder({
			platform: deps.platform,
			env: deps.env,
			self: deps.self,
			startedBy: "helper",
		});
		if (!isLaunched) {
			await log(REASONS.launch);
			return EXIT_FAILED;
		}
		const untilMs = Math.min(
			Date.now() + START_WAIT_MS,
			startedAtMs + HELPER_LIMIT_MS,
		);
		return give(await waitForHealth(ready, untilMs, deps), REASONS.slow);
	} finally {
		await release();
	}
}

export type EnsureDeps = Omit<LocalDeps, "stdout" | "agentProcess"> & {
	isUnsupported: () => Promise<boolean>;
};

// hookの上限（10秒）の内に終わるよう、lockを待つ時間を短くする。
const HOOK_LOCK_LIMIT_MS = 2_000;

/**
 * Windowsのhookとloginが、処理の始めに呼ぶ。転送口が応答しなければ、lockを取り、もう一度確かめてから起動し、
 * 受け始めるのを待たずに戻る。何も出力しない。SessionStartのstdoutはagentのcontextに加えられうるためである。
 * `unsupported`の間、Codexを対象から外した端末、logoutの後は起動しない。
 */
export async function ensureForwarderOnWindows(
	deps: EnsureDeps,
	startedBy: string,
): Promise<void> {
	if (deps.platform !== "win32") return;
	const writer: ForwardLogWriter =
		startedBy === "login" ? "login" : `hook ${startedBy}`;
	const log = (reason: string) =>
		appendForwardLog(deps.homeDir, writer, `failed: ${reason}`, deps.now());
	if (await deps.isUnsupported().catch(() => true)) return;
	const prepared = await prepare({
		...deps,
		agentProcess: async () => undefined,
		stdout: () => {},
	});
	// 対象でない端末（logoutの後など）は、理由を残さずに何もしない。
	if (prepared.kind === "failed") {
		if (
			prepared.reason === REASONS.open ||
			prepared.reason === REASONS.material
		)
			await log(prepared.reason);
		return;
	}
	const { ready } = prepared;
	const first = await ready.check();
	if (first.kind !== "absent") {
		const reason = failureOf(first, ready.port);
		if (reason) await log(reason);
		return;
	}
	const release = await acquireForwardLock(
		deps.homeDir,
		HOOK_LOCK_LIMIT_MS,
		deps.sleep,
	);
	if (!release) return;
	try {
		if ((await ready.check()).kind !== "absent") return;
		const isLaunched = await launchForwarder({
			platform: deps.platform,
			env: deps.env,
			self: deps.self,
			startedBy,
		});
		if (!isLaunched) await log(REASONS.launch);
	} finally {
		await release();
	}
}
