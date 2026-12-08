import {
	readDeviceSettings,
	updateDeviceSettings,
} from "../config/device-settings.js";
import { LEGACY_DEFAULTS_KEY } from "./choices.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前の端末は、従来どおり送り、`harnessforce status`と
// sessionの開始の次の1回で、選び直す手順を1行で示す。示した場所は`config.json`に記録し、2回目は示さない。

export type LegacyNoticeSurface = "status" | "session_start";

const SHOWN_KEY = "legacy_notices_shown";
// 選び直す手順を示す鍵。どれかが「この仕様より前の既定」のままなら示す。
const NOTICED_KEYS = ["send_content", "include_projects"];

// 本文の送信は今の値で書く。この仕様より前の端末でも、利用者が前の版で`off`にしていることがあるためである。
export const legacyNotice = (sendContent: boolean, isAllProjects: boolean) =>
	`This machine still sends as it did before you could choose what it sends: content ${sendContent ? "on" : "off"}${isAllProjects ? ", and every Project of the Workspace" : ""}. To choose again, run \`harnessforce config set send-content on|off\` or \`harnessforce config add include-project <key>\`, and see \`harnessforce status\``;

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** その場所でまだ示していなければ、示す1行。示しただけでは記録しない（markLegacyNoticeShown）。 */
export async function dueLegacyNotice(
	homeDir: string,
	surface: LegacyNoticeSurface,
): Promise<string | undefined> {
	const settings = await readDeviceSettings(homeDir);
	if (settings.kind === "unreadable") return undefined;
	const { value } = settings;
	const legacy = stringsOf(value[LEGACY_DEFAULTS_KEY]);
	if (!NOTICED_KEYS.some((key) => legacy.includes(key))) return undefined;
	if (stringsOf(value[SHOWN_KEY]).includes(surface)) return undefined;
	return legacyNotice(
		// 型が合わない値は、送らない側で読む（client-collection-control.md「構成」）。
		value.send_content === true,
		legacy.includes("include_projects"),
	);
}

/** 利用者へ示した場所を記録する。示せなかった1行は、次の機会にもう一度示す。 */
export async function markLegacyNoticeShown(
	homeDir: string,
	surface: LegacyNoticeSurface,
): Promise<void> {
	await updateDeviceSettings(homeDir, (current) => {
		const shown = stringsOf(current[SHOWN_KEY]);
		if (shown.includes(surface)) return undefined;
		return { ...current, [SHOWN_KEY]: [...shown, surface] };
	});
}
