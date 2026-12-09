import { execFile } from "node:child_process";
import {
	commandLineFor,
	findCommand,
	type LookupFileSystem,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";

// onboarding.md「harnessforce status」とcorrelation.md「agentの版」。端末のclaudeとcodexが、hookが動く最小の版より古いかを確かめる。

type AgentCommand = "claude" | "codex";

// `<command> --version`のstdout。見つからない、上限時間を超えた、0以外で終わった場合はundefined。
export type AgentVersionReader = (
	command: AgentCommand,
) => Promise<string | undefined>;

export type OutdatedAgent = {
	agent: "claude_code" | "codex";
	version: string;
	minimum: string;
};

// correlation.md「agentの版」の表。Codexはreleaseの名前の`rust-v`を除いた形。
// Codexの最小の版は、`[otel].headers_helper`が入った版である（correlation.md「Codexのheaders helper」）。
const CODEX_MINIMUM = "0.170.0";
const AGENTS = [
	{ agent: "claude_code", command: "claude", minimum: "2.1.214" },
	{ agent: "codex", command: "codex", minimum: CODEX_MINIMUM },
] as const;

// onboarding.md「harnessforce status」の古いagentの行。
const OUTDATED_LINES: Record<
	OutdatedAgent["agent"],
	(version: string, minimum: string) => string
> = {
	claude_code: (version, minimum) =>
		`Claude Code ${version} is older than ${minimum}, the oldest version the Harnessforce hooks support. Update Claude Code.`,
	codex: (version, minimum) =>
		`Codex ${version} is older than ${minimum}, the oldest version Harnessforce supports. Update Codex.`,
};

// 起動ごとの上限。statusの表示を待たせない。
const VERSION_TIMEOUT_MS = 1000;

// stdoutで最初に現れる`<数>.<数>.<数>`。続くpre-releaseとbuildの部分は読まない。
export function parseVersion(stdout: string | undefined): string | undefined {
	return stdout?.match(/\d+\.\d+\.\d+/)?.[0];
}

export function isOlder(version: string, minimum: string): boolean {
	const a = version.split(".").map(Number);
	const b = minimum.split(".").map(Number);
	for (let i = 0; i < 3; i += 1) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff < 0;
	}
	return false;
}

// `harnessforce login`の表示に使う、`[otel].headers_helper`を持たない版のCodexの版。読めないか新しければundefined。
export async function outdatedCodexVersion(
	read: AgentVersionReader,
): Promise<string | undefined> {
	const version = parseVersion(await read("codex").catch(() => undefined));
	return version !== undefined && isOlder(version, CODEX_MINIMUM)
		? version
		: undefined;
}

export const codexTooOldLine = (version: string) =>
	`Codex ${version} cannot send telemetry to Harnessforce. Update Codex to ${CODEX_MINIMUM} or later`;

// Claude Code、Codexの順。
export async function readOutdatedAgents(
	read: AgentVersionReader,
): Promise<OutdatedAgent[]> {
	// spec: 読めないagentはその行を出さないだけで、statusを失敗させない。
	const versions = await Promise.all(
		AGENTS.map(async (agent) =>
			parseVersion(await read(agent.command).catch(() => undefined)),
		),
	);
	return AGENTS.flatMap((agent, i) => {
		const version = versions[i];
		return version !== undefined && isOlder(version, agent.minimum)
			? [{ agent: agent.agent, version, minimum: agent.minimum }]
			: [];
	});
}

export function outdatedAgentLine(outdated: OutdatedAgent): string {
	return OUTDATED_LINES[outdated.agent](outdated.version, outdated.minimum);
}

type ReaderOptions = {
	platform: NodeJS.Platform;
	env: Env;
	cwd: string;
	timeoutMs?: number;
	fs?: LookupFileSystem;
};

// correlation.md「commandの解決」で絶対pathへ解決してから起動する。版はHarnessforceへ送らない。
export function createAgentVersionReader({
	platform,
	env,
	cwd,
	timeoutMs = VERSION_TIMEOUT_MS,
	fs,
}: ReaderOptions): AgentVersionReader {
	const context = { platform, env, bases: [cwd], ...(fs ? { fs } : {}) };
	const childEnv = Object.fromEntries(
		Object.entries(env).filter(
			(entry): entry is [string, string] => entry[1] !== undefined,
		),
	);
	return async (command) => {
		const file = await findCommand(command, context);
		const line =
			file === undefined
				? undefined
				: await commandLineFor(file, ["--version"], context);
		if (line === undefined) return undefined;
		return new Promise((resolve) => {
			execFile(
				line.file,
				line.args,
				{
					encoding: "utf8",
					env: childEnv,
					timeout: timeoutMs,
					windowsHide: true,
					windowsVerbatimArguments: line.verbatim,
				},
				(error, stdout) => resolve(error ? undefined : stdout),
			);
		});
	};
}
