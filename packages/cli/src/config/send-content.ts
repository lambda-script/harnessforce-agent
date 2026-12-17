import { readManagedEnv } from "@harnessforce/agent-core/managed";
import type { Env } from "@harnessforce/agent-core/types";
import { parseDeviceChoices } from "../allow/choices.js";
import {
	CHECKED_CONTENT_ENV,
	isContentValueOn,
} from "../shared/login-settings.js";
import { readUserSettings, userSettingsPath } from "../shared/settings.js";
import { readDeviceSettings } from "./device-settings.js";
import { sendContentOf } from "./scopes.js";

// 端末が本文を実際に送るかの、表示のための読み方（`config get send-content`と`status`）。送信の側は`send_content`の鍵が無い端末を
// 「送る」と読むが、その読み方が効くのは他の判定が送ると決めた後だけで、構成を選んでいない端末は判定（`no_preset`）で止まる。

type ContentDeps = { env: Env; homeDir: string; managedDir: string };

/** managed settingsのfileがWorkspace用のkeyを配った端末。構成を選ばず、loginもしなくても送る。 */
export const hasWorkspaceKey = async (managedDir: string): Promise<boolean> =>
	Boolean(
		(await readManagedEnv(managedDir, ["HARNESSFORCE_INGEST_KEY"]))
			.HARNESSFORCE_INGEST_KEY,
	);

export type ClaudeCodeContent = {
	isSent: boolean;
	// `managed`はmanaged settingsの本文の変数、`settings`は利用者のClaude Codeの設定かshellの変数、`choice`は端末の選択が決めた。
	decidedBy: "managed" | "choice" | "settings";
};

/**
 * 送ると決まったClaude Codeのsessionが本文を送るか。managed settingsの変数は端末の選択より優先される。本文を送らない端末では、
 * 他の変数が有効でも`otel-headers`がkeyを出さない。送る端末の変数は、利用者用のkeyでは`harnessforce login`が書き、
 * Workspace用のkeyの端末では誰も書いていないことがあるため、実際の値を読む。
 */
export async function claudeCodeContent(
	deps: ContentDeps,
	isChosen: boolean,
	key: "user" | "workspace",
): Promise<ClaudeCodeContent> {
	const managed = await readManagedEnv(deps.managedDir, CHECKED_CONTENT_ENV);
	const isManaged = CHECKED_CONTENT_ENV.some(
		(name) => managed[name] !== undefined,
	);
	if (
		CHECKED_CONTENT_ENV.some(
			(name) => managed[name] !== undefined && isContentValueOn(managed[name]),
		)
	)
		return { isSent: true, decidedBy: "managed" };
	if (!isChosen) return { isSent: false, decidedBy: "choice" };
	const open = CHECKED_CONTENT_ENV.filter(
		(name) => managed[name] === undefined,
	);
	if (key === "user") {
		// loginは`OTEL_LOG_RAW_API_BODIES`を書かない。
		const isSent = open.some((name) => name !== "OTEL_LOG_RAW_API_BODIES");
		return { isSent, decidedBy: isSent ? "choice" : "managed" };
	}
	const read = await readUserSettings(userSettingsPath(deps.env, deps.homeDir));
	const settings =
		read.kind === "ok"
			? ((read.settings.env ?? {}) as Record<string, unknown>)
			: {};
	const isSent = open.some((name) => {
		const value = settings[name] ?? deps.env[name];
		return typeof value === "string" && isContentValueOn(value);
	});
	return {
		isSent,
		decidedBy: !isSent && isManaged ? "managed" : "settings",
	};
}

/**
 * `harnessforce config get send-content`の値。構成を選んだ端末では端末の選択そのもの、選んでいない端末では実際の送信である。
 * isSavedOnWithoutPresetは、構成を選ばずに`on`を保存した端末で、保存した値と答えが違うことを示す。
 */
export async function readShownSendContent(
	deps: ContentDeps,
): Promise<{ isOn: boolean; isSavedOnWithoutPreset: boolean } | "unreadable"> {
	const settings = await readDeviceSettings(deps.homeDir);
	const choice = sendContentOf(settings);
	if (settings.kind === "unreadable" || choice === "unreadable")
		return "unreadable";
	if (parseDeviceChoices(settings).hasPreset)
		return { isOn: choice, isSavedOnWithoutPreset: false };
	if (await hasWorkspaceKey(deps.managedDir))
		return {
			isOn: (await claudeCodeContent(deps, choice, "workspace")).isSent,
			isSavedOnWithoutPreset: false,
		};
	return {
		isOn: false,
		isSavedOnWithoutPreset: settings.value.send_content === true,
	};
}
