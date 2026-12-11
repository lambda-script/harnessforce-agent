import type { Env } from "@harnessforce/agent-core/types";

/** 表示の言語。日本語の環境だけ`ja`とし、それ以外は英語で示す。 */
export type Locale = "ja" | "en";

/**
 * 表示の言語を、POSIXの優先順（`LC_ALL`、`LC_MESSAGES`、`LANG`の順に、空でない最初の値）で決める。
 * 例: `ja_JP.UTF-8` → `ja`、`C.UTF-8`や未設定 → `en`。
 */
export function localeOf(env: Env): Locale {
	const value = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find(
		(candidate) => candidate !== undefined && candidate !== "",
	);
	return value?.toLowerCase().startsWith("ja") ? "ja" : "en";
}
