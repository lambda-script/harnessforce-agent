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
	MAX_WORK_LOCATIONS,
	type SessionWorkLocation,
	type WorkLocationPair,
} from "@harnessforce/semconv";
import { type Destination, postItem, type SendOutcome } from "./ingest.js";
import { isObject } from "./object.js";
import type { RunGit } from "./process/git.js";
import type { Fetch } from "./types.js";
import { resolveVcs } from "./vcs.js";

// correlation.md「sessionの作業位置」。sessionが作業したworking treeのrepositoryとbranchを、観測した時点の値で記録する。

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

export type LocationState = {
	pairs: WorkLocationPair[];
	sent: WorkLocationPair[];
	// 作業位置の送信で401を受けた。以後このsessionでは送らない。
	unauthorized: boolean;
	// 利用者用のkeyで送る端末が、判定したrepository。allowedは送ってよい、withheldは送らない。
	allowed: string[];
	withheld: string[];
};

export const emptyLocationState = (): LocationState => ({
	pairs: [],
	sent: [],
	unauthorized: false,
	allowed: [],
	withheld: [],
});

const pairKey = (pair: WorkLocationPair) =>
	JSON.stringify([pair.repository, pair.branch]);

/** 組を加える。記録済みの組と、10件に達した後の組は加えない。 */
export function withObservedPair(
	state: LocationState,
	pair: WorkLocationPair,
): LocationState {
	const known = state.pairs.some((saved) => pairKey(saved) === pairKey(pair));
	if (known || state.pairs.length >= MAX_WORK_LOCATIONS) return state;
	return { ...state, pairs: [...state.pairs, pair] };
}

/**
 * 記録した組のうち送ってよい組の集合が、最後に送った集合と異なる場合だけ送る組。401を受けた後のsessionでは送らない。
 * 許可していないrepositoryの組（withheld）は記録に残し、送る集合からだけ除く
 * （client-collection-control.md「hookの送信」: 作業位置は許可したrepositoryの分だけ送る）。
 */
export function locationsToSend(
	state: LocationState,
): WorkLocationPair[] | undefined {
	if (state.unauthorized) return undefined;
	const withheld = new Set(state.withheld);
	const pairs = state.pairs.filter((pair) => !withheld.has(pair.repository));
	if (pairs.length === 0) return undefined;
	const sent = new Set(state.sent.map(pairKey));
	const isSame =
		sent.size === pairs.length &&
		pairs.every((pair) => sent.has(pairKey(pair)));
	return isSame ? undefined : pairs;
}

/** まだ判定していないrepository。判定はsessionの間変えないため、1度判定したrepositoryは判定し直さない。 */
export const undecidedRepositories = (state: LocationState): string[] => {
	const decided = new Set([...state.withheld, ...state.allowed]);
	return [
		...new Set(
			state.pairs
				.map((pair) => pair.repository)
				.filter((repository) => !decided.has(repository)),
		),
	];
};

/** 判定の結果を記録する。allowedに無いrepositoryは、このsessionでは送らない。 */
export async function recordDecidedRepositories(
	statePath: string,
	state: LocationState,
	decided: readonly string[],
	allowed: ReadonlySet<string>,
): Promise<LocationState> {
	if (decided.length === 0) return state;
	const next: LocationState = {
		...state,
		allowed: [
			...state.allowed,
			...decided.filter((repository) => allowed.has(repository)),
		],
		withheld: [
			...state.withheld,
			...decided.filter((repository) => !allowed.has(repository)),
		],
	};
	await writeLocationState(statePath, next);
	return next;
}

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const isPair = (value: unknown): value is WorkLocationPair =>
	isObject(value) &&
	typeof value.repository === "string" &&
	typeof value.branch === "string";

// 読めない、壊れた記録は、記録が無い場合と同じに扱う。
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
			pairs: saved.pairs.filter(isPair),
			sent: saved.sent.filter(isPair),
			unauthorized: saved.unauthorized === true,
			allowed: stringsOf(saved.allowed),
			withheld: stringsOf(saved.withheld),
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

export type LocationDeps = { git: RunGit };

/** 観測したdirectoryの組を記録のfileへ加える。gitの外のdirectoryは記録しない。 */
export async function recordObservedPairs(
	statePath: string,
	directories: readonly string[],
	deps: LocationDeps,
): Promise<LocationState> {
	const pairs = await Promise.all(
		directories.map((directory) => observePair(directory, deps.git)),
	);
	const before = await readLocationState(statePath);
	const after = pairs.reduce<LocationState>(
		(state, pair) => (pair ? withObservedPair(state, pair) : state),
		before,
	);
	if (after !== before) await writeLocationState(statePath, after);
	return after;
}

export type LocationSent =
	| { kind: "unchanged" }
	| { kind: "sent"; outcome: SendOutcome };

/**
 * 記録した組の集合が最後に送った集合と異なれば`/v1/sessions/locations`へ送る。2xxなら送った集合を記録し、401なら以後送らない
 * ことを記録する。それ以外の失敗では記録を変えず、次の`Stop`が送り直しを兼ねる。
 */
export async function sendLocations(
	statePath: string,
	state: LocationState,
	item: Readonly<{ agent: LocationAgent; sessionId: string }>,
	destination: Destination,
	fetchImpl: Fetch,
): Promise<LocationSent> {
	const locations = locationsToSend(state);
	if (!locations) return { kind: "unchanged" };
	const outcome = await postItem(
		destination,
		"v1/sessions/locations",
		{ agent: item.agent, agent_session_id: item.sessionId, locations },
		fetchImpl,
	);
	if (outcome.kind === "accepted")
		await writeLocationState(statePath, { ...state, sent: locations });
	if (outcome.kind === "unauthorized")
		await writeLocationState(statePath, { ...state, unauthorized: true });
	return { kind: "sent", outcome };
}
