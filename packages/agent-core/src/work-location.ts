import {
	lstat,
	mkdir,
	readFile,
	rename,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
	MAX_WORK_COMMITS,
	MAX_WORK_LOCATIONS,
	type SessionWorkLocation,
	type WorkCommit,
	type WorkLocationPair,
} from "@harnessforce/semconv";
import { type Destination, postItems, type SendOutcome } from "./ingest.js";
import { isObject } from "./object.js";
import type { RunGit } from "./process/git.js";
import type { Fetch } from "./types.js";
import { readCommitsSince, resolveVcs, resolveWorkTree } from "./vcs.js";

// correlation.md「sessionの作業位置」、session-scope.md「commit」。sessionが作業したworking treeのrepositoryとbranchを観測した時点の
// 値で、そのworking treeでsessionが作ったcommitをreflogから記録する。

export type LocationAgent = SessionWorkLocation["agent"];
export type LocationEvent = "cwd-changed" | "post-tool-use" | "stop";

const absolute = (value: unknown) =>
	typeof value === "string" && isAbsolute(value) ? value : undefined;

const toolInputOf = (fields: Record<string, unknown>) =>
	isObject(fields.tool_input) ? fields.tool_input : {};

// apply_patchの文法（agent-telemetry.md「作業位置に使うhook」）。変更の行は`+`、`-`、空白で始まるため、この行に当たらない。
const PATCH_FILE_LINE =
	/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/;

function patchedDirectories(command: unknown, cwd: string): string[] {
	if (typeof command !== "string") return [];
	return command.split(/\r?\n/).flatMap((line) => {
		const path = PATCH_FILE_LINE.exec(line)?.[1]?.trim();
		return path ? [dirname(resolve(cwd, path))] : [];
	});
}

// correlation.md「Bashのcommandの先頭のpath」。「空白」は空白とtabだけで、引用符の無いpathは改行と、shellが展開・区切りに使う
// 文字を含まない。
const BLANK = String.raw`[ \t]`;
const UNQUOTED_PATH = String.raw`([^ \t\r\n;&|<>(){}$\x60\\'"*?[]+)`;
const SINGLE_QUOTED_PATH = String.raw`'([^'\r\n]*)'`;
const DOUBLE_QUOTED_PATH = String.raw`"([^"$\x60\\\r\n]*)"`;
const LEADING_PATH = `(?:${UNQUOTED_PATH}|${SINGLE_QUOTED_PATH}|${DOUBLE_QUOTED_PATH})`;
const LEADING_CD = new RegExp(`^cd${BLANK}+${LEADING_PATH}${BLANK}*&&`);
const LEADING_GIT_C = new RegExp(
	`^git${BLANK}+-C${BLANK}+${LEADING_PATH}${BLANK}+`,
);

// 先頭で絶対pathへ移る形だけを読み、commandの残りを読まない。Git Bashの`/c/...`とWindowsのpathの対応を確定できないため、
// Windowsでは観測しない。
function leadingDirectory(
	command: unknown,
	platform: NodeJS.Platform,
): string | undefined {
	if (typeof command !== "string" || platform === "win32") return undefined;
	const trimmed = command.replace(/^[ \t]+/, "");
	const match = LEADING_CD.exec(trimmed) ?? LEADING_GIT_C.exec(trimmed);
	const path = match?.slice(1).find((group) => group !== undefined);
	return path?.startsWith("/") ? path : undefined;
}

/**
 * eventの入力から、作業位置を求めるdirectoryを返す。読むのは`new_cwd`、`file_path`、patchのfileの行のpath、Bashのcommandの
 * 先頭のpath、`cwd`だけで、編集の本文とcommandの残りを読まない。
 */
export function observedDirectories(
	agent: LocationAgent,
	event: LocationEvent,
	fields: Record<string, unknown>,
	cwd: string,
	platform: NodeJS.Platform = process.platform,
): string[] {
	if (event === "stop") return [cwd];
	if (agent === "claude_code" && event === "cwd-changed") {
		const newCwd = absolute(fields.new_cwd);
		return newCwd ? [newCwd] : [];
	}
	if (event !== "post-tool-use") return [];
	const input = toolInputOf(fields);
	if (fields.tool_name === "Bash") {
		const directory = leadingDirectory(input.command, platform);
		const leading = directory ? [directory] : [];
		// Codexのcommandはsessionのcwdを変えず、commandごとのworking directoryで動く。BashのPostToolUseの`cwd`はその
		// directoryで、`command`に現れない。Claude Codeの`CwdChanged`が観測する移動先に当たる。
		return agent === "codex" ? [...new Set([...leading, cwd])] : leading;
	}
	if (agent === "codex")
		return fields.tool_name === "apply_patch"
			? [...new Set(patchedDirectories(input.command, cwd))]
			: [];
	if (fields.tool_name !== "Write" && fields.tool_name !== "Edit") return [];
	const filePath = absolute(input.file_path);
	return filePath ? [dirname(filePath)] : [];
}

