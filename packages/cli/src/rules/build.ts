import { mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
	COLLECT_BUDGET_MS,
	collectConfig,
} from "@harnessforce/agent-core/config/collect";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { collectRuleInputs } from "@harnessforce/agent-core/repository-rules/inputs";
import {
	lockRules,
	type RulesState,
	readRulesState,
	rulesStatePath,
	writeRulesState,
} from "@harnessforce/agent-core/repository-rules/store";
import { isRepositoryRulesOn } from "@harnessforce/agent-core/repository-rules/switch";
import type { Env } from "@harnessforce/agent-core/types";
import { resolveWorkTree } from "@harnessforce/agent-core/vcs";
import type { Agent } from "../allow/choices.js";
import { configDirOf } from "../config/scopes.js";
import { collectCodexConfig } from "../hook/codex-config.js";
import { askAgent, RULES_BUILD_ENV, type RunRulesAgent } from "./agents.js";
import { rulesFrom } from "./answer.js";
import { rulesPrompt } from "./prompt.js";

export type RulesBuildDeps = {
	env: Env;
	homeDir: string;
	cwd: string;
	managedDir: string;
	managedFile: string | undefined;
	codexManagedDir: string | undefined;
	// agentを起動する空のdirectoryを置く場所。repositoryの設定とhookを読ませないためである。
	hookTmpDir: string;
	hookGit: RunGit;
	now: () => Date;
	runRulesAgent: RunRulesAgent;
	stderr: (text: string) => void;
};

export type RulesArgs = { agent: Agent; cwd?: string };

// `--cwd`は、hookがsessionのrepositoryを渡す。無ければcommandを実行したdirectory。
export function parseRulesArgs(args: readonly string[]): RulesArgs | undefined {
	const [action, option, agent, cwdOption, cwd, ...extra] = args;
	if (action !== "build" || option !== "--agent" || extra.length > 0)
		return undefined;
	if (agent !== "claude_code" && agent !== "codex") return undefined;
	if (cwdOption === undefined) return { agent };
	return cwdOption === "--cwd" && cwd && isAbsolute(cwd)
		? { agent, cwd }
		: undefined;
}

// 検出器を結ぶ、repositoryのruleの識別子（config snapshotと同じもの）。
async function ruleIdsOf(
	agent: Agent,
	projectRoot: string,
	deps: RulesBuildDeps,
): Promise<string[]> {
	const startedMs = deps.now().getTime();
	const options = {
		projectRoot,
		homeDir: deps.homeDir,
		env: deps.env,
		isExpired: () => deps.now().getTime() - startedMs > COLLECT_BUDGET_MS,
	};
	const result =
		agent === "codex"
			? await collectCodexConfig({
					...options,
					managedDir: deps.codexManagedDir,
				})
			: await collectConfig({ ...options, managedDir: deps.managedDir });
	if (result.kind !== "collected") return [];
	return result.components
		.filter((c) => c.kind === "rule" && c.source === "repository")
		.map((c) => c.id);
}

/**
 * catch-layers.md「規則を作る処理」。止めた端末、gitの外、同じ入力、同じrepositoryで実行中なら何もせず0で終える。
 * 検証を通らない応答は捨てて、前の規則を残す。
 */
export async function rulesBuild(
	{ agent, cwd }: RulesArgs,
	deps: RulesBuildDeps,
): Promise<number> {
	if (deps.env[RULES_BUILD_ENV]) return 0;
	const isOn = await isRepositoryRulesOn({
		homeDir: deps.homeDir,
		organizationFile: deps.managedFile,
		configDir: configDirOf(agent, deps.env, deps.homeDir),
	});
	if (!isOn) return 0;
	const workTree = await resolveWorkTree(cwd ?? deps.cwd, deps.hookGit);
	if (!workTree) return 0;
	const inputs = await collectRuleInputs(workTree, deps.hookGit);
	if (!inputs) return 0;
	const statePath = rulesStatePath(deps.homeDir, workTree);
	const release = await lockRules(statePath, deps.now());
	if (!release) return 0;
	try {
		// lockを取った後に読む。直前に終わったbuildの結果を見るためである。
		const previous = await readRulesState(statePath);
		if (previous?.attempted_hash === inputs.hash) return 0;
		const ruleIds = await ruleIdsOf(agent, workTree, deps);
		const directory = await mkdtemp(join(deps.hookTmpDir, "hf-rules-"));
		const reply = await askAgent(
			agent,
			rulesPrompt(inputs.files, ruleIds),
			directory,
			deps.runRulesAgent,
		).finally(() => rm(directory, { recursive: true, force: true }));
		const built =
			reply.text === undefined || reply.sessionId === undefined
				? undefined
				: rulesFrom(
						reply.text,
						{
							built_at: deps.now().toISOString(),
							input_hash: inputs.hash,
							built_by: { agent, agent_session_id: reply.sessionId },
						},
						new Set(ruleIds),
					);
		// agentが利用枠を使った入力は、結果によらず起動し直さない。起動に失敗した入力は次のsessionでもう一度試す。
		if (reply.isSpent) {
			const state: RulesState = built
				? { attempted_hash: inputs.hash, ...built }
				: { ...previous, attempted_hash: inputs.hash };
			await writeRulesState(statePath, state);
		}
		if (built) return 0;
		deps.stderr(
			reply.text === undefined
				? "harnessforce: the agent did not answer\n"
				: "harnessforce: the answer of the agent does not match the rules schema, so it was discarded\n",
		);
		return 1;
	} finally {
		await release();
	}
}
