import { isIssueIdentifier } from "@harnessforce/agent-core/issue";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import type { Agent } from "../allow/choices.js";
import type { Decision } from "../allow/decide.js";
import { decideHereWithCopies } from "../allow/engine.js";
import { notStartedLine } from "../allow/messages.js";
import { type AccessMessages, verifyCliAccess } from "../credentials/access.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { Keychain } from "../credentials/keychain.js";
import { keychainUnavailableMessage } from "../shared/messages.js";
import { runUntilStop, stopWith } from "../shared/stop.js";
import { printable } from "../shared/terminal.js";
import { resolveLaunchContext } from "./context.js";
import { type IssueCandidate, resolveIssue } from "./issues.js";
import { buildLaunch, type Launch, resourceAttributes } from "./launch.js";
import {
	launchFailedMessage,
	RUN_MESSAGES,
	type RunMessage,
} from "./messages.js";

export type LaunchOutcome =
	| { kind: "exited"; code: number }
	| { kind: "failed" };

export type RunDeps = {
	env: Env;
	keychain: Keychain;
	fetch: Fetch;
	stderr: (text: string) => void;
	homeDir: string;
	managedDir: string;
	// 組織が配る`/etc/harnessforce/managed.json`の場所。読まない端末ではundefined。
	managedFile: string | undefined;
	defaultUrl: string;
	cwd: string;
	git: RunGit;
	now: () => Date;
	platform: NodeJS.Platform;
	launch: (launch: Launch) => Promise<LaunchOutcome>;
	sleep: (ms: number) => Promise<void>;
	// 起動し直す前に取り除いたNode.jsの実行時の変数。agentの環境へだけ戻す。
	restoredEnv: Record<string, string>;
};

export type RunArgs = {
	issue: string;
	agent: string;
	agentArgs: readonly string[];
};

const stop = (message: RunMessage): never => stopWith(RUN_MESSAGES[message]);

// 候補の識別子とタイトルはIssueの提供元の外部の利用者が書きうる。
function candidateList(candidates: readonly IssueCandidate[]): string {
	const lines = candidates.map(
		({ identifier, title }) => `${printable(identifier)}  ${printable(title)}`,
	);
	return [RUN_MESSAGES.candidatesHeader, ...lines].join("\n");
}

const ACCESS_MESSAGES: AccessMessages = {
	keychainUnavailable: RUN_MESSAGES.keychainUnavailable,
	loginRequired: RUN_MESSAGES.loginRequired,
	destinationMismatch: RUN_MESSAGES.destinationMismatch,
	invalidUrl: RUN_MESSAGES.invalidUrl,
	apiTokenMissing: RUN_MESSAGES.issueLoginRequired,
};

// agentのcommandのbasenameから、判定するagentを決める。どちらでもないcommandは、agentに依らない判定にする。
function agentOf(command: string): Agent | undefined {
	const name = (command.split(/[\\/]/).pop() ?? "")
		.toLowerCase()
		.replace(/\.(exe|cmd)$/, "");
	if (name === "claude") return "claude_code";
	return name === "codex" ? "codex" : undefined;
}

// 現在のdirectoryのrepositoryを、hookとhelperと同じ規則で判定する。`send`でなければagentを起動しない
// （client-collection-control.md「Issueを指した送信」: Issueの指定は許可を広げない）。
async function decideOrStop(
	args: RunArgs,
	deps: RunDeps,
): Promise<Decision & { workspaceId: string }> {
	if (!(await deps.keychain.isAvailable().catch(() => false)))
		stopWith(
			keychainUnavailableMessage(
				deps.keychain,
				RUN_MESSAGES.keychainUnavailable,
			),
		);
	const decision = await decideHereWithCopies(
		{
			...deps,
			now: () => deps.now().getTime(),
			isClientUnsupported: false,
			spawnBackground: () => {},
		},
		deps.cwd,
		agentOf(args.agent),
	);
	const { workspaceId } = decision;
	if (decision.result === "not_logged_in") stop("loginRequired");
	if (decision.result !== "send" || workspaceId === undefined)
		return stopWith(notStartedLine(decision));
	return { ...decision, workspaceId };
}