const isDirectory = (path: string) =>
	stat(path).then(
		(found) => found.isDirectory(),
		() => false,
	);

/** directoryのworking treeの、その時点のrepositoryとbranch。repositoryかbranchを求められなければundefined。 */
export async function observePair(
	directory: string,
	git: RunGit,
): Promise<WorkLocationPair | undefined> {
	if (!(await isDirectory(directory))) return undefined;
	const vcs = await resolveVcs(directory, git);
	return vcs?.repository && vcs.branch
		? { repository: vcs.repository, branch: vcs.branch }
		: undefined;
}

/** sessionが観測したworking tree。pathは端末の記録にだけ持ち、送らない（session-scope.md「commit」）。 */
export type ObservedTree = {
	path: string;
	repository: string;
	// 次にreflogを読むときの起点（unix秒）。
	readSinceSec: number;
};

/** repositoryを最初に観測した時点のbranchとcommit。別のWorkspaceへ送る登録に使う（session-scope.md「別のWorkspace」）。 */
export type FirstObservation = {
	repository: string;
	branch?: string;
	commit?: string;
};

export type LocationState = {
	// sessionの開始の時刻（ISO 8601）。最初に観測したworking treeのreflogをここから読む。
	startedAt: string | undefined;
	// 観測の古い順。
	pairs: WorkLocationPair[];
	commits: WorkCommit[];
	trees: ObservedTree[];
	firstObservations: FirstObservation[];
	// 送った、保留へ移した、または送らないと決めた組とcommit。
	sent: WorkLocationPair[];
	sentCommits: string[];
	// 作業位置の送信で401を受けた。以後このsessionでは送らない。
	unauthorized: boolean;
};

export const emptyLocationState = (): LocationState => ({
	startedAt: undefined,
	pairs: [],
	commits: [],
	trees: [],
	firstObservations: [],
	sent: [],
	sentCommits: [],
	unauthorized: false,
});

// 記録するcommitとworking treeの上限。commitは送る要素の上限（semantic-conventions.md「Session work location」）と揃え、
// 古いものから除く。
const MAX_RECORDED_COMMITS = MAX_WORK_COMMITS;
const MAX_TREES = 10;
const MAX_FIRST_OBSERVATIONS = 50;

const pairKey = (pair: WorkLocationPair) =>
	JSON.stringify([pair.repository, pair.branch]);

export const commitKey = (commit: Pick<WorkCommit, "repository" | "sha">) =>
	JSON.stringify([commit.repository, commit.sha]);

/** 組を加える。記録済みの組と、10件に達した後の組は加えない。 */
export function withObservedPair(
	state: LocationState,
	pair: WorkLocationPair,
): LocationState {
	const known = state.pairs.some((saved) => pairKey(saved) === pairKey(pair));
	if (known || state.pairs.length >= MAX_WORK_LOCATIONS) return state;
	return { ...state, pairs: [...state.pairs, pair] };
}

/** commitを加える。記録済みのcommitは加えず、上限を超えたら古いものから除く。 */
export function withObservedCommits(
	state: LocationState,
	commits: readonly WorkCommit[],
): LocationState {
	const known = new Set(state.commits.map(commitKey));
	const added = commits.filter((commit) => {
		const key = commitKey(commit);
		if (known.has(key)) return false;
		known.add(key);
		return true;
	});
	if (added.length === 0) return state;
	const kept = [...state.commits, ...added].slice(-MAX_RECORDED_COMMITS);
	const keys = new Set(kept.map(commitKey));
	return {
		...state,
		commits: kept,
		sentCommits: state.sentCommits.filter((key) => keys.has(key)),
	};
}

/** 送っていない組とcommit。401を受けた後のsessionでは無い。 */
export function pendingWork(state: LocationState): {
	pairs: WorkLocationPair[];
	commits: WorkCommit[];
} {
	if (state.unauthorized) return { pairs: [], commits: [] };
	const sent = new Set(state.sent.map(pairKey));
	const sentCommits = new Set(state.sentCommits);
	return {
		pairs: state.pairs.filter((pair) => !sent.has(pairKey(pair))),
		commits: state.commits.filter(
			(commit) => !sentCommits.has(commitKey(commit)),
		),
	};
}

