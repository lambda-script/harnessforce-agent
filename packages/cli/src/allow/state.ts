import type { RunGit } from "@harnessforce/agent-core/process/git";
import type { Env } from "@harnessforce/agent-core/types";
import { resolveRepository } from "@harnessforce/agent-core/vcs";
import { normalizeRepository } from "@harnessforce/semconv";
import { readDeviceSettings } from "../config/device-settings.js";
import { type ManagedFile, readManagedFile } from "../config/managed-file.js";
import { configDirOf, scopedDeviceSettings } from "../config/scopes.js";
import {
	DEVICE_DESTINATION_KEYS,
	parseLoggedInWorkspaces,
	readSettingsEnv,
} from "../destinations.js";
import { userSettingsPath } from "../shared/settings.js";
import {
	type DeviceChoices,
	parseDeviceChoices,
	type SessionAgent,
} from "./choices.js";
import {
	isCopyDueForRefresh,
	isKeyRejected,
	listCopyWorkspaces,
	readCopy,
} from "./copy.js";
import { type CandidateWorkspace, type Decision, decide } from "./decide.js";

// 判定の入力（client-collection-control.md「CLI」: 許可の写しと端末の記録だけ）を端末から読む。serverへ問い合わせない。

export type AllowState = {
	// 端末の選択。agentを問わない判定（`harnessforce check`）が使う。
	choices: DeviceChoices;
	// config directoryのscopeで狭めた端末の選択（client-collection-control.md「config directoryごとの設定」）。
	choicesIn(configDir: string): DeviceChoices;
	// agentのprocessの環境変数が選ぶconfig directory。
	configDirOf(agent: SessionAgent): string;
	// login済みのWorkspaceと、その写し。
	workspaces: readonly CandidateWorkspace[];
	// ingestがkeyを拒否し、次の`harnessforce login`まで写しを取得し直さないWorkspace。
	rejectedWorkspaceIds: ReadonlySet<string>;
	managed: ManagedFile;
};

/**
 * login済みのWorkspace。`harnessforce login`が`config.json`に足していった一覧を正とし、この一覧を書く前のloginの分として、
 * 写しのあるWorkspace、直近にloginしたWorkspace（`config.json`）、この仕様より前のloginがuser settingsに書いたWorkspaceを合わせる。
 * 一覧を読めない端末は、どのWorkspaceが割り当てているかを確かめられないため、login済みのWorkspaceが無いものとして何も送らない。
 * processの環境変数はrepositoryのsettingsが書けるため読まない。keychainは読まない
 * （hookとhelperの判定を、keychainの解錠の確認で待たせないためである）。
 */
export async function loggedInWorkspaceIds(
	env: Env,
	homeDir: string,
): Promise<string[]> {
	const [copies, device, settings] = await Promise.all([
		listCopyWorkspaces(homeDir),
		readDeviceSettings(homeDir),
		readSettingsEnv(userSettingsPath(env, homeDir)),
	]);
	if (device.kind === "unreadable") return [];
	const recorded = parseLoggedInWorkspaces(device.value);
	if (recorded === "invalid") return [];
	const latest =
		device.value[DEVICE_DESTINATION_KEYS.HARNESSFORCE_WORKSPACE_ID];
	const ids = [
		...recorded,
		...copies,
		typeof latest === "string" ? latest : undefined,
		settings.HARNESSFORCE_WORKSPACE_ID,
	].filter((id): id is string => Boolean(id));
	return [...new Set(ids)].sort();
}

// managedFileは`/etc/harnessforce/managed.json`の場所。読まない端末（Windows）とtestではundefined。
export async function readAllowState(
	env: Env,
	homeDir: string,
	managedFile: string | undefined,
): Promise<AllowState> {
	const [settings, ids, managed] = await Promise.all([
		readDeviceSettings(homeDir),
		loggedInWorkspaceIds(env, homeDir),
		readManagedFile(managedFile),
	]);
	const read = await Promise.all(
		ids.map(async (workspaceId) => ({
			workspaceId,
			copy: await readCopy(homeDir, workspaceId),
			isRejected: await isKeyRejected(homeDir, workspaceId),
		})),
	);
	return {
		choices: parseDeviceChoices(settings),
		choicesIn: (configDir) =>
			parseDeviceChoices(scopedDeviceSettings(settings, configDir)),
		configDirOf: (agent) => configDirOf(agent, env, homeDir),
		workspaces: read.map(({ workspaceId, copy }) => ({ workspaceId, copy })),
		rejectedWorkspaceIds: new Set(
			read.filter((w) => w.isRejected).map((w) => w.workspaceId),
		),
		managed,
	};
}

export type Identified = {
	repository: string | undefined;
	upstream: string | undefined;
};

// 「repositoryの同定」: session registrationと同じ関数（`origin`、無ければ最初のremote）で決める。
// `upstream`は、forkの`origin`で本体が割り当て済みであることを示すためだけに読む。
export async function identifyRepository(
	cwd: string,
	git: RunGit,
): Promise<Identified> {
	const repository = await resolveRepository(cwd, git);
	if (repository === undefined)
		return { repository: undefined, upstream: undefined };
	const url = await git(cwd, ["remote", "get-url", "upstream"]);
	const upstream = url === undefined ? undefined : normalizeRepository(url);
	return {
		repository,
		upstream: upstream === repository ? undefined : upstream,
	};
}

export type DecideOptions = {
	agent: SessionAgent | undefined;
	// sessionの記録の基点（`harnessforce insights`）。無ければ、agentのprocessの環境変数が選ぶconfig directory。
	configDir?: string;
	isClientUnsupported: boolean;
	nowMs: number;
};

export const decideRepository = (
	state: AllowState,
	identified: Identified,
	options: DecideOptions,
): Decision =>
	decide({
		...options,
		...identified,
		choices:
			options.agent === undefined
				? state.choices
				: state.choicesIn(
						options.configDir ?? state.configDirOf(options.agent),
					),
		workspaces: state.workspaces,
		managed: state.managed,
	});

// 写しが無い、または取得から1時間を過ぎたWorkspace。
export const workspacesDueForRefresh = (
	state: AllowState,
	nowMs: number,
): string[] =>
	state.workspaces
		.filter(({ copy }) => !copy || isCopyDueForRefresh(copy, nowMs))
		.map(({ workspaceId }) => workspaceId);

// 取得すれば写しを持てるのに、まだ持たないWorkspace。keyを拒否されたWorkspaceは、loginまで写しを持てないため含めない
// （含めると、helperとsessionの開始が、来ない写しを毎回待つ）。
export const workspacesWithoutCopy = (state: AllowState): string[] =>
	state.workspaces
		.filter(
			({ workspaceId, copy }) =>
				!copy && !state.rejectedWorkspaceIds.has(workspaceId),
		)
		.map(({ workspaceId }) => workspaceId);
