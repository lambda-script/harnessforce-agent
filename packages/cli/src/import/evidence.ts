// session-scope.md「import」: 記録の行から取り出す作業の証拠。行のcwdと、その時点のbranch（Claude Codeの`gitBranch`）か、
// `git commit`の要約の行の短いSHAだけを持ち、commandの出力の他の部分を持たない。

export type SummaryCommit = {
	shortSha: string;
	// 要約の行のbranch。detached HEADでは無い。作業位置の組を他に持たないrepositoryの組を補うためだけに使う。
	branch?: string;
};

export type EvidenceRow = {
	cwd: string;
	// 行の時刻（epochのmillisecond）。
	ms: number;
	branch?: string;
	commit?: SummaryCommit;
};

// 要約の行の形（claude-code.md「Bashのtoolの結果と`git commit`の要約の行」）:
// `[main bff92c4] subject`、`[topic/x 4f172d5] subject`、`[main (root-commit) b401e46] subject`、`[detached HEAD 32315aa] subject`。
const SUMMARY =
	/^\[(detached HEAD|[^\s\]]+)(?: \(root-commit\))? ([0-9a-f]{7,64})\](?: |$)/;

/** commandの出力のうち、行頭の`git commit`の要約の行だけを読み、短いSHAとbranchを返す。他の行は読まない。 */
export function commitSummaries(output: string): SummaryCommit[] {
	const commits: SummaryCommit[] = [];
	for (const line of output.split("\n")) {
		const match = SUMMARY.exec(line);
		if (!match) continue;
		const [, branch, shortSha] = match;
		if (branch === undefined || shortSha === undefined) continue;
		commits.push(
			branch === "detached HEAD" ? { shortSha } : { shortSha, branch },
		);
	}
	return commits;
}

/**
 * 作業の証拠の行を、同じ内容が続く行を1つにまとめながら集める。cwdを移した直後の行は、移る前のworktreeの`gitBranch`を
 * 持つことがある（claude-code.md「各行のbranch」）ため、移った後は、branchが移る前の値から変わるまで、その値を使わない。
 */
export class EvidenceRows {
	readonly rows: EvidenceRow[] = [];
	private lastCwd: string | undefined;
	private lastBranch: string | undefined;
	private staleBranch: string | undefined;

	addLocation(cwd: string, ms: number, branch: string | undefined): void {
		if (this.lastCwd !== undefined && cwd !== this.lastCwd)
			this.staleBranch = this.lastBranch;
		this.lastCwd = cwd;
		this.lastBranch = branch;
		const isStale = branch !== undefined && branch === this.staleBranch;
		if (branch !== this.staleBranch) this.staleBranch = undefined;
		const usable = isStale ? undefined : branch;
		const last = this.rows.at(-1);
		if (
			last &&
			last.commit === undefined &&
			last.cwd === cwd &&
			last.branch === usable
		)
			return;
		this.rows.push({
			cwd,
			ms,
			...(usable === undefined ? {} : { branch: usable }),
		});
	}

	addCommit(cwd: string, ms: number, commit: SummaryCommit): void {
		this.rows.push({ cwd, ms, commit });
	}
}
