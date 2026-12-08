import { updateDeviceSettings } from "../config/device-settings.js";
import { LEGACY_DEFAULTS_KEY } from "./choices.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前の端末は、従来どおり送り、`harnessforce status`と
// sessionの開始の次の1回で、選び直す手順を1行で示す。示した場所は`config.json`に記録し、2回目は示さない。

export type LegacyNoticeSurface = "status" | "session_start";

const SHOWN_KEY = "legacy_notices_shown";
// 選び直す手順を示す鍵。どれかが「この仕様より前の既定」のままなら示す。
const NOTICED_KEYS = ["send_content", "include_projects"];

export const LEGACY_NOTICE =
	"This machine still sends as it did before you could choose what it sends: content on, and every Project of the Workspace. To choose again, run `harnessforce config set send-content off` or `harnessforce config add include-project <key>`, and see `harnessforce status`";

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** 示す1行。示すべきでない、または記録できない場合はundefined。 */
export async function takeLegacyNotice(
	homeDir: string,
	surface: LegacyNoticeSurface,
): Promise<string | undefined> {
	let isDue = false;
	const written = await updateDeviceSettings(homeDir, (current) => {
		const legacy = stringsOf(current[LEGACY_DEFAULTS_KEY]);
		const shown = stringsOf(current[SHOWN_KEY]);
		if (!NOTICED_KEYS.some((key) => legacy.includes(key))) return undefined;
		if (shown.includes(surface)) return undefined;
		isDue = true;
		return { ...current, [SHOWN_KEY]: [...shown, surface] };
	});
	return written === "ok" && isDue ? LEGACY_NOTICE : undefined;
}
