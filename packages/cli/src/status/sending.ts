import { readManagedEnv } from "@harnessforce/agent-core/managed";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import {
	AGENTS,
	type Agent,
	type DeviceChoices,
	parseDeviceChoices,
} from "../allow/choices.js";
import type { Decision } from "../allow/decide.js";
import type { AllowDeps } from "../allow/engine.js";
import { explain } from "../allow/messages.js";
import { identifyRepository } from "../allow/state.js";
import { readUserKey } from "../allow/user-key.js";
import {
	type DeviceSettings,
	readDeviceSettings,
} from "../config/device-settings.js";
import { PRESETS, presetStatus } from "../config/presets.js";
import {
	configDirOf,
	scopedDeviceSettings,
	sendContentOf,
} from "../config/scopes.js";
import {
	type ClaudeCodeContent,
	claudeCodeContent,
	hasWorkspaceKey,
} from "../config/send-content.js";
import { resolveCliDestinations } from "../destinations.js";
import { forwardPortOf } from "../forward/config.js";
import { foundAgents } from "../login/choices.js";
import { userSettingsPath } from "../shared/settings.js";
import { printable } from "../shared/terminal.js";

// client-collection-control.md「端末で何が出るかの表示」: 実行したdirectoryから、この端末のagentが何を、どこへ、なぜ送るか。
// 送るかはhookとhelperと同じ判定から読み、この表示のための別の判定を持たない。

export type Sends = {
	// session registrationと作業位置。
	hooks: boolean;
	config_snapshot: boolean;
	// Claude Codeだけが送る。
	usage_summary: boolean;
	// logs、metrics、traces。
	telemetry: boolean;
	content: boolean;
};

export const AGENT_LABELS: Record<Agent, string> = {
	claude_code: "Claude Code",
	codex: "Codex",
};

type Destination = {
	workspace: string;
	origin: string | undefined;
};

type AgentSending = {
	sends: Sends;
	// 送る場合は選択、送らない場合は止めた理由。
	reason: string;
	nextCommand: string | undefined;
	// hookと、logs、metrics、tracesの送り先。Workspace用のkeyの端末のCodexだけが2つに分かれうる。
	hooksTo: Destination | undefined;
	telemetryTo: Destination | undefined;
	// 利用者用のkeyで送るのに、このcommandがkeychainを読めない。
	isKeyUnreadable: boolean;
};

export type SendingDeps = AllowDeps & {
	managedDir: string;
	cwd: string;
	defaultUrl: string;
};

const NOTHING: Sends = {
	hooks: false,
	config_snapshot: false,
	usage_summary: false,
	telemetry: false,
	content: false,
};

// Codexの`[otel]`が転送口を向いていない端末（転送口の前のloginの後、移行が済んでいない）では、userの`config.toml`の`[otel]`が
// Harnessforceへ直接送り、repositoryで止まらない（client-collection-control.md「Codex」）。転送口の番号を記録した端末だけ、
// 転送口がsessionごとに止めるため、Claude Codeと同じ判定で示す。止めていないものを止めたと示さない。
const REPOSITORY_INDEPENDENT: ReadonlySet<Decision["result"]> = new Set([
	"not_logged_in",
	"client_unsupported",
	"no_preset",
	"agent_not_selected",
]);

