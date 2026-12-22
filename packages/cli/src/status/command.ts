import { vulnerableNodeLine } from "@harnessforce/agent-core/node-security";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { normalizeRepository } from "@harnessforce/semconv";
import { summarizeHolds } from "../allow/attribution.js";
import { deleteCopy, writeCopy } from "../allow/copy.js";
import { decideHere, reapplyHeld } from "../allow/engine.js";
import {
	dueLegacyNotice,
	markLegacyNoticeShown,
} from "../allow/legacy-notice.js";
import { type AccessMessages, verifyCliAccess } from "../credentials/access.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { Keychain } from "../credentials/keychain.js";
import { givenTwice, unexpectedArgument } from "../help.js";
import {
	fetchOnboarding,
	listAssignedRepositories,
	type OnboardingStep,
	type ReadOutcome,
} from "../import/read-api.js";
import type { AgentRun } from "../shared/agent-plugins.js";
import { fixedCliContext } from "../shared/fixed-cli.js";
import { localeOf } from "../shared/locale.js";
import {
	DESTINATION_MISMATCH_MESSAGE,
	LOGIN_MESSAGES,
	NOT_LOGGED_IN_MESSAGE,
} from "../shared/messages.js";
import { stalePluginLine } from "../shared/plugin-minimum.js";
import { runUntilStop, stopMessage, stopWith } from "../shared/stop.js";
import { printable } from "../shared/terminal.js";
import {
	type AgentVersionReader,
	outdatedAgentLine,
	readOutdatedAgents,
} from "./agent-versions.js";
import {
	type CodexHooksReader,
	codexHookTrustLines,
	readCodexHookTrust,
} from "./codex-hooks.js";
import { collectionLines, readCollectionStatus } from "./collection.js";
import { forwarderLine } from "./forwarder.js";
import { heldJson, heldLines } from "./held.js";
import { checkHookCli, type HookCliReader } from "./hook-cli.js";
import {
	readRepositoryServerStatus,
	repositoryServerLines,
} from "./repository.js";
import { readSendingLine } from "./sending.js";

export type StatusDeps = {
	env: Env;
	keychain: Keychain;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	fetch: Fetch;
	homeDir: string;
	defaultUrl: string;
	cwd: string;
	git: RunGit;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
	agentVersion: AgentVersionReader;
	codexHooks: CodexHooksReader;
	// `claude plugin list`で、版を渡さない古いpluginの版を読む。
	agentRun: AgentRun;
	platform: NodeJS.Platform;
	// pluginのhookと同じ規則で見つけるCLI（onboarding.md「harnessforce status」の「hookが使うCLI」）。
	hookCli: HookCliReader;
	managedDir: string;
	// 組織が配る`/etc/harnessforce/managed.json`の場所。読まない端末ではundefined。
	managedFile: string | undefined;
	cliVersion: string;
	// このCLIを起動したNode.jsの版。修正前の版なら、その1行を示す。
	nodeVersion: string;
};

// onboarding.md「harnessforce status」の文言。ログインの期限切れはharnessforce importと同じ文言。
const MESSAGES = {
	failed:
		"Could not read the Harnessforce status because communication with Harnessforce failed. Try again.",
	loginExpired: "Your login has expired. Run `harnessforce login`",
} as const;

// Harnessforceから読めなかった終端。端末の状態だけで決まる終端（loginしていない、など）と違い、失敗として1で終える。
const READ_FAILURES: ReadonlySet<string> = new Set(Object.values(MESSAGES));

const ACCESS_MESSAGES: AccessMessages = {
	keychainUnavailable: LOGIN_MESSAGES.keychainUnavailable,
	loginRequired: NOT_LOGGED_IN_MESSAGE,
	destinationMismatch: DESTINATION_MISMATCH_MESSAGE,
	invalidUrl: LOGIN_MESSAGES.invalidUrl,
	apiTokenMissing: NOT_LOGGED_IN_MESSAGE,
};

