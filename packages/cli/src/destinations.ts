import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import { readDeviceSettings } from "./config/device-settings.js";
import { readUserSettings } from "./shared/settings.js";

// correlation.md「CLIの宛先の決め方」。harnessforce runとharnessforce importはClaude Codeの外のshellから起動され、
// user settingsのenvは環境に無いため、harnessforce loginが書いた値を読む。Claude Codeを選ばなかった端末はuser settingsに
// 値が無いため、`~/.harnessforce/config.json`の値を最後に読む。値の検査は呼び出し側が確かめる順に行う。
// `workspaceId`は直近にloginしたWorkspaceで、送るWorkspaceを決めない（client-collection-control.md「Workspaceと端末」）。
export type CliDestinations = {
	workspaceId: string | undefined;
	ingestEndpoint: string | undefined;
	readApiUrl: string;
};

const NAMES = [
	"HARNESSFORCE_URL",
	"HARNESSFORCE_ENDPOINT",
	"HARNESSFORCE_WORKSPACE_ID",
] as const;
type Name = (typeof NAMES)[number];

// 読めないuser settingsは値を持たないものとして扱い、harnessforce loginを案内する。
export async function readSettingsEnv(
	settingsPath: string,
): Promise<Partial<Record<Name, string>>> {
	const read = await readUserSettings(settingsPath);
	const env = read.kind === "ok" ? read.settings.env : undefined;
	if (!isObject(env)) return {};
	return Object.fromEntries(
		NAMES.flatMap((name) =>
			typeof env[name] === "string" && env[name] ? [[name, env[name]]] : [],
		),
	);
}

// `harnessforce login`が`config.json`へ保存する3つの鍵（correlation.md「CLI」の手順6）。
export const DEVICE_DESTINATION_KEYS = {
	HARNESSFORCE_URL: "url",
	HARNESSFORCE_ENDPOINT: "ingest_endpoint",
	HARNESSFORCE_WORKSPACE_ID: "workspace_id",
} as const satisfies Record<Name, string>;

// 読めない`config.json`と、文字列でない値は、値を持たないものとして扱う。
export async function readDeviceDestinations(
	homeDir: string,
): Promise<Partial<Record<Name, string>>> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable") return {};
	return Object.fromEntries(
		NAMES.flatMap((name) => {
			const value = settings.value[DEVICE_DESTINATION_KEYS[name]];
			return typeof value === "string" && value ? [[name, value]] : [];
		}),
	);
}

export async function resolveCliDestinations(
	env: Env,
	settingsPath: string,
	defaultUrl: string,
	homeDir: string,
): Promise<CliDestinations> {
	const [settings, device] = await Promise.all([
		readSettingsEnv(settingsPath),
		readDeviceDestinations(homeDir),
	]);
	const pick = (name: Name) => env[name] || settings[name] || device[name];
	return {
		workspaceId: pick("HARNESSFORCE_WORKSPACE_ID"),
		ingestEndpoint: pick("HARNESSFORCE_ENDPOINT"),
		readApiUrl: pick("HARNESSFORCE_URL") ?? defaultUrl,
	};
}
