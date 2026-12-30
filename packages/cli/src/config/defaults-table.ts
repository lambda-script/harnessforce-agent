import type { PRESETS } from "./presets.js";

// 構成（preset）が決める項目の既定値の表。文書へ埋め込む表と、npm packageへ入れるJSON（dist/config-defaults.json）の正本である。
// buildのNode.jsはこのfileを型を除いて直接読むため、実行時のimportを持たない。構成の中身は引数で受け取る。

type Presets = typeof PRESETS;
type PresetValue = boolean | string;

// 構成を選んでいない端末で、`harnessforce config get <name>`が答える値。構成を選んでいない端末は何も送らない
// （`send-content`の`off`はその表示であり、保存された値ではない）。`defaults-table.test.ts`が実際のcommandの出力と照合する。
const NO_PRESET: Readonly<Record<string, PresetValue>> = {
	"send-content": false,
	"send-recordings": false,
	mcp: false,
	"session-context": "full",
	"require-link": true,
	"omit-config-and-usage": true,
	"repository-rules": true,
	"plugin-auto-update": true,
};

type DefaultsRow = {
	setting: string;
	noPreset: PresetValue;
	metadata: PresetValue;
	team: PresetValue;
};

export type DefaultsTable = {
	// 選んだ構成の版。構成の中身を変えたら上がる。
	versions: { metadata: number; team: number };
	rows: DefaultsRow[];
};

/** 構成の中身から表の行を作る。構成によらない選択の値は、構成を最初に選んだときだけ展開される。 */
export function defaultsOf(presets: Presets): DefaultsTable {
	const { metadata, team } = presets;
	const row = (
		setting: string,
		of: (preset: Presets[keyof Presets]) => PresetValue,
	): DefaultsRow => ({
		setting,
		noPreset: NO_PRESET[setting] ?? "-",
		metadata: of(metadata),
		team: of(team),
	});
	return {
		versions: { metadata: metadata.version, team: team.version },
		rows: [
			row("send-content", (p) => p.values.send_content),
			row("send-recordings", (p) => p.values.send_recordings),
			row("mcp", (p) => p.values.mcp),
			row("session-context", (p) => p.values.session_context),
			row("require-link", (p) => p.firstChoice.require_link),
			row("omit-config-and-usage", (p) => p.firstChoice.omit_config_and_usage),
			// 鍵を展開せず、構成の名前で決まる（catch-layers.md「規則を作る処理」の止め方）。
			row("repository-rules", (p) => p === team),
			row("plugin-auto-update", (p) => p.firstChoice.plugin_auto_update),
		],
	};
}

const show = (value: PresetValue) =>
	typeof value === "boolean" ? (value ? "on" : "off") : value;

/** 文書へ埋め込むMarkdownの表。 */
export function renderDefaultsTable({ rows }: DefaultsTable): string {
	return [
		"| Setting | No preset chosen | `metadata` preset | `team` preset |",
		"| --- | --- | --- | --- |",
		...rows.map(
			(r) =>
				`| \`${r.setting}\` | ${show(r.noPreset)} | ${show(r.metadata)} | ${show(r.team)} |`,
		),
	].join("\n");
}

/** npm packageへ入れるJSON。文書が後で照合する形（値はcommandが答える`on`、`off`、`full`などの文字列）。 */
export function defaultsJson(table: DefaultsTable): string {
	return `${JSON.stringify(
		{
			preset_versions: table.versions,
			settings: Object.fromEntries(
				table.rows.map((r) => [
					r.setting,
					{
						no_preset: show(r.noPreset),
						metadata: show(r.metadata),
						team: show(r.team),
					},
				]),
			),
		},
		null,
		"\t",
	)}\n`;
}

export const DEFAULTS_BEGIN = "<!-- defaults-table:begin -->";
export const DEFAULTS_END = "<!-- defaults-table:end -->";

/** 印の間を表で置き換えた文書。印が無い、または対になっていなければundefined。 */
export function embedDefaults(text: string, table: string): string | undefined {
	const begin = text.indexOf(DEFAULTS_BEGIN);
	const end = text.indexOf(DEFAULTS_END);
	if (begin === -1 || end < begin) return undefined;
	return `${text.slice(0, begin + DEFAULTS_BEGIN.length)}\n${table}\n${text.slice(end)}`;
}

// 表を埋め込む文書（repository rootからのpath）。他の文書も印を置けば、testが同じ表との一致を確かめる。
export const DEFAULTS_DOCS = [
	"README.md",
	"packages/cli/README.md",
	"SECURITY.md",
] as const;