const STEP_TITLES: Record<number, string> = {
	2: "Connect the GitHub App",
	3: "Assign repositories to a project",
	4: "Set up telemetry",
	5: "Wait for your first session",
};

const STATUS_MARKS = { done: "✓", todo: "・", unavailable: "?" } as const;

function unwrap<T>(outcome: ReadOutcome<T>): T {
	if (outcome.kind === "ok") return outcome.value;
	return stopWith(
		outcome.kind === "unauthorized" ? MESSAGES.loginExpired : MESSAGES.failed,
	);
}

// client-collection-control.md「写しの鮮度」: 一覧の取得が401を返したWorkspaceの写しは消す。
async function forgetUnauthorizedCopy<T>(
	homeDir: string,
	workspaceId: string,
	outcome: ReadOutcome<T>,
): Promise<ReadOutcome<T>> {
	if (outcome.kind === "unauthorized")
		await deleteCopy(homeDir, workspaceId).catch(() => {});
	return outcome;
}

// `origin`のremoteだけを見る（最初のremoteへは代えない）。repositoryの外、originが無い、正規化できないURLはundefined。
async function originRepository(
	cwd: string,
	git: RunGit,
): Promise<string | undefined> {
	const url = await git(cwd, ["remote", "get-url", "origin"]);
	return url === undefined ? undefined : normalizeRepository(url);
}

function stepLine(step: OnboardingStep): string {
	const parts = [STATUS_MARKS[step.status], STEP_TITLES[step.step]];
	if (step.status === "todo") parts.push(printable(step.url));
	return parts.join(" ");
}

const allowDepsOf = (deps: StatusDeps) => ({
	...deps,
	isClientUnsupported: false,
	spawnBackground: () => {},
});

async function runStatus(json: boolean, deps: StatusDeps): Promise<number> {
	const access = await verifyCliAccess(deps, ACCESS_MESSAGES);
	const readFetch = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId: access.workspaceId,
		readBase: access.readApiBase,
		fetch: deps.fetch,
		now: deps.now,
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	}).authorizedFetch(deps.fetch);
	// agentの起動（それぞれ上限1秒）を、Harnessforceへの読み取りと並べて待つ。
	const outdatedAgents = readOutdatedAgents(deps.agentVersion);
	const stalePlugin = stalePluginLine(deps).catch(() => undefined);
	const codexHooks = readCodexHookTrust(deps);
	const onboarding = unwrap(
		await fetchOnboarding(access.readApiBase, access.accessToken, readFetch),
	);
	const name = await originRepository(deps.cwd, deps.git);
	// remoteのURLは送らず、接続済みの一覧（別名を含む）と手元で照らし合わせる。取得した一覧は許可の写しにして、
	// 下の判定がこの行と同じ一覧を見るようにする。
	const assigned =
		name === undefined
			? undefined
			: unwrap(
					await forgetUnauthorizedCopy(
						deps.homeDir,
						access.workspaceId,
						await listAssignedRepositories(
							access.readApiBase,
							access.accessToken,
							readFetch,
						),
					),
				);
	if (assigned)
		await writeCopy(
			deps.homeDir,
			access.workspaceId,
			assigned,
			deps.now(),
		).catch(() => {});
	const repository =
		name === undefined || assigned === undefined
			? null
			: {
					name,
					connected: assigned.some((item) => item.repository === name),
				};
	const outdated_agents = await outdatedAgents;
	const hook = await checkHookCli({
		context: fixedCliContext(deps),
		cwd: deps.cwd,
		readHookCli: deps.hookCli,
	});
	const allowDeps = allowDepsOf(deps);
	// 判定の前に読む。もう待たれていない送った依頼を消してから、判定の表の次の行を示すためである。
	const server = await readRepositoryServerStatus(
		allowDeps,
		access.workspaceId,
	).catch(() => undefined);
	const collection = await readCollectionStatus(allowDeps);
	// 取得し直した写しで保留に判定を当て直してから、残った件数を示す。
	await reapplyHeld(allowDeps).catch(() => undefined);
	const held = await summarizeHolds(deps.homeDir, deps.now()).catch(() => []);
	if (json) {
		// stdoutはJSONの1つのobjectだけとし、書き換えの行はstderrへ書く。
		if (hook.rewritten) deps.stderr(`${hook.rewritten}\n`);
		const codex_hooks = await codexHooks;
		deps.stdout(
			`${JSON.stringify({
				...onboarding,
				repository,
				outdated_agents,
				codex_hooks,
				hook_cli: hook.hookCli,
				otel_headers_helper: hook.otelHeadersHelper,
				collection: collection.status,
				repository_status: server ?? null,
				held: heldJson(held),
			})}\n`,
		);
		return 0;
	}
	// Memberの未完了の手順2と3（admin_steps）も、自分の手順と同じ形で番号の順に並べる。
	const lines = [...(onboarding.admin_steps ?? []), ...onboarding.steps]
		.sort((a, b) => a.step - b.step)
		.map(stepLine);
	const forwarder = await forwarderLine(deps);
	// この仕様より前の端末へ、選び直す手順を1回だけ示す（client-collection-control.md「既存の端末の更新」）。
	const legacy = await dueLegacyNotice(deps.homeDir, "status").catch(
		() => undefined,
	);
	if (legacy)
		await markLegacyNoticeShown(deps.homeDir, "status").catch(() => undefined);
	const repositoryLine =
		repository &&
		`This repository (${repository.name}) is ${repository.connected ? "assigned" : "not assigned"} to a project`;
	deps.stdout(
		`${[
			`${printable(onboarding.workspace_name)} (${onboarding.role})`,
			...lines,
			...(server
				? repositoryServerLines(server)
				: repositoryLine
					? [repositoryLine]
					: []),
			collection.sendingLine,
			...collectionLines(
				collection.status,
				collection.decision,
				collection.hasPreset,
			),
			...heldLines(held, localeOf(deps.env)),
			...(forwarder ? [forwarder] : []),
			...(legacy ? [legacy] : []),
			...codexHookTrustLines(await codexHooks),
			...outdated_agents.map(outdatedAgentLine),
			...[vulnerableNodeLine(deps.nodeVersion)].filter(
				(line) => line !== undefined,
			),
			...[await stalePlugin].filter((line) => line !== undefined),
			...(hook.rewritten ? [hook.rewritten] : []),
			...hook.lines,
		].join("\n")}\n`,
	);
	return 0;
}