export const hasPendingWork = (state: LocationState): boolean => {
	const { pairs, commits } = pendingWork(state);
	return pairs.length > 0 || commits.length > 0;
};

/** 組とcommitを、送った（保留へ移した、送らないと決めたものを含む）ものとして記録した状態。 */
export function withHandled(
	state: LocationState,
	pairs: readonly WorkLocationPair[],
	commits: readonly Pick<WorkCommit, "repository" | "sha">[],
): LocationState {
	const sent = new Set(state.sent.map(pairKey));
	const sentCommits = new Set(state.sentCommits);
	return {
		...state,
		sent: [
			...state.sent,
			...pairs.filter((pair) => {
				const key = pairKey(pair);
				if (sent.has(key)) return false;
				sent.add(key);
				return true;
			}),
		],
		sentCommits: [
			...state.sentCommits,
			...commits.map(commitKey).filter((key) => {
				if (sentCommits.has(key)) return false;
				sentCommits.add(key);
				return true;
			}),
		],
	};
}

/**
 * 送る要素。組はすべてを各要素に入れ、commitは要素の上限ごとに分ける。組が無ければcommitを運べないため、要素を作らない
 * （semantic-conventions.md「Session work location」: 組は必須）。
 */
export function locationElements(
	item: Readonly<{ agent: LocationAgent; sessionId: string }>,
	pairs: readonly WorkLocationPair[],
	commits: readonly WorkCommit[],
): SessionWorkLocation[] {
	const locations = pairs.slice(0, MAX_WORK_LOCATIONS);
	if (locations.length === 0) return [];
	const base = {
		agent: item.agent,
		agent_session_id: item.sessionId,
		locations,
	};
	if (commits.length === 0) return [base];
	const elements: SessionWorkLocation[] = [];
	for (let i = 0; i < commits.length; i += MAX_WORK_COMMITS)
		elements.push({ ...base, commits: commits.slice(i, i + MAX_WORK_COMMITS) });
	return elements;
}

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const isPair = (value: unknown): value is WorkLocationPair =>
	isObject(value) &&
	typeof value.repository === "string" &&
	typeof value.branch === "string";

const isCommit = (value: unknown): value is WorkCommit =>
	isObject(value) &&
	typeof value.repository === "string" &&
	typeof value.sha === "string" &&
	typeof value.observed_at === "string";

const isTree = (value: unknown): value is ObservedTree =>
	isObject(value) &&
	typeof value.path === "string" &&
	isAbsolute(value.path) &&
	typeof value.repository === "string" &&
	typeof value.readSinceSec === "number";

const firstObservationOf = (value: unknown): FirstObservation | undefined => {
	if (!isObject(value) || typeof value.repository !== "string")
		return undefined;
	return {
		repository: value.repository,
		...(typeof value.branch === "string" ? { branch: value.branch } : {}),
		...(typeof value.commit === "string" ? { commit: value.commit } : {}),
	};
};

const arrayOf = (value: unknown): unknown[] =>
	Array.isArray(value) ? value : [];

// 読めない、壊れた記録は、記録が無い場合と同じに扱う。commitを持たない版の記録も読む。
export async function readLocationState(path: string): Promise<LocationState> {
	try {
		const saved: unknown = JSON.parse(await readFile(path, "utf8"));
		if (
			!isObject(saved) ||
			!Array.isArray(saved.pairs) ||
			!Array.isArray(saved.sent)
		)
			return emptyLocationState();
		return {
			startedAt:
				typeof saved.startedAt === "string" &&
				!Number.isNaN(Date.parse(saved.startedAt))
					? saved.startedAt
					: undefined,
			pairs: saved.pairs.filter(isPair),
			commits: arrayOf(saved.commits).filter(isCommit),
			trees: arrayOf(saved.trees).filter(isTree),
			firstObservations: arrayOf(saved.firstObservations).flatMap(
				(value) => firstObservationOf(value) ?? [],
			),
			sent: saved.sent.filter(isPair),
			sentCommits: stringsOf(saved.sentCommits),
			unauthorized: saved.unauthorized === true,
		};
	} catch {
		return emptyLocationState();
	}
}

// 同じdirectoryの一時fileへ書いてからrenameで置き換える。並行した更新で1件の組が失われることは許容する。
export async function writeLocationState(
	path: string,
	state: LocationState,
): Promise<void> {
	const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
	await rename(temporary, path);
}

/** 記録を読み直し、updateを当てて書く。変わらなければ書かない。 */
export async function updateLocationState(
	path: string,
	update: (state: LocationState) => LocationState,
): Promise<LocationState> {
	const before = await readLocationState(path);
	const after = update(before);
	if (after !== before) await writeLocationState(path, after);
	return after;
}

