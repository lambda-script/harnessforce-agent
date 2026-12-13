import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import { isObject } from "@harnessforce/agent-core/object";
import { parseDeviceChoices } from "../allow/choices.js";
import {
	type DeviceSettings,
	readDeviceSettings,
} from "../config/device-settings.js";
import { scopedDeviceSettings, sendContentOf } from "../config/scopes.js";
import { DEVICE_DESTINATION_KEYS } from "../destinations.js";
import type { ContentChoice } from "./attributes.js";

// client-collection-control.md「転送口へ向ける設定」: 受け口の番号と、転送口を動かしてよい端末かの読み取り。

/** `config.json`の、転送口の受け口の番号の鍵。 */
export const FORWARD_PORT_KEY = "forward_port";
// 既定は1で始まる5桁の番号。WSLの中は、mirroredのnetworkでWindowsと`127.0.0.1`の番号を共有するため、別の番号にする。
export const DEFAULT_FORWARD_PORT = 14318;
export const DEFAULT_FORWARD_PORT_WSL = 14319;

const isPort = (value: unknown): value is number =>
	typeof value === "number" &&
	Number.isInteger(value) &&
	value >= 1 &&
	value <= 65535;

export function forwardPortOf(settings: DeviceSettings): number | undefined {
	if (settings.kind !== "ok") return undefined;
	const port = settings.value[FORWARD_PORT_KEY];
	return isPort(port) ? port : undefined;
}

export type ForwardEligibility =
	| { kind: "ok"; port: number }
	// loginしていない、Codexを対象のagentから外した、loginが番号を決めていない。
	| { kind: "off"; reason: string };

/**
 * 転送口を起動してよい端末か（「転送口の起動」: logoutの後と、Codexを対象から外した端末では起動しない）。
 * 読めない`config.json`も起動しない側で読む。
 */
export function forwardEligibility(
	settings: DeviceSettings,
): ForwardEligibility {
	if (settings.kind !== "ok")
		return { kind: "off", reason: "config.json cannot be read" };
	const endpoint =
		settings.value[DEVICE_DESTINATION_KEYS.HARNESSFORCE_ENDPOINT];
	if (typeof endpoint !== "string" || endpoint === "")
		return { kind: "off", reason: "not logged in" };
	if (!parseDeviceChoices(settings).agents.has("codex"))
		return { kind: "off", reason: "Codex is not a selected agent" };
	const port = forwardPortOf(settings);
	return port === undefined
		? { kind: "off", reason: "harnessforce login has not set the port" }
		: { kind: "ok", port };
}

const NO_CONTENT: ContentChoice = { prompts: false, modelAndTools: false };

// sessionの本文の区分と、`Harnessforce-Send-Content`に示す、scopeで狭めた端末の本文の送信の設定。
export type SessionContent = { choice: ContentChoice; isContentOn: boolean };

/**
 * この端末が送る本文の区分（「転送口が送る属性」）。`harnessforce login`と`harnessforce config`が`[otel]`の
 * `log_user_prompt`と`log_agent_responses`を書く規則と同じであり、その2つと端末の本文の送信の設定から読む。
 * 読めない設定は送らない側で読む。codexHomeは、recordを送るsessionの`CODEX_HOME`である。
 */
export async function readContentChoice(
	homeDir: string,
	codexHome: string,
): Promise<SessionContent> {
	// そのsessionの`CODEX_HOME`のscopeが端末の本文の送信を狭める（client-collection-control.md「config directoryごとの設定」）。
	const settings = scopedDeviceSettings(
		await readDeviceSettings(homeDir),
		resolve(codexHome),
	);
	const isContentOn = sendContentOf(settings) === true;
	const none = { choice: NO_CONTENT, isContentOn };
	if (settings.kind !== "ok" || settings.value.send_content !== true)
		return none;
	try {
		const config: unknown = parse(
			await readFile(join(codexHome, "config.toml"), "utf8"),
		);
		const otel = isObject(config) && isObject(config.otel) ? config.otel : {};
		return {
			choice: {
				prompts: otel.log_user_prompt === true,
				modelAndTools: otel.log_agent_responses === true,
			},
			isContentOn,
		};
	} catch {
		return none;
	}
}
