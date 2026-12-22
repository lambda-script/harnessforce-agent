import { stat } from "node:fs/promises";
import { join } from "node:path";
import { absoluteEnv } from "@harnessforce/agent-core/config/scope";
import type { Env } from "@harnessforce/agent-core/types";
import { AGENTS, type Agent, LEGACY_DEFAULTS_KEY } from "../allow/choices.js";
import type { DeviceSettings } from "../config/device-settings.js";

import {
	isPresetName,
	type PresetName,
	presetAdditions,
} from "../config/presets.js";

// client-collection-control.md「loginが聞くこと、書くもの」: loginがagentの設定を書くのに要る端末の選択。
// 端末の選択は構成（preset）で決める。構成を選んでいない端末では、対話できればloginが構成の画面で聞き、
// 対話できなければ必要なflagを示して終える。

// 構成が決め、flagで1つずつ変えられる項目。対象のagentは聞かず、端末で見つかったagentをすべて対象にする（同「構成」）。
const PRESET_CHOICES = ["send_content", "mcp"] as const;
type PresetChoice = (typeof PRESET_CHOICES)[number];

// flagで渡された値。undefinedは渡されていない。
export type ChoiceFlags = Partial<Record<PresetChoice, boolean>> & {
	preset?: PresetName;
	// 構成によらない選択（`--usage-limits`）。構成は展開せず、選んでいない端末は送る。
	send_usage_limits?: boolean;
};

export type LoginChoices = {
	agents: ReadonlySet<Agent>;
	sendContent: boolean;
	mcp: boolean;
};

// 対話できる端末で、構成とProjectを聞く。入力が終わればundefined。
export type Ask = (question: string) => Promise<string | undefined>;

// 鍵があり真偽値であれば、その値。無い、または型が合わない鍵は選ばれていない。
function chosenValue(
	value: Readonly<Record<string, unknown>>,
	choice: PresetChoice,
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
export async function foundAgents(env: Env, homeDir: string): Promise<Agent[]> {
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
	// 構成を選んでいない端末。additionsは見つかったagentとflagで渡された項目。
	| { kind: "needsPreset"; additions: Record<string, unknown> }
	| { kind: "unreadable" };

const isLegacyDefault = (
	value: Readonly<Record<string, unknown>>,
	key: string,
): boolean => {
	const legacy = value[LEGACY_DEFAULTS_KEY];
	return Array.isArray(legacy) && legacy.includes(key);
};

// この仕様より前の端末は、従来の送信を構成として扱う（allowの判定と同じ）。
const hasPreset = (value: Readonly<Record<string, unknown>>): boolean => {
	const legacy = value[LEGACY_DEFAULTS_KEY];
	// 移行が付けた「この仕様より前の既定」の鍵があれば、項目をすべて選び直して空になっても構成を選んだ端末である。
	return isPresetName(value.preset) || Array.isArray(legacy);
};

const isAgentList = (value: unknown): boolean =>
	Array.isArray(value) &&
	value.every((item) => (AGENTS as readonly unknown[]).includes(item));

/**
 * 今の`config.json`とflagから、loginが使う選択を決める。`--preset`は構成の中身を展開し、`--send-content`と`--mcp`は
 * その上に1つずつ変える。`agents`が無い端末は、見つかったagentをすべて対象にし、見つかったときだけ記録する。
 */
export async function resolveLoginChoices(
	settings: DeviceSettings,
	flags: ChoiceFlags,
	deps: { env: Env; homeDir: string },
	// 組織が配った構成。選んだ構成がこれと違う端末は、構成を選んでいない端末として聞き直す。
	managedPreset?: PresetName,
): Promise<ResolvedChoices> {
	if (settings.kind === "unreadable") return { kind: "unreadable" };
	const { value } = settings;
	const additions: Record<string, unknown> =
		flags.preset === undefined ? {} : presetAdditions(value, flags.preset);
	const effective = { ...value, ...additions };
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
	const values: Partial<Record<PresetChoice, boolean>> = {};
	for (const choice of PRESET_CHOICES) {
		const flagged = flags[choice];
		if (flagged === undefined) {
			// 構成を選んだ端末で鍵が無い、型が合わない値は、送らない側で読む。
			values[choice] = chosenValue(effective, choice) ?? false;
			continue;
		}
		values[choice] = flagged;
		// 渡された値は、この仕様より前の既定と同じ値でも利用者の選択として記録する。
		if (
			chosenValue(effective, choice) !== flagged ||
			isLegacyDefault(value, choice)
		)
			additions[choice] = flagged;
	}
	if (
		!hasPreset(effective) ||
		(managedPreset !== undefined && effective.preset !== managedPreset)
	)
		return { kind: "needsPreset", additions };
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
