import { stat } from "node:fs/promises";
import { join } from "node:path";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import type { Env } from "@harnessforce/agent-core/types";
import { AGENTS, type Agent, LEGACY_DEFAULTS_KEY } from "../allow/choices.js";
import type { DeviceSettings } from "../config/device-settings.js";

// client-collection-control.md「loginが聞くこと、書くもの」: loginがagentの設定を書くのに要る端末の選択。
// 対話できる端末では選ばれていない項目を聞き、対話できない端末ではflagで渡された項目だけを書き、残りを示して終える。

// loginが聞く項目。対象のagentは聞かず、端末で見つかったagentをすべて対象にする（同「構成」）。
const ASKED_CHOICES = ["send_content", "mcp"] as const;
type AskedChoice = (typeof ASKED_CHOICES)[number];

// flagで渡された値。undefinedは渡されていない。
export type ChoiceFlags = Partial<Record<AskedChoice, boolean>>;

export type LoginChoices = {
	agents: ReadonlySet<Agent>;
	sendContent: boolean;
	mcp: boolean;
};

// 項目ごとに対話で聞く文。
const QUESTIONS: Record<AskedChoice, string> = {
	send_content:
		"Send content (prompts, responses, and tool input and output) from this machine? Without it, Harnessforce receives sessions, tokens, cost, and tool names and counts only [on/off]: ",
	mcp: "Turn on the Harnessforce MCP server for Codex (tools that look up Issues, Sessions, and Traces)? [on/off]: ",
};

// 1つの項目を対話で聞く。答えが`on`か`off`になるまで聞き直し、入力が終わればundefined。
export type Ask = (question: string) => Promise<string | undefined>;

const ASK_LIMIT = 3;

async function askOnOff(
	ask: Ask,
	choice: AskedChoice,
): Promise<boolean | undefined> {
	for (let i = 0; i < ASK_LIMIT; i += 1) {
		const answer = (await ask(QUESTIONS[choice]))?.trim().toLowerCase();
		if (answer === undefined) return undefined;
		if (answer === "on") return true;
		if (answer === "off") return false;
	}
	return undefined;
}

// 鍵があり真偽値であれば、その値。無い、または型が合わない鍵は選ばれていない。
function chosenValue(
	value: Readonly<Record<string, unknown>>,
	choice: AskedChoice,
): boolean | undefined {
	const current = value[choice];
	return typeof current === "boolean" ? current : undefined;
}

const AGENT_DIRS: Record<Agent, (env: Env, homeDir: string) => string> = {
	claude_code: (env, homeDir) =>
		absoluteEnv(env.CLAUDE_CONFIG_DIR) ?? join(homeDir, ".claude"),
	codex: (env, homeDir) =>
		absoluteEnv(env.CODEX_HOME) ?? join(homeDir, ".codex"),
};

const isDirectory = (path: string) =>
	stat(path).then(
		(found) => found.isDirectory(),
		() => false,
	);

// 端末で見つかったagent。agentが自分の設定のdirectoryを作るため、それの有無で見分ける。
async function foundAgents(env: Env, homeDir: string): Promise<Agent[]> {
	const found = await Promise.all(
		AGENTS.map(async (agent) =>
			(await isDirectory(AGENT_DIRS[agent](env, homeDir))) ? agent : undefined,
		),
	);
	return found.filter((agent) => agent !== undefined);
}

export type ResolvedChoices =
	| {
			kind: "ok";
			choices: LoginChoices;
			// `config.json`へ書き足す鍵。無ければ空。
			additions: Record<string, unknown>;
	  }
	// 対話できない端末で、flagで渡されなかった項目。additionsはflagで渡された項目。
	| {
			kind: "missing";
			missing: AskedChoice[];
			additions: Record<string, unknown>;
	  }
	| { kind: "unreadable" };

const isLegacyDefault = (
	value: Readonly<Record<string, unknown>>,
	key: string,
): boolean => {
	const legacy = value[LEGACY_DEFAULTS_KEY];
	return Array.isArray(legacy) && legacy.includes(key);
};

const isAgentList = (value: unknown): boolean =>
	Array.isArray(value) &&
	value.every((item) => (AGENTS as readonly unknown[]).includes(item));

/**
 * 今の`config.json`、flag、対話から、loginが使う選択を決める。flagは`config.json`の値より優先する。
 * `agents`が無い端末は、見つかったagentをすべて対象にし、見つかったときだけ記録する。askがundefinedの端末は対話できない。
 */
export async function resolveLoginChoices(
	settings: DeviceSettings,
	flags: ChoiceFlags,
	deps: { env: Env; homeDir: string; ask: Ask | undefined },
): Promise<ResolvedChoices> {
	if (settings.kind === "unreadable") return { kind: "unreadable" };
	const { value } = settings;
	const additions: Record<string, unknown> = {};
	// 形の読めない`agents`は、送らない側で読み（どのagentも対象にしない）、書き換えない。
	const found =
		value.agents === undefined
			? await foundAgents(deps.env, deps.homeDir)
			: isAgentList(value.agents)
				? undefined
				: [];
	// 1つも見つからない端末には記録しない。後で入れたagentを、次のloginが対象にできるようにするためである。
	if (value.agents === undefined && found !== undefined && found.length > 0)
		additions.agents = found;
	const values: Partial<Record<AskedChoice, boolean>> = {};
	const missing: AskedChoice[] = [];
	for (const choice of ASKED_CHOICES) {
		const flagged = flags[choice];
		if (flagged !== undefined) {
			values[choice] = flagged;
			// 渡された値は、この仕様より前の既定と同じ値でも利用者の選択として記録する。
			if (
				chosenValue(value, choice) !== flagged ||
				isLegacyDefault(value, choice)
			)
				additions[choice] = flagged;
			continue;
		}
		const current = chosenValue(value, choice);
		if (current !== undefined) {
			values[choice] = current;
			continue;
		}
		// 答えの無かった後は聞かない。stdinを閉じた（Ctrl-D）端末で、次の質問を待ち続けないためである。
		const answered =
			deps.ask && missing.length === 0
				? await askOnOff(deps.ask, choice)
				: undefined;
		if (answered === undefined) {
			missing.push(choice);
			continue;
		}
		values[choice] = answered;
		additions[choice] = answered;
	}
	if (missing.length > 0) return { kind: "missing", missing, additions };
	const agents = (found ?? value.agents) as Agent[];
	return {
		kind: "ok",
		choices: {
			agents: new Set(agents),
			sendContent: values.send_content as boolean,
			mcp: values.mcp as boolean,
		},
		additions,
	};
}

// 選んだ鍵は「この仕様より前の既定」から外す。
export function withAdditions(
	current: Readonly<Record<string, unknown>>,
	additions: Readonly<Record<string, unknown>>,
	legacyDefaultsKey: string,
): Record<string, unknown> {
	const legacy = current[legacyDefaultsKey];
	const names = Object.keys(additions);
	return {
		...current,
		...additions,
		...(Array.isArray(legacy) && names.length > 0
			? {
					[legacyDefaultsKey]: legacy.filter(
						(name) => !names.includes(name as string),
					),
				}
			: {}),
	};
}
