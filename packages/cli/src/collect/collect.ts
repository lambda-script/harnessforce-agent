import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { cloudIngestBaseFor } from "@harnessforce/agent-core/cloud";
import { isObject } from "@harnessforce/agent-core/object";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import type {
	SendConfiguration,
	SessionImport,
	SessionRegistration,
	SessionWorkLocation,
	WorkLocationPair,
} from "@harnessforce/semconv";
import type { Decision } from "../allow/decide.js";
import {
	attributeSession,
	createLocator,
	type Locator,
	workLocationElements,
} from "../import/attribution.js";
import { parseRollout, type RolloutSession } from "../import/rollout.js";
import {
	type ElementsResult,
	sendRegistrations,
	sendSessions,
	sendWorkLocations,
} from "../import/send.js";
import { listRollouts, toCodexSessionImport } from "../import/sessions.js";
import { type CloudMarker, cloudDir, readMarker } from "./marker.js";

/**
 * cli-collection.md「cloudでの構成」: keyの構成を読む経路がまだ無いため、`metadata`として扱う（fail-closed）。
 * OTLP、本文、config snapshotと利用の要約、hostの計測を送らない。
 */
const CLOUD_SEND_CONFIGURATION: SendConfiguration = {
	otlp: { logs: false, traces: false, metrics: false },
	content: { prompts: false, model_and_tools: false },
	config_and_usage: false,
};

// agent-coverage.md「cloudの動作」: keyはnetwork secretのplaceholderで、この名前の環境変数に置かれる。
const INGEST_KEY_VARIABLE = "HARNESSFORCE_INGEST_KEY";

// 帰属先を1つのWorkspaceとして扱うための名前。cloudの動作は端末の判定を当てず、serverの受信時の判定に任せる。
const CLOUD_WORKSPACE = "cloud";
const sendToCloud = (located: {
	repository: string | undefined;
}): Decision => ({
	result: "send",
	workspaceId: CLOUD_WORKSPACE,
	project: undefined,
	repository: located.repository,
});

export type CollectDeps = {
	env: Env;
	homeDir: string;
	defaultUrl: string;
	cwd: string;
	git: RunGit;
	fetch: Fetch;
	sleep: (ms: number) => Promise<void>;
	now: () => Date;
	stderr: (text: string) => void;
	// CLIの状態のfileがunsupportedか。unsupportedの間は送らない（client-updates.md「送信の停止」）。
	isUnsupported: () => Promise<boolean>;
};

export type CollectOptions = {
	// gitの`post-commit`から呼ばれた。cwdのrepositoryのHEADを、そのtaskのsessionのcommitとして送る。
	postCommit: boolean;
};

export type CollectOutcome =
	| "not-cloud"
	| "no-destination"
	| "no-key"
	| "unsupported"
	| "sent"
	| "unauthorized"
	| "failed";

const MESSAGES = {
	noKey: `harnessforce: nothing was sent because ${INGEST_KEY_VARIABLE} is not set. Add the Harnessforce ingest key as a network secret of this environment`,
	unauthorized: `harnessforce: the Harnessforce ingest did not accept ${INGEST_KEY_VARIABLE}. Check the network secret of this environment`,
} as const;

// codex-rollout.md: `CODEX_HOME`が無ければ`~/.codex`。相対pathは読まない。
const codexHomeOf = (env: Env, homeDir: string) =>
	env.CODEX_HOME && isAbsolute(env.CODEX_HOME)
		? env.CODEX_HOME
		: join(homeDir, ".codex");

/** 1つのsessionから送る要素。 */
type Elements = {
	registrations: SessionRegistration[];
	locations: SessionWorkLocation[];
	imports: SessionImport[];
};

const noElements = (): Elements => ({
	registrations: [],
	locations: [],
	imports: [],
});