/** sessionの開始の時刻を記録する。すでに記録があれば（再開）変えない。 */
export const recordSessionStart = (path: string, now: Date) =>
	updateLocationState(path, (state) =>
		state.startedAt === undefined
			? { ...state, startedAt: now.toISOString() }
			: state,
	);

// fileの名前をdirectoryの外へ向けないため、これ以外のsession_idでは記録しない（correlation.md「hook」）。
const FILE_SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;

const LOCATION_DIRECTORY = "harnessforce-locations";

// 他の利用者と共有されうる一時directoryで、他の利用者が用意したdirectoryへ書かない。
async function isPrivateDirectory(path: string): Promise<boolean> {
	const found = await lstat(path).catch(() => undefined);
	if (!found) return false;
	const uid = process.getuid?.();
	return (
		found.isDirectory() &&
		!found.isSymbolicLink() &&
		(uid === undefined || found.uid === uid) &&
		(found.mode & 0o777) === 0o700
	);
}

/**
 * Codexのhookの状態のfile（作業位置の記録と、登録の保存と印）の名前を返す関数。Codexのhookは`scratchpad_dir`を受け取らない
 * ため、OSの一時directoryの下に置く。macOSとLinuxではdirectoryの所有者とmodeを確かめ、満たさなければundefinedを返す（記録も
 * 送信もしない）。Windowsの`TEMP`は利用者ごとに分かれる。fileの名前は`codex-<session_id>.<suffix>`とする。
 */
export async function codexStateFiles(
	temporaryDirectory: string,
	sessionId: string,
	platform: NodeJS.Platform = process.platform,
): Promise<((suffix: string) => string) | undefined> {
	if (!FILE_SAFE_SESSION_ID.test(sessionId)) return undefined;
	const directory = join(temporaryDirectory, LOCATION_DIRECTORY);
	if (platform !== "win32") {
		await mkdir(directory, { mode: 0o700 }).catch(() => {});
		if (!(await isPrivateDirectory(directory))) return undefined;
	} else await mkdir(directory, { recursive: true }).catch(() => {});
	return (suffix) => join(directory, `codex-${sessionId}.${suffix}`);
}

/** Codexの作業位置の記録のfile。 */
export const codexLocationStatePath = async (
	temporaryDirectory: string,
	sessionId: string,
	platform: NodeJS.Platform = process.platform,
) => (await codexStateFiles(temporaryDirectory, sessionId, platform))?.("json");

/** Claude Codeの記録のfile。`scratchpad_dir`が無ければ記録も送信もしない。 */
export const claudeLocationStatePath = (
	scratchpadDir: string,
	sessionId: string,
) =>
	FILE_SAFE_SESSION_ID.test(sessionId)
		? join(scratchpadDir, `locations-${sessionId}.json`)
		: undefined;

export type LocationDeps = { git: RunGit; now: () => Date };

type Observation = {
	tree: string;
	repository: string;
	pair: WorkLocationPair | undefined;
	commit: string | undefined;
	// 観測済みのworking treeを、reflogを読むためだけに読み直した。
	isRevisit?: boolean;
};

async function observe(
	directory: string,
	git: RunGit,
): Promise<Observation | undefined> {
	if (!(await isDirectory(directory))) return undefined;
	const [tree, vcs] = await Promise.all([
		resolveWorkTree(directory, git),
		resolveVcs(directory, git),
	]);
	if (!tree || !vcs?.repository) return undefined;
	return {
		tree,
		repository: vcs.repository,
		pair: vcs.branch
			? { repository: vcs.repository, branch: vcs.branch }
			: undefined,
		commit: vcs.commit,
	};
}

const toSec = (ms: number) => Math.floor(ms / 1000);

// 観測したworking treeを、最も新しく観測したものとして並びの最後へ置く。
function withTree(state: LocationState, tree: ObservedTree): LocationState {
	const others = state.trees.filter((saved) => saved.path !== tree.path);
	return { ...state, trees: [...others, tree].slice(-MAX_TREES) };
}

function withFirstObservation(
	state: LocationState,
	observation: Observation,
): LocationState {
	if (
		state.firstObservations.some(
			(saved) => saved.repository === observation.repository,
		) ||
		state.firstObservations.length >= MAX_FIRST_OBSERVATIONS
	)
		return state;
	return {
		...state,
		firstObservations: [
			...state.firstObservations,
			{
				repository: observation.repository,
				...(observation.pair ? { branch: observation.pair.branch } : {}),
				...(observation.commit ? { commit: observation.commit } : {}),
			},
		],
	};
}

