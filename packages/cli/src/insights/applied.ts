import { readFile } from "node:fs/promises";
import { hashFileContent } from "@harnessforce/agent-core/config/canonical";
import {
	type Collected,
	collectAt,
	collectCodexAt,
	type SnapshotDeps,
} from "./config-snapshot.js";
import { changesHookScript, type ProposalRecord } from "./proposals.js";

// 無い、または読めないfileは未検出とする。
const hasExpectedContent = (proposal: ProposalRecord) =>
	readFile(proposal.path).then(
		(content) => hashFileContent(content) === proposal.expected_hash,
		() => false,
	);

// improvement-loop.md「適用」: 現在の構成に、記録のcomponentと期待する内容のhashがあれば適用を検出する。
// 一度検出した提案は検出したままとする。収集が失敗した実行では判定しない。記録の`agent`の構成の収集で集める。
export async function detectApplied(
	proposals: readonly ProposalRecord[],
	snapshot: SnapshotDeps,
): Promise<ProposalRecord[]> {
	const byRoot = new Map<string, Promise<Collected>>();
	const collect = (agent: ProposalRecord["agent"], root: string) => {
		const key = `${agent}\0${root}`;
		const cached =
			byRoot.get(key) ??
			(agent === "codex"
				? collectCodexAt(root, snapshot)
				: collectAt(root, snapshot));
		byRoot.set(key, cached);
		return cached;
	};
	const hasExpectedComponent = async (proposal: ProposalRecord) => {
		const { component } = proposal;
		if (component === null) return false;
		const collected = await collect(
			proposal.agent,
			proposal.project_root ?? snapshot.homeDir,
		);
		return (
			collected.kind === "collected" &&
			collected.components.some(
				(c) =>
					c.kind === component.kind &&
					c.source === component.source &&
					c.id === component.id &&
					c.hash === proposal.expected_hash,
			)
		);
	};
	const detected: ProposalRecord[] = [];
	for (const proposal of proposals) {
		if (!proposal.detects_applied || proposal.applied_detected_at !== null) {
			detected.push(proposal);
			continue;
		}
		const isApplied = changesHookScript(proposal)
			? await hasExpectedContent(proposal)
			: await hasExpectedComponent(proposal);
		detected.push(
			isApplied
				? {
						...proposal,
						applied_detected_at: new Date(snapshot.now()).toISOString(),
					}
				: proposal,
		);
	}
	return detected;
}