async function readSessions(codexHome: string): Promise<RolloutSession[]> {
	// VMはtaskごとに作られるため、範囲で絞らずすべてのrolloutを読む。
	const { files } = await listRollouts(join(codexHome, "sessions"), 0);
	const sessions = new Map<string, RolloutSession>();
	for (const file of files) {
		const result = await parseRollout(file);
		if (result.kind !== "session") continue;
		sessions.set(result.session.sessionId, result.session);
	}
	return [...sessions.values()];
}

// correlation.md「Codexのrollout」の読み手で取り出した値を、session importと同じ項目で、累積の値として作る。
async function elementsOf(
	session: RolloutSession,
	locator: Locator,
): Promise<Elements> {
	const attributed = await attributeSession({
		startCwd: session.cwd ?? session.evidence[0]?.cwd,
		evidence: session.evidence,
		locator,
		decide: sendToCloud,
	});
	const { attribution } = attributed;
	if (!attribution) return noElements();
	const item = toCodexSessionImport(
		session,
		attribution.repository,
		attribution,
	);
	const registration: SessionRegistration = {
		agent: "codex",
		agent_session_id: session.sessionId,
		source: "cli",
		repository: item.repository as string,
		...(item.branch ? { branch: item.branch } : {}),
		...(item.commit ? { commit: item.commit } : {}),
		started_at: session.startedAt,
		send_configuration: CLOUD_SEND_CONFIGURATION,
	};
	const evidence = attributed.evidence.get(CLOUD_WORKSPACE);
	const registered: WorkLocationPair | undefined = item.branch
		? { repository: attribution.repository, branch: item.branch }
		: undefined;
	return {
		registrations: [registration],
		locations: evidence
			? workLocationElements("codex", session.sessionId, evidence, registered)
			: [],
		imports: [item],
	};
}

/**
 * cli-collection.md「引き金」のgitのhook: `post-commit`の時点のHEADを、そのtaskのsessionのcommitとして送る。rolloutの
 * `git commit`の出力は、commitが終わった後に書かれるためである。sessionは最も新しいrolloutのもの、無ければVMのもの。
 */
async function postCommitElements(
	sessions: readonly RolloutSession[],
	marker: CloudMarker,
	deps: CollectDeps,
	locator: Locator,
): Promise<Elements> {
	const located = await locator.locate(deps.cwd);
	if (!located) return noElements();
	const sha = await deps.git(located.dir, ["rev-parse", "--verify", "HEAD"]);
	const branch = await deps.git(located.dir, [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD",
	]);
	if (sha === undefined || branch === undefined) return noElements();
	const [latest] = [...sessions].sort(
		(a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt),
	);
	const sessionId = latest?.sessionId ?? marker.vmSessionId;
	const { repository } = located;
	return {
		// rolloutの無いtaskでも、VMのsessionとして登録し、commitからPull Requestへ結び付ける。
		registrations: latest
			? []
			: [
					{
						agent: "codex",
						agent_session_id: sessionId,
						source: "cli",
						repository,
						branch,
						started_at: marker.createdAt,
						send_configuration: CLOUD_SEND_CONFIGURATION,
					},
				],
		locations: [
			{
				agent: "codex",
				agent_session_id: sessionId,
				locations: [{ repository, branch }],
				commits: [{ repository, sha, observed_at: deps.now().toISOString() }],
			},
		],
		imports: [],
	};
}

// 送った要素の記録。同じ要素を2回送らない。tokenの累積の値が変われば別の要素として送る。
type SentState = { version: 1; sent: string[] };
const sentPath = (homeDir: string) => join(cloudDir(homeDir), "sent.json");
const fingerprint = (path: string, element: unknown) =>
	createHash("sha256")
		.update(path)
		.update("\0")
		.update(JSON.stringify(element))
		.digest("hex");

async function readSent(homeDir: string): Promise<Set<string>> {
	const text = await readFile(sentPath(homeDir), "utf8").catch(() => "");
	try {
		const value: unknown = JSON.parse(text);
		if (isObject(value) && Array.isArray(value.sent))
			return new Set(value.sent.filter((v) => typeof v === "string"));
	} catch {
		// 読めない記録は無いものとし、もう一度送る。受け取る側は冪等である。
	}
	return new Set();
}