/**
 * 観測したdirectoryの組と、そのworking treeで前の観測より後に作られたcommitを記録のfileへ加える（session-scope.md「commit」）。
 * 初めて観測したworking treeは、sessionの開始の時刻からreflogを読む。includeAllTreesなら（`Stop`）、このsessionが観測した
 * すべてのworking treeのreflogも読む。gitの外とremoteの無いrepositoryは記録しない。
 */
export async function recordObservedWork(
	statePath: string,
	directories: readonly string[],
	deps: LocationDeps,
	{ includeAllTrees = false }: { includeAllTrees?: boolean } = {},
): Promise<LocationState> {
	const before = await readLocationState(statePath);
	const observations = (
		await Promise.all(
			[...new Set(directories)].map((directory) =>
				observe(directory, deps.git),
			),
		)
	).flatMap((observation) => observation ?? []);
	// `Stop`では、観測済みのworking treeのreflogだけを読み、そのbranchを読み直さない。sessionが離れた後に他のsessionや人が
	// 切り替えたbranchを記録しないためである（correlation.md「sessionの作業位置」）。
	const observedPaths = new Set(observations.map((o) => o.tree));
	const revisited: Observation[] = includeAllTrees
		? before.trees
				.filter((tree) => !observedPaths.has(tree.path))
				.map((tree) => ({
					tree: tree.path,
					repository: tree.repository,
					pair: undefined,
					commit: undefined,
					isRevisit: true,
				}))
		: [];
	const nowMs = deps.now().getTime();
	const startedSec = toSec(Date.parse(before.startedAt ?? "") || nowMs);
	const read = await Promise.all(
		[
			...new Map(observations.map((o) => [o.tree, o])).values(),
			...revisited,
		].map(async (observation) => {
			const saved = before.trees.find((tree) => tree.path === observation.tree);
			const sinceSec = saved ? saved.readSinceSec : startedSec;
			const shas = await readCommitsSince(observation.tree, sinceSec, deps.git);
			return { observation, shas };
		}),
	);
	const observedAt = new Date(nowMs).toISOString();
	const apply = (current: LocationState) =>
		read.reduce<LocationState>((state, { observation, shas }) => {
			const withPair = observation.pair
				? withObservedPair(state, observation.pair)
				: state;
			const withFirst = observation.isRevisit
				? withPair
				: withFirstObservation(withPair, observation);
			return withTree(
				withObservedCommits(
					withFirst,
					shas.map((sha) => ({
						repository: observation.repository,
						sha,
						observed_at: observedAt,
					})),
				),
				{
					path: observation.tree,
					repository: observation.repository,
					readSinceSec: toSec(nowMs),
				},
			);
		}, current);
	if (read.length === 0) return before;
	// gitを読む間に、並ぶhook（次のturnの観測、CLIの送信の記録）が書いた内容を消さないよう、書く直前に読み直して当てる。
	return updateLocationState(statePath, apply);
}

export type LocationSent =
	| { kind: "unchanged" }
	| { kind: "sent"; outcome: SendOutcome };

/**
 * Workspace用のkeyの端末の送信。判定を当てず、記録したすべての組と送っていないcommitを、1つのrequestで`/v1/sessions/locations`へ
 * 送る（session-scope.md M21）。2xxなら送ったものを記録し、401なら以後送らないことを記録する。それ以外の失敗では記録を変えず、
 * 次の`Stop`が送り直しを兼ねる。
 */
export async function sendAllWork(
	statePath: string,
	state: LocationState,
	item: Readonly<{ agent: LocationAgent; sessionId: string }>,
	destination: Destination,
	fetchImpl: Fetch,
): Promise<LocationSent> {
	if (!hasPendingWork(state)) return { kind: "unchanged" };
	const { commits } = pendingWork(state);
	const elements = locationElements(item, state.pairs, commits);
	if (elements.length === 0) {
		// 組の無いcommit（detached HEADだけで作ったもの）は運べないため、送らないものとして記録する。
		await updateLocationState(statePath, (current) =>
			withHandled(current, [], commits),
		);
		return { kind: "unchanged" };
	}
	const outcome = await postItems(
		destination,
		"v1/sessions/locations",
		elements,
		fetchImpl,
	);
	if (outcome.kind === "accepted")
		await updateLocationState(statePath, (current) =>
			withHandled(current, state.pairs, commits),
		);
	if (outcome.kind === "unauthorized")
		await updateLocationState(statePath, (current) => ({
			...current,
			unauthorized: true,
		}));
	return { kind: "sent", outcome };
}
