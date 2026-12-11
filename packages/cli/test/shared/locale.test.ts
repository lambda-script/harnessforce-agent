import { describe, expect, it } from "vitest";
import { localeOf } from "../../src/shared/locale.js";

describe("localeOf", () => {
	it.each([
		[{ LANG: "ja_JP.UTF-8" }, "ja"],
		[{ LANG: "ja" }, "ja"],
		[{ LANG: "en_US.UTF-8" }, "en"],
		[{ LANG: "C.UTF-8" }, "en"],
		[{}, "en"],
		// POSIXの優先順: LC_ALL、LC_MESSAGES、LANGの順に、空でない最初の値。
		[{ LC_ALL: "en_US.UTF-8", LANG: "ja_JP.UTF-8" }, "en"],
		[{ LC_MESSAGES: "ja_JP.UTF-8", LANG: "en_US.UTF-8" }, "ja"],
		[{ LC_ALL: "", LC_MESSAGES: "", LANG: "ja_JP.UTF-8" }, "ja"],
	] as const)("reads %o as %s", (env, locale) =>
		expect(localeOf(env)).toBe(locale),
	);
});
