import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeSessionDecision } from "../../src/allow/records.js";

// client-collection-control.md「端末の選択」と「許可の正本と同意」: 判定が読む端末の状態を、testのhomeへ書く。

const configPath = (home: string) => join(home, ".harnessforce", "config.json");

function readConfig(home: string): Record<string, unknown> | undefined {
	if (!existsSync(configPath(home))) return {};
	try {
		const value: unknown = JSON.parse(readFileSync(configPath(home), "utf8"));
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

/** 今の`config.json`へ鍵を足す。既にある鍵は変えない。読めない`config.json`には触れない。 */
export function mergeDeviceConfig(
	home: string,
	defaults: Record<string, unknown>,
): void {
	const current = readConfig(home);
	if (!current) return;
	mkdirSync(join(home, ".harnessforce"), { recursive: true });
	writeFileSync(
		configPath(home),
		JSON.stringify({ format_version: 1, ...defaults, ...current }),
	);
}

/** 構成を選び、両方のagentを対象にした端末。 */
export const SELECTED = {
	preset: "team",
	preset_version: 1,
	agents: ["claude_code", "codex"],
	require_link: false,
	omit_config_and_usage: false,
} as const;

export const selectAgents = (home: string): void =>
	mergeDeviceConfig(home, SELECTED);

export type CopyRepository = {
	repository: string;
	project_id?: string;
	project_key?: string;
};

/** Workspaceの許可の写しを書く。fetchedAtを省くと、今取得した写しになる。 */
export function writeAllowCopy(
	home: string,
	workspaceId: string,
	repositories: readonly (string | CopyRepository)[],
	fetchedAt: Date = new Date(),
): void {
	const dir = join(home, ".harnessforce", "allow", "copies");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, `${workspaceId}.json`),
		JSON.stringify({
			format_version: 1,
			workspace_id: workspaceId,
			fetched_at: fetchedAt.toISOString(),
			repositories: repositories.map((item) =>
				typeof item === "string" ? { repository: item } : item,
			),
		}),
	);
}

/** 構成を選び、Workspaceのすべてのprojectへ同意し、repositoriesを割り当てた写しを持つ端末にする。 */
export function allowRepositories(
	home: string,
	workspaceId: string,
	repositories: readonly (string | CopyRepository)[],
	fetchedAt?: Date,
): void {
	mergeDeviceConfig(home, {
		...SELECTED,
		include_projects: { [workspaceId]: "all" },
	});
	writeAllowCopy(home, workspaceId, repositories, fetchedAt);
}

/**
 * directoryごとのremoteのURLを答えるgit。session registrationと同じ問い合わせに答える。
 * 一覧に無いdirectoryは、gitのrepositoryの外として答える。
 */
export const fakeGit =
	(remotes: Record<string, string>, branch = "main") =>
	async (cwd: string, args: readonly string[]) => {
		const remote = remotes[cwd];
		if (remote === undefined) return undefined;
		if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree")
			return "true";
		if (args[0] === "rev-parse") return "a".repeat(40);
		if (args[0] === "remote" && args.length === 1) return "origin";
		if (args[0] === "remote")
			return args.at(-1) === "origin" ? remote : undefined;
		if (args[0] === "symbolic-ref") return branch;
		return undefined;
	};

/** 開始時に`send`と判定したsessionの記録を書く。後続のhookは、この記録だけを読む。 */
export const recordSentSession = (
	home: string,
	agent: "claude_code" | "codex" | "grok_build",
	sessionId: string,
	workspaceId: string,
	repository: string,
): Promise<void> =>
	writeSessionDecision(
		home,
		agent,
		sessionId,
		{ result: "send", workspaceId, project: {}, repository },
		Date.now(),
	);
