import { join } from "node:path";
import { readJsonObjectFile } from "@harnessforce/agent-core/config/files";
import type { KeyKind } from "@harnessforce/agent-core/ingest";
import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";

// `harnessforce allow`の判定を通さずに送るkeyと、その送信先。endpointがundefinedなら送信先が無い。
export type FixedKey = {
	key: string;
	endpoint: string | undefined;
	keyKind: Exclude<KeyKind, "user">;
};

// plugin.jsonの`userConfig`の`ingest_key`と`ingest_endpoint`。Claude Codeはhookへ`CLAUDE_PLUGIN_OPTION_<KEY>`で渡す。
const PLUGIN_KEY_VARIABLE = "CLAUDE_PLUGIN_OPTION_INGEST_KEY";
const PLUGIN_ENDPOINT_VARIABLE = "CLAUDE_PLUGIN_OPTION_INGEST_ENDPOINT";
// `ingest_endpoint`を設定しない端末の送信先。Claude Codeは`userConfig`の`default`をhookへ渡さないため、hookが持つ。
const DEFAULT_PLUGIN_ENDPOINT = "https://ingest.harnessforce.dev";

// repositoryが書けるClaude Codeのsettings。
const PROJECT_SETTINGS = [
	".claude/settings.json",
	".claude/settings.local.json",
] as const;

const noGuard = () => {};

async function readProjectEnv(
	projectDir: string | undefined,
): Promise<Record<string, unknown>[]> {
	if (!projectDir) return [];
	const settings = await Promise.all(
		PROJECT_SETTINGS.map((path) =>
			readJsonObjectFile(join(projectDir, path), noGuard),
		),
	);
	return settings.flatMap((value) => (isObject(value?.env) ? [value.env] : []));
}

/**
 * pluginの設定の値。Claude Codeは設定の無いoptionの変数を消さないため、repositoryのsettingsの`env`が書いた同じ名前の
 * 変数がそのままhookへ届く。repositoryのsettingsと同じ値は、repositoryが書いた値として読まない。
 */
const pluginOption = (
	env: Env,
	projectEnv: readonly Record<string, unknown>[],
	name: string,
) => {
	const value = env[name];
	if (!value) return undefined;
	return projectEnv.some((entry) => entry[name] === value) ? undefined : value;
};

/**
 * managed settingsのfileのWorkspace用のkeyと、無ければpluginの設定のkey。どちらも無ければundefined。
 * 優先は、組織が配るmanaged settings、利用者がpluginに設定したkey、`harnessforce login`のkeyの順とする。
 * managed settingsは組織の決定であり、pluginに設定したkeyはそのkeyのWorkspaceへ全てのsessionを送るという利用者の決定である。
 */
export async function readFixedKey(
	managedDir: string,
	env: Env,
): Promise<FixedKey | undefined> {
	const managed = await readManagedEnv(managedDir, [
		"HARNESSFORCE_INGEST_KEY",
		"HARNESSFORCE_ENDPOINT",
	]);
	if (managed.HARNESSFORCE_INGEST_KEY)
		return {
			key: managed.HARNESSFORCE_INGEST_KEY,
			endpoint: managed.HARNESSFORCE_ENDPOINT,
			keyKind: "workspace",
		};
	if (!env[PLUGIN_KEY_VARIABLE]) return undefined;
	const projectEnv = await readProjectEnv(env.CLAUDE_PROJECT_DIR);
	const key = pluginOption(env, projectEnv, PLUGIN_KEY_VARIABLE);
	if (!key) return undefined;
	return {
		key,
		endpoint:
			pluginOption(env, projectEnv, PLUGIN_ENDPOINT_VARIABLE) ??
			DEFAULT_PLUGIN_ENDPOINT,
		keyKind: "plugin",
	};
}
