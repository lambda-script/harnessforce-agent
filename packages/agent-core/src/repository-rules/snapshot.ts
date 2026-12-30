import {
	REPOSITORY_RULES_MAX_BYTES,
	type RepositoryRules,
} from "@harnessforce/semconv";
import type { ConfigComponent } from "../config/component.js";
import type { RunGit } from "../process/git.js";
import { resolveWorkTree } from "../vcs.js";
import { collectRuleInputs } from "./inputs.js";
import { readRulesState, rulesStatePath } from "./store.js";
import { isRepositoryRulesOn } from "./switch.js";

export type SessionRulesOptions = {
	cwd: string;
	homeDir: string;
	organizationFile: string | undefined;
	configDir: string;
	git: RunGit;
};

export type SessionRules = {
	// sessionのrepositoryの規則。まだ無ければ省略。
	rules?: RepositoryRules;
	// 入力が前に作ったときと違い、`harnessforce rules build`を起動する。
	isStale: boolean;
};

/** sessionの開始で、送る規則と、作り直すかを決める。止めた端末とgitのrepositoryの外ではundefined。 */
export async function readSessionRules({
	cwd,
	homeDir,
	organizationFile,
	configDir,
	git,
}: SessionRulesOptions): Promise<SessionRules | undefined> {
	if (!(await isRepositoryRulesOn({ homeDir, organizationFile, configDir })))
		return undefined;
	const workTree = await resolveWorkTree(cwd, git);
	if (!workTree) return undefined;
	const [state, inputs] = await Promise.all([
		readRulesState(rulesStatePath(homeDir, workTree)),
		collectRuleInputs(workTree, git),
	]);
	return {
		...(state?.rules === undefined ? {} : { rules: state.rules }),
		isStale: inputs !== undefined && inputs.hash !== state?.attempted_hash,
	};
}

/**
 * config snapshotに載せる規則。検出器を持つruleは、そのsnapshotのruleの識別子だけを残す。上限を超える規則は
 * serverが拒否するため載せない（semantic-conventions.md「Config snapshot」）。
 */
export function snapshotRules(
	rules: RepositoryRules | undefined,
	components: readonly ConfigComponent[],
): { repository_rules?: RepositoryRules } {
	if (!rules) return {};
	const ids = new Set(
		components.filter((c) => c.kind === "rule").map((c) => c.id),
	);
	const sent = {
		...rules,
		detector_rules: rules.detector_rules.filter((id) => ids.has(id)),
	};
	return Buffer.byteLength(JSON.stringify(sent)) > REPOSITORY_RULES_MAX_BYTES
		? {}
		: { repository_rules: sent };
}
