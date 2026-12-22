import type { SessionContextLevel } from "@harnessforce/agent-core/session-context";

// client-collection-control.md「構成」: 利用者が答えるのは構成と送るProjectだけとし、細かい項目は構成の中身に含める。
// 構成を選ぶと、その時点の中身を項目ごとに`config.json`へ展開し、名前と版を併せて記録する。後の版で中身が変わっても、
// `harnessforce config preset`で選び直すまで、選んだ端末の値は変えない。

const PRESET_NAMES = ["metadata", "team"] as const;
export type PresetName = (typeof PRESET_NAMES)[number];

type PresetValues = {
	send_content: boolean;
	send_recordings: boolean;
	mcp: boolean;
	session_context: SessionContextLevel;
};

// 構成を最初に選んだときだけ展開する、構成によらない選択の値（client-collection-control.md「構成によらない選択」）。
// 選び直しても変えず、利用者が先に選んだ値も変えない。
type FirstChoiceDefaults = {
	require_link: boolean;
	omit_config_and_usage: boolean;
	plugin_auto_update: boolean;
};

type Preset = {
	// 中身を変えたら上げる。`harnessforce status`が、選んだ版と今の版の差を示す。
	version: number;
	values: PresetValues;
	firstChoice: FirstChoiceDefaults;
	// 構成を選んだときにsetupが1回だけ実行する動作。鍵を持たない（同「端末の選択」）。
	isImporting: boolean;
};

export const PRESETS: Readonly<Record<PresetName, Preset>> = {
	metadata: {
		version: 2,
		values: {
			send_content: false,
			send_recordings: false,
			mcp: false,
			session_context: "minimal",
		},
		// 何も送らない状態から始め、この端末で`harnessforce link`したrepositoryだけを送る。pluginは確かめた版に留める。
		firstChoice: {
			require_link: true,
			omit_config_and_usage: false,
			plugin_auto_update: false,
		},
		isImporting: false,
	},
	team: {
		version: 2,
		values: {
			send_content: true,
			send_recordings: true,
			mcp: true,
			session_context: "full",
		},
		firstChoice: {
			require_link: false,
			omit_config_and_usage: false,
			plugin_auto_update: true,
		},
		isImporting: true,
	},
};

export const isPresetName = (value: unknown): value is PresetName =>
	(PRESET_NAMES as readonly unknown[]).includes(value);

type Settings = Readonly<Record<string, unknown>>;

/** 構成を選んだときに`config.json`へ足す鍵。`withAdditions`で書き、選んだ鍵を「この仕様より前の既定」から外す。 */
export function presetAdditions(
	current: Settings,
	name: PresetName,
): Record<string, unknown> {
	const { version, values, firstChoice: defaults } = PRESETS[name];
	const firstChoice = Object.fromEntries(
		Object.entries(defaults).filter(([key]) => current[key] === undefined),
	);
	return { ...firstChoice, ...values, preset: name, preset_version: version };
}

// `config.json`の鍵と、commandの名前。
const OPTION_NAMES = {
	send_content: "send-content",
	send_recordings: "send-recordings",
	mcp: "mcp",
	session_context: "session-context",
} as const satisfies Record<keyof PresetValues, string>;
const FIRST_CHOICE_OPTION_NAMES = {
	require_link: "require-link",
	omit_config_and_usage: "omit-config-and-usage",
	plugin_auto_update: "plugin-auto-update",
} as const satisfies Record<keyof FirstChoiceDefaults, string>;

// 構成によらない選択の、送るものを狭める側の値。
const RESTRICTING = {
	require_link: true,
	omit_config_and_usage: true,
	plugin_auto_update: false,
} as const satisfies FirstChoiceDefaults;

type OptionDifference = { option: string; value: unknown; preset: unknown };

export type PresetStatus = {
	name: PresetName;
	// 選んだときの版。読めない値はnull。
	version: number | null;
	// 今のCLIが持つ同じ構成の版。
	latest_version: number;
	// 今の版の構成の中身と違う端末の値。
	differences: OptionDifference[];
	// 構成を最初に選んだときに展開する、構成によらない選択の値。commandの名前ごと。
	first_choice: Record<string, boolean>;
	// 構成によらない選択のうち、構成が最初に狭める値より広く送る端末の値。選び直しても揃わず、`harnessforce config set`で揃える。
	// 利用者が構成より狭めた値は、利用者の選択であり、差として示さない。
	first_choice_differences: OptionDifference[];
};

// 値の無い鍵は、利用者が変えたものではない。読み方はそれぞれの鍵の既定に従う。
const differencesOf = (
	value: Settings,
	expected: Readonly<Record<string, unknown>>,
	names: Readonly<Record<string, string>>,
): OptionDifference[] =>
	Object.entries(expected)
		.filter(
			([key, preset]) => value[key] !== undefined && value[key] !== preset,
		)
		.map(([key, preset]) => ({
			option: names[key] ?? key,
			value: value[key],
			preset,
		}));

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
		differences: differencesOf(value, preset.values, OPTION_NAMES),
		first_choice: Object.fromEntries(
			Object.entries(preset.firstChoice).map(([key, defaultValue]) => [
				FIRST_CHOICE_OPTION_NAMES[key as keyof FirstChoiceDefaults],
				defaultValue,
			]),
		),
		first_choice_differences: differencesOf(
			value,
			Object.fromEntries(
				Object.entries(preset.firstChoice).filter(
					([key, defaultValue]) =>
						defaultValue === RESTRICTING[key as keyof FirstChoiceDefaults],
				),
			),
			FIRST_CHOICE_OPTION_NAMES,
		),
	};
}
