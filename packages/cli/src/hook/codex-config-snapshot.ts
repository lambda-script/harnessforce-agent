import { COLLECT_BUDGET_MS } from "@harnessforce/agent-core/config/collect";
import {
	type KeyedDestination as Destination,
	postItem,
	type SendOutcome,
} from "@harnessforce/agent-core/ingest";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import {
	readSessionRules,
	snapshotRules,
} from "@harnessforce/agent-core/repository-rules/snapshot";
import type { Env, Fetch } from "@harnessforce/agent-core/types";
import { resolveProjectRoot } from "@harnessforce/agent-core/vcs";
import { configDirOf } from "../config/scopes.js";
import { collectCodexConfig } from "./codex-config.js";

export type CodexSnapshotDeps = {
	env: Env;
	homeDir: string;
	codexManagedDir: string | undefined;
	now: () => Date;
	git: RunGit;
	fetch: Fetch;
	stderr: (text: string) => void;
	managedFile: string | undefined;
	spawnBackground: (args: readonly string[]) => void;
};

/**
 * correlation.md「Codexのhook」: Codexの構成のconfig snapshotを送る。gitのrepositoryの外でも送り、componentsが0件なら送らない。
 * 送らなかった場合はundefinedを返す。
 */
export async function sendCodexConfigSnapshot(
	sessionId: string,
	cwd: string,
	destination: Destination,
	deps: CodexSnapshotDeps,
): Promise<SendOutcome | undefined> {
	// 収集の開始はproject rootを求める前とする（correlation.md「構成の収集」）。
	const startedMs = deps.now().getTime();
	const projectRoot = await resolveProjectRoot(cwd, deps.git);
	const [result, repository] = await Promise.all([
		collectCodexConfig({
			projectRoot,
			homeDir: deps.homeDir,
			managedDir: deps.codexManagedDir,
			env: deps.env,
			isExpired: () => deps.now().getTime() - startedMs > COLLECT_BUDGET_MS,
		}),
		// 規則を読めなくても、構成は送る。
		readSessionRules({
			cwd,
			homeDir: deps.homeDir,
			organizationFile: deps.managedFile,
			configDir: configDirOf("codex", deps.env, deps.homeDir),
			git: deps.git,
		}).catch(() => undefined),
	]);
	// catch-layers.md「規則を作る処理」: hookの外のprocessとして起動し、終わりを待たない。
	if (repository?.isStale)
		deps.spawnBackground(["rules", "build", "--agent", "codex", "--cwd", cwd]);
	if (result.kind === "skipped") {
		deps.stderr(`harnessforce: config snapshot skipped (${result.reason})\n`);
		return undefined;
	}
	if (result.components.length === 0) return undefined;
	const outcome = await postItem(
		destination,
		"v1/config-snapshots",
		{
			agent: "codex",
			agent_session_id: sessionId,
			components: result.components,
			...snapshotRules(repository?.rules, result.components),
		},
		deps.fetch,
	);
	if (outcome.kind === "failed")
		deps.stderr(`harnessforce: config snapshot failed (${outcome.reason})\n`);
	return outcome;
}