const joined = (items: readonly string[]): string =>
	items.length < 3
		? items.join(" and ")
		: `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;

const onOff = (value: boolean) => (value ? "on" : "off");

const stopped = (reason: string, nextCommand?: string): AgentSending => ({
	sends: NOTHING,
	reason,
	nextCommand,
	hooksTo: undefined,
	telemetryTo: undefined,
	isKeyUnreadable: false,
});

const joinedReasons = (reasons: readonly (string | undefined)[]): string => {
	const given = reasons.filter((reason) => reason !== undefined);
	return given.length === 2 ? given.join(", and ") : joined(given);
};

// Workspace用のkeyで送るClaude Code。配った組織が送信を決め、端末の選択のうち本文の`off`だけが効く。
async function workspaceKeySending(
	deps: SendingDeps,
	isContentChosen: boolean,
	to: Destination,
): Promise<AgentSending> {
	const { isSent, decidedBy } = await claudeCodeContent(
		deps,
		isContentChosen,
		"workspace",
	);
	const contentReason = {
		managed: `managed settings turn content ${onOff(isSent)}`,
		choice: "send-content is off on this machine",
		settings: isSent
			? "the Claude Code settings on this machine turn content on"
			: "no setting turns content on",
	}[decidedBy];
	return {
		sends: {
			hooks: true,
			config_snapshot: true,
			usage_summary: true,
			telemetry: true,
			content: isSent,
		},
		reason: `managed settings ship a Workspace key, and ${contentReason}`,
		nextCommand: undefined,
		hooksTo: to,
		telemetryTo: to,
		isKeyUnreadable: false,
	};
}

// 送る理由: 選んだ構成と、構成と違う値を決めたもの。
function chosenReason(
	device: DeviceSettings,
	{ omitConfigAndUsage }: DeviceChoices,
	{ isSent, decidedBy }: ClaudeCodeContent,
): string {
	const preset = device.kind === "ok" ? presetStatus(device.value) : null;
	const contentReason = () => {
		if (decidedBy === "managed")
			return `managed settings turn content ${onOff(isSent)}`;
		if (isSent !== (sendContentOf(device) === true))
			return `the settings of its config directory turn content ${onOff(isSent)}`;
		return preset !== null &&
			PRESETS[preset.name].values.send_content === isSent
			? undefined
			: `send-content is ${onOff(isSent)} on this machine`;
	};
	return joinedReasons([
		preset === null
			? "this machine sends as it did before presets"
			: `preset ${preset.name} is chosen`,
		contentReason(),
		omitConfigAndUsage ? "omit-config-and-usage is on" : undefined,
	]);
}

// 利用者用のkeyで送るagent。判定が送ると決めても、keyが無い、または送信先が違えば送らない。
async function userKeySending(
	deps: SendingDeps,
	agent: Agent,
	device: DeviceSettings,
	decision: Decision,
): Promise<AgentSending> {
	const settings = scopedDeviceSettings(
		device,
		configDirOf(agent, deps.env, deps.homeDir),
	);
	if (settings.kind === "unreadable")
		return stopped(
			"the device settings, `~/.harnessforce/config.json`, cannot be read",
		);
	const choices = parseDeviceChoices(settings);
	const isSent = decision.result === "send";
	const isTelemetrySent =
		isSent ||
		(agent === "codex" &&
			forwardPortOf(device) === undefined &&
			!REPOSITORY_INDEPENDENT.has(decision.result));
	if (!isTelemetrySent) {
		const { reason, nextCommand } = explain(decision);
		return stopped(
			decision.result === "not_logged_in" && !choices.hasPreset
				? `${reason}, and no preset is chosen`
				: reason,
			nextCommand,
		);
	}
	const { ingestEndpoint, workspaceId: latestWorkspaceId } =
		await resolveCliDestinations(
			deps.env,
			userSettingsPath(deps.env, deps.homeDir),
			deps.defaultUrl,
			deps.homeDir,
		);
	// 転送口を通らないCodexは、判定によらず直近にloginしたWorkspaceへ送る。
	const workspaceId = printable(
		decision.workspaceId ?? latestWorkspaceId ?? "unknown",
	);
	const key = isSent
		? await readUserKey(
				{ HARNESSFORCE_ENDPOINT: ingestEndpoint },
				deps.keychain,
				decision.workspaceId ?? "",
			)
		: undefined;
	if (key?.kind === "missing")
		return stopped(
			`the OS keychain has no key for Workspace ${workspaceId}`,
			"harnessforce login",
		);
	if (key?.kind === "withheld")
		return stopped(
			"the destination differs from the one saved by `harnessforce login`",
			"harnessforce login",
		);
	const isContentChosen = sendContentOf(settings) === true;
	// managed settingsはClaude Codeのもので、Codexは端末の選択だけに従う。
	const content =
		agent === "claude_code"
			? await claudeCodeContent(deps, isContentChosen, "user")
			: { isSent: isContentChosen, decidedBy: "choice" as const };
	const to: Destination = {
		workspace: `Workspace ${workspaceId}`,
		origin: parseAllowedUrl(ingestEndpoint)?.origin,
	};
	const sendsConfigAndUsage = isSent && !choices.omitConfigAndUsage;
	return {
		sends: {
			hooks: isSent,
			config_snapshot: sendsConfigAndUsage,
			usage_summary: sendsConfigAndUsage && agent === "claude_code",
			telemetry: true,
			content: content.isSent,
		},
		reason: isSent
			? chosenReason(device, choices, content)
			: "its telemetry does not go through the local forwarder, so it is not stopped per repository",
		nextCommand: isSent ? undefined : "harnessforce login",
		hooksTo: isSent ? to : undefined,
		telemetryTo: to,
		isKeyUnreadable: key?.kind === "failed",
	};
}

/** この端末の、agentごとの送信。decisionOfは、hookとhelperが使う判定（写しを取得するかは呼び出し側が決める）。 */
export async function readSending(
	deps: SendingDeps,
	decisionOf: (agent: Agent) => Promise<Decision>,
): Promise<Record<Agent, AgentSending>> {
	const device = await readDeviceSettings(deps.homeDir);
	const byUserKey = async (agent: Agent) =>
		userKeySending(deps, agent, device, await decisionOf(agent));
	if (!(await hasWorkspaceKey(deps.managedDir)))
		return {
			claude_code: await byUserKey("claude_code"),
			codex: await byUserKey("codex"),
		};
	const { HARNESSFORCE_ENDPOINT: endpoint } = await readManagedEnv(
		deps.managedDir,
		["HARNESSFORCE_ENDPOINT"],
	);
	const to: Destination = {
		workspace: "the Workspace of the managed key",
		origin: parseAllowedUrl(endpoint)?.origin,
	};
	const claudeSettings = scopedDeviceSettings(
		device,
		configDirOf("claude_code", deps.env, deps.homeDir),
	);
	const codex = await byUserKey("codex");
	const isCodexFound = (await foundAgents(deps.env, deps.homeDir)).includes(
		"codex",
	);
	return {
		claude_code: await workspaceKeySending(
			deps,
			sendContentOf(claudeSettings) === true,
			to,
		),
		// Codexのhookは、Workspace用のkeyがあればそれで送り、端末の選択を当てない。テレメトリは転送口が利用者用のkeyで送る。
		codex: isCodexFound
			? {
					...codex,
					sends: { ...codex.sends, hooks: true, config_snapshot: true },
					reason: "managed settings ship a Workspace key",
					nextCommand: undefined,
					hooksTo: to,
				}
			: codex,
	};
}

const toText = ({ workspace, origin }: Destination): string =>
	`${workspace}${origin === undefined ? "" : ` at ${origin}`}`;

const isSame = (a: Destination, b: Destination) =>
	a.workspace === b.workspace && a.origin === b.origin;

function destinationText({ hooksTo, telemetryTo }: AgentSending): string {
	if (hooksTo && telemetryTo && !isSame(hooksTo, telemetryTo))
		return `to ${toText(hooksTo)}, with logs, metrics and traces to ${toText(telemetryTo)}`;
	const to = hooksTo ?? telemetryTo;
	return to === undefined ? "" : `to ${toText(to)}`;
}

const reasonText = ({ reason, nextCommand }: AgentSending) =>
	`(${reason}${nextCommand ? `; run \`${nextCommand}\`` : ""})`;

const sendsAnything = ({ sends }: AgentSending) =>
	sends.hooks || sends.telemetry;

// `send`か`sends`の後に続く文。例: "nothing (…)"、"session registration, …, to Workspace ws1 at https://… (…)"。
function bodyText(sending: AgentSending): string {
	const { sends } = sending;
	if (!sendsAnything(sending)) return `nothing ${reasonText(sending)}`;
	const kinds = [
		...(sends.hooks ? ["session registration", "work locations"] : []),
		...(sends.config_snapshot ? ["config snapshot"] : []),
		...(sends.usage_summary ? ["usage summary (Claude Code only)"] : []),
		...(sends.telemetry ? ["logs, metrics and traces"] : []),
	];
	const content = sends.content
		? "with prompts, responses, and tool input and output (only the categories the Workspace stores)"
		: "without prompts, responses, or tool input and output";
	return `${joined(kinds)}, ${content}, ${destinationText(sending)} ${reasonText(sending)}`;
}

/** `harnessforce status`の、何を、どこへ、なぜ送るかの1行。 */
export function sendingLine(
	sending: Record<Agent, AgentSending>,
	repository: string | undefined,
): string {
	const { claude_code: claude, codex } = sending;
	// 利用の要約はClaude Codeだけが送る。それだけの違いでは、2つのagentを分けて書かない。
	const isShared =
		bodyText(claude) ===
		bodyText({
			...codex,
			sends: { ...codex.sends, usage_summary: claude.sends.usage_summary },
		});
	const clauses = isShared
		? sendsAnything(claude)
			? `Claude Code and Codex send ${bodyText(claude)}`
			: bodyText(claude)
		: AGENTS.map(
				(agent) => `${AGENT_LABELS[agent]} sends ${bodyText(sending[agent])}`,
			).join("; ");
	const withKeychain = AGENTS.filter((agent) => sending[agent].isKeyUnreadable);
	// keychainを読めないprocessは送らない。このcommandが読めなくてもagentは読めることがあるため、その場合に送るものも示す。
	const unreadable =
		withKeychain.length === 0
			? ""
			: AGENTS.some(
						(agent) =>
							sendsAnything(sending[agent]) && !sending[agent].isKeyUnreadable,
					)
				? `${joined(withKeychain.map((agent) => AGENT_LABELS[agent]))} cannot send with the user key while the OS keychain that holds it cannot be read. An agent that can read it: `
				: "nothing while the OS keychain that holds the key cannot be read. An agent that can read it: ";
	return `Sent from here${repository === undefined ? "" : ` (${printable(repository)})`}: ${unreadable}${clauses}`;
}

export const readSendingLine = async (
	deps: SendingDeps,
	decisionOf: (agent: Agent) => Promise<Decision>,
): Promise<string> =>
	sendingLine(
		await readSending(deps, decisionOf),
		(await identifyRepository(deps.cwd, deps.git)).repository,
	);
