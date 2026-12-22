import {
	type SessionContextLevel,
	sessionContext,
} from "@harnessforce/agent-core/session-context";
import { PRESETS, type PresetName } from "../config/presets.js";
import type { AssignedRepository } from "../import/read-api.js";
import {
	type CollectionLimits,
	limitLines,
} from "../shared/collection-limits.js";
import type { ContentSettings } from "../shared/login-settings.js";
import { CONTENT_READERS } from "../shared/messages.js";
import { printable } from "../shared/terminal.js";

// client-collection-control.md「setupが聞くこと」: 構成ごとに有効になるもの、出るもの、出ないものを1つの画面に並べ、
// 既定の選択肢を置かない。setupは`harnessforce login --connect-only`が出すこの画面をそのまま示し、対話できる端末の
// `harnessforce login`は同じ画面で聞く。

export type ProjectChoice = {
	id: string;
	key: string;
	repositories: string[];
};

/** 許可の一覧から、送るProjectの候補。keyの順に並べる。keyかidを持たない割り当ては候補にしない。 */
export function projectsOf(
	repositories: readonly AssignedRepository[],
): ProjectChoice[] {
	const projects = new Map<string, ProjectChoice>();
	for (const { repository, projectId, projectKey } of repositories) {
		if (projectId === undefined || projectKey === undefined) continue;
		const project = projects.get(projectId) ?? {
			id: projectId,
			key: projectKey,
			repositories: [],
		};
		if (!project.repositories.includes(repository))
			project.repositories.push(repository);
		projects.set(projectId, project);
	}
	return [...projects.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// 例のsession IDで組み立てた、SessionStartが注入する大きさ。送信の状態の1行は端末で変わるため含めない。
const SAMPLE_SESSION_ID = "00000000-0000-0000-0000-000000000000";
const contextKb = (level: SessionContextLevel) => {
	const context =
		sessionContext(SAMPLE_SESSION_ID, level).hookSpecificOutput
			?.additionalContext ?? "";
	return (Buffer.byteLength(context) / 1000).toFixed(1);
};

const repositoriesPhrase = (project: ProjectChoice) => {
	const count = project.repositories.length;
	return `${project.repositories.map(printable).join(", ")}: ${count} ${count === 1 ? "repository" : "repositories"}`;
};

function sourceLine(projects: readonly ProjectChoice[]): string {
	const [only] = projects;
	if (projects.length === 0) return "There is no Project to send from yet.";
	if (projects.length === 1 && only)
		return `From Project ${printable(only.key)} (${repositoriesPhrase(only)}),`;
	return "From the Projects you choose next,";
}

export type ScreenInput = {
	projects: readonly ProjectChoice[];
	content: ContentSettings;
	// 組織が配った構成。選択肢をこの1つと「今は送らない」に絞る。
	managedPreset?: PresetName | undefined;
	// 端末で見つかったagentとOSに当てはまる、止められないものと欠けるもの。
	limits?: CollectionLimits;
	// 今の`config.json`。構成によらない選択は、値のある端末では構成を選んでも変わらないため、その値で示す。
	device?: Readonly<Record<string, unknown>>;
};

const KEPT = " (kept from this machine's choice)";

// 構成を選んだ後の、構成によらない選択の値。値のある端末ではその値のまま、無ければ構成が最初に展開する値になる。
function firstChoiceLines(
	name: PresetName,
	device: Readonly<Record<string, unknown>>,
): string[] {
	const choiceOf = (key: "require_link" | "plugin_auto_update") => {
		const current = device[key];
		return typeof current === "boolean"
			? { value: current, suffix: KEPT }
			: { value: PRESETS[name].firstChoice[key], suffix: "" };
	};
	const link = choiceOf("require_link");
	const plugin = choiceOf("plugin_auto_update");
	return [
		`               ${
			link.value
				? "Nothing is sent from a repository until you run `harnessforce link` in it"
				: "Sends from those repositories without `harnessforce link`"
		}${link.suffix}.`,
		`               ${
			plugin.value
				? "The plugin updates automatically unless you pin its version"
				: "The plugin stays on the installed version until you turn updates on"
		}${plugin.suffix}.`,
	];
}

// catch-layers.md「Weekly limit」: 利用枠は個人の契約で、仕事以外の使用量も含むため、送ることと止め方を画面で示す。
const usageLimitsLines = (device: Readonly<Record<string, unknown>>) =>
	device.send_usage_limits === undefined || device.send_usage_limits === true
		? [
				"Either preset also sends how much of your Claude Code and Codex usage limits you have used,",
				"including use outside work, and when each limit resets. To read them from Claude Code, login",
				"wraps your status line; what it shows stays the same. `--usage-limits off` leaves them out.",
			]
		: [
				"This machine does not send the usage limits. `--usage-limits on` sends them.",
			];

/** 構成の画面。最後の行は答え方。 */
export function presetScreen({
	projects,
	content,
	managedPreset,
	limits,
	device = {},
}: ScreenInput): string {
	const isContentStored =
		content.isPromptsStored || content.isModelAndToolsStored;
	const contentReaders = isContentStored
		? `${CONTENT_READERS[content.visibility]} for ${content.retentionDays} days`
		: "This Workspace does not store content yet, so none is kept until an admin turns it on";
	const team = PRESETS.team.values.session_context;
	const metadata = PRESETS.metadata.values.session_context;
	const options: Record<PresetName, string[]> = {
		metadata: [
			`  1) metadata  ${sourceLine(projects)} send sessions, tokens, cost, tool names and counts,`,
			"               the structure of the configuration, and skill usage counts.",
			"               Content (prompts, responses, tool input and output) is not sent.",
			"               Work on an Issue is linked to it as a Session",
			`               (about ${contextKb(metadata)} KB of guidance is added at session start).`,
			...firstChoiceLines("metadata", device),
		],
		team: [
			managedPreset === "team"
				? "  2) team      Sessions, tokens, cost, tool names and counts, the configuration structure, skill usage counts, plus content and recordings of the verification browser."
				: "  2) team      All of metadata, plus content and recordings of the verification browser.",
			`               ${contentReaders}.`,
			"               Imports past sessions (without content), and turns on the MCP server",
			`               tools that look up Issues and Sessions, and the full guidance (about ${contextKb(team)} KB).`,
			"               Issues are linked the same way as metadata.",
			...firstChoiceLines("team", device),
		],
	};
	const offered = managedPreset === undefined ? PRESET_ORDER : [managedPreset];
	return [
		"Choose what this machine sends to Harnessforce.",
		...(managedPreset === undefined
			? []
			: [`Your organization allows only ${managedPreset} on this machine.`]),
		"",
		...offered.flatMap((name) => options[name]),
		"  0) Not now: nothing is sent",
		"",
		...usageLimitsLines(device),
		"",
		...(limits === undefined ? [] : [...limitLines(limits), ""]),
		...(offered.includes("team") ? [...MCP_CONNECTION_LINES, ""] : []),
		"Later, `harnessforce config` can change whether the plugin updates and whether only the",
		"repositories you link are sent, and stop sending the configuration structure and usage summaries.",
	].join("\n");
}

// session-scope.md「MCP serverへの接続」: MCP serverを有効にする構成は、repositoryによらず接続する。
const MCP_CONNECTION_LINES = [
	"Choosing team also sends, from this machine:",
	"  - The connection to the MCP server. It connects when the agent starts, in any repository",
	"    (the name of the repository is not sent)",
];

const PRESET_ORDER: readonly PresetName[] = ["metadata", "team"];
const NUMBERS: Record<PresetName, string> = { metadata: "1", team: "2" };

export const presetQuestion = (managedPreset?: PresetName) =>
	managedPreset === undefined
		? "Choose 1, 2 or 0: "
		: `Choose ${NUMBERS[managedPreset]} or 0: `;

// 「0」は構成を選ばない。答えになっていない、または組織が配った構成と違えばundefined。
export function presetOfAnswer(
	answer: string,
	managedPreset?: PresetName,
): PresetName | "not_now" | undefined {
	const trimmed = answer.trim().toLowerCase();
	if (trimmed === "0") return "not_now";
	const chosen = PRESET_ORDER.find(
		(name) => trimmed === NUMBERS[name] || trimmed === name,
	);
	if (managedPreset !== undefined && chosen !== managedPreset) return undefined;
	return chosen;
}

const projectLines = (projects: readonly ProjectChoice[]) => [
	"Send the repositories of which Projects? Answer with the Project keys, separated by commas.",
	...projects.map(
		(project) => `  ${printable(project.key)}  ${repositoriesPhrase(project)}`,
	),
];

export const projectsQuestion = (projects: readonly ProjectChoice[]) =>
	[...projectLines(projects), "Projects: "].join("\n");

/** `--connect-only`が画面の後に示す、2回目の質問。Projectが1つ以下なら空。setupが`--projects`の値を聞くのに使う。 */
export const projectsChoiceLines = (projects: readonly ProjectChoice[]) =>
	projects.length < 2 ? [] : ["", ...projectLines(projects)];

/** `WEB,API`のようなProjectのkeyの一覧を、候補のidへ引く。知らないkeyがあれば、そのkeyを返す。 */
export function projectIdsOf(
	projects: readonly ProjectChoice[],
	answer: string,
): { kind: "ok"; ids: string[] } | { kind: "unknown"; keys: string[] } {
	const keys = [
		...new Set(
			answer
				.split(",")
				.map((key) => key.trim())
				.filter((key) => key !== ""),
		),
	];
	const unknown = keys.filter(
		(key) => !projects.some((project) => project.key === key),
	);
	if (keys.length === 0 || unknown.length > 0)
		return { kind: "unknown", keys: unknown };
	return {
		kind: "ok",
		ids: projects
			.filter((project) => keys.includes(project.key))
			.map((project) => project.id),
	};
}
