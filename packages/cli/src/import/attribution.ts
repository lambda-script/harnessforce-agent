import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { EvidenceRow } from "@harnessforce/agent-core/transcript-evidence";
import {
	MAX_WORK_COMMITS,
	MAX_WORK_LOCATIONS,
	type SessionWorkLocation,
	type WorkCommit,
	type WorkLocationPair,
} from "@harnessforce/semconv";
import type { Agent } from "../allow/choices.js";
import type { Decision } from "../allow/decide.js";
import { type Identified, identifyRepository } from "../allow/state.js";

// session-scope.md「import」: 記録の各行のcwdのrepositoryを取り込む時点で求め、同意済みのrepositoryの行だけから作業位置と
// commitを取り出し、帰属先を「帰属先」の順で決める。

/** cwdのrepositoryと、そのrepositoryでgitを実行するdirectory。 */
export type Located = Identified & { repository: string; dir: string };

const exists = (path: string) =>
	stat(path).then(
		() => true,
		() => false,
	);

const isSameOrUnder = (path: string, base: string) => {
	const rel = relative(resolve(base), resolve(path));
	return (
		rel === "" ||
		(rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
	);
};

/**
 * cwdのrepository。cwdのdirectoryが無い（消したworktree）場合は、cwdの祖先のうち存在する最も近いdirectoryがgitのworking tree
 * の中にあり、その最上位がcwdの祖先であれば、そのrepositoryとする。`.worktrees/`の下のworktreeを消しても、親のcheckoutの
 * repositoryとして求められる。
 */
async function locate(cwd: string, git: RunGit): Promise<Located | undefined> {
	if (!isAbsolute(cwd)) return undefined;
	const direct = await identifyRepository(cwd, git);
	if (direct.repository !== undefined)
		return { ...direct, repository: direct.repository, dir: cwd };
	if (await exists(cwd)) return undefined;
	let ancestor = dirname(cwd);
	while (!(await exists(ancestor))) {
		const up = dirname(ancestor);
		if (up === ancestor) return undefined;
		ancestor = up;
	}
	const top = await git(ancestor, ["rev-parse", "--show-toplevel"]);
	if (!top || !isAbsolute(top)) return undefined;
	// gitはsymlinkを解いたpathを返す（例: /homeが/var/homeへのlinkの端末）。cwdも、残っている祖先を解いてから比べる。
	const realCwd = join(
		await realpath(ancestor).catch(() => ancestor),
		relative(ancestor, cwd),
	);
	if (!isSameOrUnder(realCwd, top)) return undefined;
	const parent = await identifyRepository(top, git);
	return parent.repository === undefined
		? undefined
		: { ...parent, repository: parent.repository, dir: top };
}

const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** 同じ入力のgitの呼び出しを1回にする。 */
export function createLocator(git: RunGit) {
	const located = new Map<string, Promise<Located | undefined>>();
	const shas = new Map<string, Promise<string | undefined>>();
	return {
		locate: (cwd: string) => {
			const cached = located.get(cwd) ?? locate(cwd, git);
			located.set(cwd, cached);
			return cached;
		},
		// 短いSHAを、取り込む時点のrepositoryで完全なSHAへ解決する。commitが無い、短いSHAが曖昧ならundefined。
		resolveSha: (dir: string, shortSha: string) => {
			const key = `${dir}\0${shortSha}`;
			const cached =
				shas.get(key) ??
				git(dir, [
					"rev-parse",
					"--verify",
					"--quiet",
					`${shortSha}^{commit}`,
				]).then((sha) =>
					sha !== undefined && COMMIT_SHA.test(sha) ? sha : undefined,
				);
			shas.set(key, cached);
			return cached;
		},
	};
}

export type Locator = ReturnType<typeof createLocator>;

export type Attribution = {
	workspaceId: string;
	projectKey: string | undefined;
	repository: string;
	// 開始時のrepositoryが帰属先か。開始時のbranchとcommitを登録の値に使える。
	isStart: boolean;
	// 帰属先のrepositoryで最初に観測したbranch。開始時のrepositoryが帰属先なら使わない。
	branch: string | undefined;
};

/** 1つのWorkspaceへ送る作業の証拠。 */
export type WorkspaceEvidence = {
	// 最後が最も新しい。
	pairs: WorkLocationPair[];
	commits: WorkCommit[];
	// commitの要約の行のbranchの組。作業位置の組を他に持たない場合だけ使う。
	summaryPairs: WorkLocationPair[];
	// そのWorkspaceで最初に観測したrepositoryとbranch（別のWorkspaceの登録の値）。
	first: { repository: string; branch: string | undefined };
};

export type SessionAttribution = {
	attribution: Attribution | undefined;
	evidence: Map<string, WorkspaceEvidence>;
	// sessionが作業の証拠を持つrepositoryと、判定が`send`でないrepositoryの判定。開始時のrepositoryを含む。
	touched: Map<string, Decision>;
	// repositoryを1つでも求められたか。求められなければ、gitの外のsessionとする。
	isInRepository: boolean;
};

type AttributeOptions = {
	startCwd: string | undefined;
	evidence: readonly EvidenceRow[];
	locator: Locator;
	decide: (located: Identified) => Decision;
};

const samePair = (a: WorkLocationPair, b: WorkLocationPair) =>
	a.repository === b.repository && a.branch === b.branch;

// 再び現れた組は最も新しいものとして後ろへ移す。
function addPair(pairs: WorkLocationPair[], pair: WorkLocationPair): void {
	const index = pairs.findIndex((p) => samePair(p, pair));
	if (index >= 0) pairs.splice(index, 1);
	pairs.push(pair);
}

function evidenceOf(
	map: Map<string, WorkspaceEvidence>,
	workspaceId: string,
	first: WorkspaceEvidence["first"],
): WorkspaceEvidence {
	const known = map.get(workspaceId);
	if (known) return known;
	const created: WorkspaceEvidence = {
		pairs: [],
		commits: [],
		summaryPairs: [],
		first,
	};
	map.set(workspaceId, created);
	return created;
}

/**
 * session-scope.md「帰属先」: 開始時のrepositoryの判定が`send`ならそのProject、そうでなければ行の順で最初に作業の証拠
 * （branchか、解決できたcommit）を観測した同意済みのrepositoryの判定のProject。どれにも当たらなければ帰属先を持たない。
 */
export async function attributeSession(
	options: AttributeOptions,
): Promise<SessionAttribution> {
	const { locator, decide } = options;
	const touched = new Map<string, Decision>();
	const evidence = new Map<string, WorkspaceEvidence>();
	let attribution: Attribution | undefined;
	let isInRepository = false;
	const start =
		options.startCwd === undefined
			? undefined
			: await locator.locate(options.startCwd);
	if (start) {
		isInRepository = true;
		const decision = decide(start);
		touched.set(start.repository, decision);
		if (decision.result === "send" && decision.workspaceId !== undefined)
			attribution = {
				workspaceId: decision.workspaceId,
				projectKey: decision.project?.key,
				repository: start.repository,
				isStart: true,
				branch: undefined,
			};
	}
	for (const row of options.evidence) {
		if (row.branch === undefined && row.commit === undefined) continue;
		const located = await locator.locate(row.cwd);
		if (!located) continue;
		isInRepository = true;
		const { repository } = located;
		const decision = decide(located);
		const workspaceId = decision.workspaceId;
		if (decision.result !== "send" || workspaceId === undefined) {
			touched.set(repository, decision);
			continue;
		}
		const sha =
			row.commit === undefined
				? undefined
				: await locator.resolveSha(located.dir, row.commit.shortSha);
		if (row.branch === undefined && sha === undefined) continue;
		touched.set(repository, decision);
		const branch = row.branch ?? row.commit?.branch;
		const target = evidenceOf(evidence, workspaceId, { repository, branch });
		if (row.branch !== undefined)
			addPair(target.pairs, { repository, branch: row.branch });
		if (sha !== undefined) {
			if (
				!target.commits.some(
					(c) => c.repository === repository && c.sha === sha,
				)
			)
				target.commits.push({
					repository,
					sha,
					observed_at: new Date(row.ms).toISOString(),
				});
			if (row.commit?.branch !== undefined)
				addPair(target.summaryPairs, { repository, branch: row.commit.branch });
		}
		attribution ??= {
			workspaceId,
			projectKey: decision.project?.key,
			repository,
			isStart: false,
			branch,
		};
	}
	return { attribution, evidence, touched, isInRepository };
}

/**
 * 1つのWorkspaceへ送る作業位置の要素。組は最も新しい10件、commitは100件ごとに要素を分ける。組を持たないrepositoryのcommitは
 * 要約の行のbranchの組を補う。組を1つも持てなければ要素を作らない（受け取る側は組の無い要素を受け付けない）。
 * `registered`は帰属先のWorkspaceで登録が持つ組で、それだけでcommitの無い要素は作らない（登録で結び付くため）。
 */
export function workLocationElements(
	agent: Agent,
	sessionId: string,
	evidence: WorkspaceEvidence,
	registered: WorkLocationPair | undefined,
): SessionWorkLocation[] {
	// commitの要約のbranchで補う組は、そのrepositoryの組が他に無い場合だけ足し、上限で先に削られないよう残す。
	const fallbacks = evidence.summaryPairs.filter(
		(pair) => !evidence.pairs.some((p) => p.repository === pair.repository),
	);
	const room = MAX_WORK_LOCATIONS - fallbacks.length;
	const newest = room > 0 ? evidence.pairs.slice(-room) : [];
	const locations = [...fallbacks.slice(0, MAX_WORK_LOCATIONS), ...newest];
	if (locations.length === 0) return [];
	if (
		evidence.commits.length === 0 &&
		registered !== undefined &&
		locations.every((pair) => samePair(pair, registered))
	)
		return [];
	const base = { agent, agent_session_id: sessionId, locations };
	if (evidence.commits.length === 0) return [base];
	const elements: SessionWorkLocation[] = [];
	for (let i = 0; i < evidence.commits.length; i += MAX_WORK_COMMITS)
		elements.push({
			...base,
			commits: evidence.commits.slice(i, i + MAX_WORK_COMMITS),
		});
	return elements;
}