export type StatusArgs = { json: boolean };

// `harnessforce status [--json]`の引数。受け付けない形はその理由。
export function parseStatusArgs(args: readonly string[]): StatusArgs | string {
	const [first, second] = args;
	if (first === undefined) return { json: false };
	if (first !== "--json") return unexpectedArgument(first);
	if (second === "--json") return givenTwice(second);
	if (second !== undefined) return unexpectedArgument(second);
	return { json: true };
}

// onboarding.md「harnessforce status」。Harnessforceへは読み取りだけで、端末へはhookが使うCLIの修復だけを書く。
// 終了コードは手順の完了によらず0。loginしていない、またはkeychainを読めない端末でも、何を送るかの1行は端末のfileだけで決まるため、
// 示して0で終える。`--json`は従来どおり失敗する: 配布済みのCodexのsetup skillが、その失敗でloginしていない端末を見分ける。
export function statusCommand(
	{ json }: StatusArgs,
	deps: StatusDeps,
): Promise<number> {
	return runUntilStop(async () => {
		try {
			return await runStatus(json, deps);
		} catch (error) {
			const stopped = stopMessage(error);
			if (json || stopped === undefined) throw error;
			const allowDeps = allowDepsOf(deps);
			const line = await readSendingLine(allowDeps, (agent) =>
				decideHere(allowDeps, deps.cwd, agent),
			);
			const trust = codexHookTrustLines(await readCodexHookTrust(deps));
			deps.stdout(`${[line, ...trust].join("\n")}\n`);
			if (READ_FAILURES.has(stopped)) throw error;
			deps.stderr(`${stopped}\n`);
			return 0;
		}
	}, deps.stderr);
}
