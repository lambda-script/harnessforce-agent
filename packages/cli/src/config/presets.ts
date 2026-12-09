import type { SessionContextLevel } from "@harnessforce/agent-core/session-context";

// client-collection-control.md「構成」: 利用者が答えるのは構成と送るProjectだけとし、細かい項目は構成の中身に含める。
// 構成を選ぶと、その時点の中身を項目ごとに`config.json`へ展開し、名前と版を併せて記録する。後の版で中身が変わっても、
// `harnessforce config preset`で選び直すまで、選んだ端末の値は変えない。

const PRESET_NAMES = ["metadata", "team"] as const;
export type PresetName = (typeof PRESET_NAMES)[number];

type PresetValues = {
	send_content: boolean;
	mcp: boolean;
	session_context: SessionContextLevel;
};

type Preset = {
	// 中身を変えたら上げる。`harnessforce status`が、選んだ版と今の版の差を示す。
	version: number;
	values: PresetValues;
	// 構成を選んだときにsetupが1回だけ実行する動作。鍵を持たない（同「端末の選択」）。
	isImporting: boolean;
};

export const PRESETS: Readonly<Record<PresetName, Preset>> = {
	metadata: {
		version: 1,
		values: { send_content: false, mcp: false, session_context: "minimal" },
		isImporting: false,
	},
	team: {
		version: 1,
		values: { send_content: true, mcp: true, session_context: "full" },
		isImporting: true,
	},
};

export const isPresetName = (value: unknown): value is PresetName =>
	(PRESET_NAMES as readonly unknown[]).includes(value);

// 構成を最初に選んだときだけ展開する、構成によらない選択の値（同「構成によらない選択」）。選び直しても変えず、
// 利用者が先に選んだ値も変えない。
const FIRST_CHOICE_DEFAULTS = {
	require_link: false,
	omit_config_and_usage: false,
	plugin_auto_update: true,
} as const;

type Settings = Readonly<Record<string, unknown>>;

/** 構成を選んだときに`config.json`へ足す鍵。`withAdditions`で書き、選んだ鍵を「この仕様より前の既定」から外す。 */
export function presetAdditions(
	current: Settings,
	name: PresetName,
): Record<string, unknown> {
	const { version, values } = PRESETS[name];
	const firstChoice = Object.fromEntries(
		Object.entries(FIRST_CHOICE_DEFAULTS).filter(
			([key]) => current[key] === undefined,
		),
	);
	return { ...firstChoice, ...values, preset: name, preset_version: version };
}

// `config.json`の鍵と、commandの名前。
const OPTION_NAMES = {
	send_content: "send-content",
	mcp: "mcp",
	session_context: "session-context",
} as const satisfies Record<keyof PresetValues, string>;

export type PresetStatus = {
	name: PresetName;
	// 選んだときの版。読めない値はnull。
	version: number | null;
	// 今のCLIが持つ同じ構成の版。
	latest_version: number;
	// 今の版の構成の中身と違う端末の値。
	differences: { option: string; value: unknown; preset: unknown }[];
};

/** 選んだ構成と、今の版の構成の中身との差。`harnessforce status --json`の形。構成を選んでいない端末はnull。 */
export function presetStatus(value: Settings): PresetStatus | null {
	const { preset: name, preset_version: version } = value;
	if (!isPresetName(name)) return null;
	const preset = PRESETS[name];
	return {
		name,
		version:
			typeof version === "number" && Number.isInteger(version) ? version : null,
		latest_version: preset.version,
		differences: (
			Object.entries(preset.values) as [keyof PresetValues, unknown][]
		)
			// 値の無い鍵は、利用者が変えたものではない。読み方はそれぞれの鍵の既定に従う。
			.filter(
				([key, expected]) =>
					value[key] !== undefined && value[key] !== expected,
			)
			.map(([key, expected]) => ({
				option: OPTION_NAMES[key],
				value: value[key],
				preset: expected,
			})),
	};
}