async function prepareLaunch(args: RunArgs, deps: RunDeps): Promise<Launch> {
	const decision = await decideOrStop(args, deps);
	// correlation.md「CLI」の確かめる順。Workspaceは、判定で決めたものを使う。
	const { workspaceId, ingestEndpoint, readApiBase, accessToken } =
		await verifyCliAccess(deps, ACCESS_MESSAGES, decision.workspaceId);

	// 手順1: Issueの解決。
	if (!isIssueIdentifier(args.issue)) stop("invalidIssue");
	// sessionは、access tokenの期限切れと401でrefreshしたtokenへAuthorizationを置き換える。
	const readFetch = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId,
		readBase: readApiBase,
		fetch: deps.fetch,
		now: () => deps.now().getTime(),
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	}).authorizedFetch(deps.fetch);
	const resolution = await resolveIssue(
		readApiBase,
		args.issue,
		accessToken,
		readFetch,
	);
	// 401はrefreshしても使えるaccess tokenを得られなかった場合だけ届く。
	if (resolution.kind === "unauthorized") stop("loginExpired");
	if (resolution.kind === "failed") stop("issueFailed");
	if (resolution.kind === "candidates") {
		if (resolution.candidates.length === 0) stop("noMatch");
		stopWith(candidateList(resolution.candidates));
	}
	if (resolution.kind !== "resolved") return stop("issueFailed");
	// IssueのProjectが、repositoryの割り当てられたProjectと違えば起動しない。
	const repositoryProject = decision.project?.key;
	if (
		resolution.projectKey !== undefined &&
		repositoryProject !== undefined &&
		resolution.projectKey !== repositoryProject
	)
		stopWith(
			notStartedLine({
				...decision,
				result: "issue_project_mismatch",
				issueProjectKey: resolution.projectKey,
			}),
		);

	// 手順2: 起動する前に分かる値。
	const context = await resolveLaunchContext({
		cwd: deps.cwd,
		git: deps.git,
		homeDir: deps.homeDir,
		managedDir: deps.managedDir,
		env: deps.env,
		now: deps.now,
	});

	return buildLaunch({
		agent: args.agent,
		args: args.agentArgs,
		issueIdentifier: args.issue,
		resourceAttributes: resourceAttributes(
			{ issueIdentifier: args.issue, ...context },
			deps.env.OTEL_RESOURCE_ATTRIBUTES,
		),
		// 手順3のshellの環境は、実行時の変数を取り除く前の環境とする。
		shellEnv: { ...deps.env, ...deps.restoredEnv },
		workspaceId,
		ingestEndpoint,
		platform: deps.platform,
	});
}

// correlation.md「CLI」の`harnessforce run --issue <識別子> -- <agent> [args]`。
export function runIssue(args: RunArgs, deps: RunDeps): Promise<number> {
	return runUntilStop(async () => {
		const outcome = await deps.launch(await prepareLaunch(args, deps));
		if (outcome.kind === "exited") return outcome.code;
		deps.stderr(`${launchFailedMessage(args.agent)}\n`);
		return 1;
	}, deps.stderr);
}

// client-updates.md「送信の停止」: CLIの版が対応外の間は、Issueを解決せず、Harnessforceのための環境を付けずにagentを起動する。
export async function runWithoutHarnessforce(
	args: RunArgs,
	deps: Pick<RunDeps, "env" | "restoredEnv" | "launch" | "stderr">,
): Promise<number> {
	const env = Object.fromEntries(
		Object.entries({ ...deps.env, ...deps.restoredEnv }).filter(
			(entry): entry is [string, string] => entry[1] !== undefined,
		),
	);
	const outcome = await deps.launch({
		command: args.agent,
		args: [...args.agentArgs],
		env,
	});
	if (outcome.kind === "exited") return outcome.code;
	deps.stderr(`${launchFailedMessage(args.agent)}\n`);
	return 1;
}