async function writeSent(homeDir: string, sent: Set<string>): Promise<void> {
	const path = sentPath(homeDir);
	await mkdir(cloudDir(homeDir), { recursive: true, mode: 0o700 });
	const state: SentState = { version: 1, sent: [...sent] };
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
	await rename(temporary, path);
}

type Transport = {
	endpoint: URL;
	ingestKey: string;
	fetch: Fetch;
	sleep: (ms: number) => Promise<void>;
};

async function sendNew<T>(
	path: string,
	elements: readonly T[],
	sent: Set<string>,
	send: (elements: readonly T[]) => Promise<ElementsResult>,
): Promise<ElementsResult> {
	const pending = elements.filter((e) => !sent.has(fingerprint(path, e)));
	if (pending.length === 0) return { kind: "done" };
	const result = await send(pending);
	if (result.kind === "done")
		for (const element of pending) sent.add(fingerprint(path, element));
	return result;
}

// 登録、作業位置、session importの順に送る。登録はWorkspace用のkeyでも受け付けられ、Sessionを先に作るためである。
async function sendAll(
	elements: Elements,
	transport: Transport,
	sent: Set<string>,
): Promise<ElementsResult> {
	const registered = await sendNew(
		"v1/sessions",
		elements.registrations,
		sent,
		(registrations) => sendRegistrations({ ...transport, registrations }),
	);
	if (registered.kind !== "done") return registered;
	const located = await sendNew(
		"v1/sessions/locations",
		elements.locations,
		sent,
		(locations) => sendWorkLocations({ ...transport, locations }),
	);
	if (located.kind !== "done") return located;
	return sendNew("v1/imports/sessions", elements.imports, sent, (sessions) =>
		sendSessions({
			...transport,
			sessions,
			record: async () => {},
		}).then((result) =>
			result.kind === "done" || result.kind === "unauthorized"
				? result
				: { kind: "failed" },
		),
	);
}

/**
 * agent-coverage.md「Codexのcloud」: cloudの動作の印があるVMで、rolloutからsession registration、作業位置とcommit、session
 * importと同じ項目を、buildの既定のingestへ`HARNESSFORCE_INGEST_KEY`の値をそのまま付けて送る。keychainと
 * `HARNESSFORCE_ENDPOINT`は読まない。どの失敗でもtaskを止めない。
 */
export async function collectOnce(
	options: CollectOptions,
	deps: CollectDeps,
): Promise<CollectOutcome> {
	const marker = await readMarker(deps.homeDir);
	if (!marker) return "not-cloud";
	const endpoint = cloudIngestBaseFor(deps.defaultUrl);
	if (!endpoint) return "no-destination";
	const ingestKey = deps.env[INGEST_KEY_VARIABLE];
	if (!ingestKey) {
		deps.stderr(`${MESSAGES.noKey}\n`);
		return "no-key";
	}
	if (await deps.isUnsupported()) return "unsupported";
	const sessions = await readSessions(codexHomeOf(deps.env, deps.homeDir));
	const locator = createLocator(deps.git);
	const elements = noElements();
	for (const session of sessions) {
		const own = await elementsOf(session, locator);
		elements.registrations.push(...own.registrations);
		elements.locations.push(...own.locations);
		elements.imports.push(...own.imports);
	}
	if (options.postCommit) {
		const own = await postCommitElements(sessions, marker, deps, locator);
		elements.registrations.push(...own.registrations);
		elements.locations.push(...own.locations);
	}
	const sent = await readSent(deps.homeDir);
	const result = await sendAll(
		elements,
		{ endpoint, ingestKey, fetch: deps.fetch, sleep: deps.sleep },
		sent,
	);
	await writeSent(deps.homeDir, sent).catch(() => undefined);
	if (result.kind === "unauthorized") {
		deps.stderr(`${MESSAGES.unauthorized}\n`);
		return "unauthorized";
	}
	return result.kind === "done" ? "sent" : "failed";
}
