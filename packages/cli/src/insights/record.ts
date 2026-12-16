import { createHash } from "node:crypto";
import { readlink } from "node:fs/promises";
import {
	isAbsolute,
	join,
	normalize,
	parse,
	relative,
	resolve,
	sep,
} from "node:path";
import {
	canonicalJson,
	hashFileContent,
	hashValue,
} from "@harnessforce/agent-core/config/canonical";
import { hashInput } from "@harnessforce/agent-core/config/hash-input";
import { isObject } from "@harnessforce/agent-core/object";
import {
	INTERVENTION_KINDS,
	isToken,
	LOOP_KINDS,
	PROPOSAL_KINDS,
	REDACTION_RULES,
} from "@harnessforce/semconv";
import { type EvidenceSession, readAnalysisSessions } from "./analysis-file.js";
import {
	type ChangeType,
	changesHookScript,
	decideAttribution,
	type ProposalAgent,
	type ProposalComponent,
	type ProposalRecord,
	readProposals,
	writeProposals,
} from "./proposals.js";
import { ensureDir, type InsightsPaths, writeFileAtomic } from "./store.js";
import { USAGE_KINDS } from "./usage.js";

// improvement-loop.md「提案の記録」: 1 MiBを超える入力は拒否する。
export const MAX_RECORD_INPUT_BYTES = 1024 * 1024;

const SCOPES = ["user", "repository", "local", "managed"] as const;
const COMPONENT_SOURCES = ["managed", "user", "repository", "local", "plugin"];
// 「形式」の変更の種類とHarnessComponentの種類の対応。claude_mdはcomponentを持たない。
const COMPONENT_KINDS: Record<ChangeType, readonly string[]> = {
	permissions: ["permissions"],
	hook: ["hook"],
	skill: ["skill"],
	rule: ["rule"],
	agent: ["agent"],
	command: ["command"],
	loop_prompt: ["command", "skill"],
	mcp_config: ["mcp_server"],
	claude_md: [],
};
const CONTENT_KINDS = new Set(["rule", "skill", "agent", "command"]);
const VALUE_KINDS = new Set(["hook", "permissions", "mcp_server"]);
// 「形式」の対応表で適用の検出を「しない」変更の種類。
const UNDETECTED_CHANGES: ReadonlySet<ChangeType> = new Set(["claude_md"]);

export class RecordInputError extends Error {
	constructor(readonly field: string) {
		super(field);
	}
}

const invalid = (field: string): never => {
	throw new RecordInputError(field);
};

// 「作る条件」: 使い方の提案の変更の種類。端末だけの値のために、送る提案の件数の語彙を増やさない。
const USAGE_CHANGE_TYPES: ReadonlySet<ChangeType> = new Set([
	"claude_md",
	"rule",
	"skill",
	"agent",
	"command",
]);

// 「止められた操作と失敗の提案」: 停止の提案はhookの条件も変えられる。失敗の提案は指示だけを変える。
const TOOL_FAILURE_CHANGE_TYPES = USAGE_CHANGE_TYPES;
const HOOK_BLOCK_CHANGE_TYPES: ReadonlySet<ChangeType> = new Set([
	"hook",
	...USAGE_CHANGE_TYPES,
]);

// emailとphoneは検査しない。`git@github.com`や時刻が一致し、そのまま適用できる差分を拒否するためである。
const SECRET_RULES = REDACTION_RULES.filter(
	({ kind }) => kind !== "email" && kind !== "phone",
);
// patternはglobalで`lastIndex`を持つため、`test`ではなく、それを使わない`search`で調べる。
const hasSecret = (text: string) =>
	SECRET_RULES.some(({ pattern }) => text.search(pattern) >= 0);

// 「形式」のCodexの対応: Codexの構成の収集はagentとcommandを集めず、claude_mdはClaude CodeのCLAUDE.mdを書く。
// managedは複数のfileを重ねて決まり、そのまま適用できる差分を決められない。
const CODEX_SCOPES: ReadonlySet<string> = new Set(["user", "repository"]);
const CODEX_UNSUPPORTED_CHANGES: ReadonlySet<ChangeType> = new Set([
	"agent",
	"command",
	"claude_md",
]);

// 根拠のsessionはすべて同じagentに限り、そのagentを提案のagentとする。
function evidenceAgent(
	evidence: readonly string[],
	sessions: ReadonlyMap<string, EvidenceSession>,
): ProposalAgent {
	const agents = new Set(evidence.map((id) => sessions.get(id)?.agent));
	const [agent] = agents;
	if (agents.size !== 1 || agent === undefined)
		return invalid("evidence_agent_session_ids");
	return agent;
}

function validateForCodex(input: RecordInput): void {
	if (!CODEX_SCOPES.has(input.scope)) invalid("scope");
	if (CODEX_UNSUPPORTED_CHANGES.has(input.change_type)) invalid("change_type");
	// Codexのmodel_choiceは、subagentのmodelを指定する構成の置き場所が無いため作らない（「作る条件」）。
	if (input.category === "usage.kind=model_choice") invalid("category");
	// loop_promptはCodexではskillとして書く。
	if (input.change_type === "loop_prompt" && input.component?.kind !== "skill")
		invalid("component.kind");
}

const CATEGORY = new RegExp(
	`^(intervention\\.kind=(${INTERVENTION_KINDS.join("|")})|loop\\.kind=(${LOOP_KINDS.join("|")})|mcp_server=(.+)|usage\\.kind=(${USAGE_KINDS.join("|")})|hook_block=(.+)|tool_failure=(.+))$`,
);

// 変更の種類を限るcategory。他のcategoryはすべての種類を許す。
const CATEGORY_CHANGE_TYPES: Record<string, ReadonlySet<ChangeType>> = {
	"usage.kind": USAGE_CHANGE_TYPES,
	hook_block: HOOK_BLOCK_CHANGE_TYPES,
	tool_failure: TOOL_FAILURE_CHANGE_TYPES,
};

const splitCategory = (category: string): [name: string, value: string] => {
	const separator = category.indexOf("=");
	return [category.slice(0, separator), category.slice(separator + 1)];
};
const isToolStopCategory = (category: string) =>
	["hook_block", "tool_failure"].includes(splitCategory(category)[0]);

// 「提案の記録」: 根拠のいずれかのsessionで数えたhookとtoolに限る。hookの停止を数えられないCodexのsessionは、どのhookも持たない。
function validateToolStop(
	input: RecordInput,
	sessions: ReadonlyMap<string, EvidenceSession>,
): void {
	const [name, value] = splitCategory(input.category);
	const namesOf = (session: EvidenceSession | undefined) =>
		(name === "hook_block" ? session?.blockedHooks : session?.failedTools) ??
		[];
	if (
		isToolStopCategory(input.category) &&
		!input.evidence_agent_session_ids.some((id) =>
			namesOf(sessions.get(id)).includes(value),
		)
	)
		invalid("category");
}

// Linuxが1つのpathで辿るlinkの上限。循環するlinkを打ち切る。
const MAX_LINKS = 40;

// OSが実際に書く先のpath。`..`はlinkを解いた後の親を指し、先のfileが無いlinkも辿るため、`resolve`と`realpath`では求まらない。
async function resolveLinks(given: string): Promise<string> {
	// Windowsは、linkを解く前に`..`を字面で畳み、`/`も区切りとして読む。
	const path = process.platform === "win32" ? normalize(given) : given;
	const { root } = parse(path);
	let current = root;
	let links = 0;
	const rest = path.slice(root.length).split(sep);
	while (rest.length > 0) {
		const next = resolve(current, rest.shift() ?? "");
		const target = await readlink(next).catch(() => undefined);
		if (target === undefined) {
			current = next;
			continue;
		}
		links += 1;
		if (links > MAX_LINKS) return invalid("path");
		const targetRoot = parse(target).root;
		if (targetRoot !== "") current = targetRoot;
		rest.unshift(...target.slice(targetRoot.length).split(sep));
	}
	return current;
}

const isInside = (dir: string, path: string) => {
	const rest = relative(dir, path);
	return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

// 「提案の記録」: pluginが配るhookは更新で上書きされるため、記録の基点の`plugins/`の下を書く停止の提案を拒否する。
async function validateHookBlockPath(
	input: RecordInput,
	configDir: string,
): Promise<void> {
	if (splitCategory(input.category)[0] !== "hook_block") return;
	const plugins = resolve(configDir, "plugins");
	if (
		isInside(plugins, resolve(input.path)) ||
		isInside(await resolveLinks(plugins), await resolveLinks(input.path))
	)
		invalid("path");
}

function parseCategory(value: unknown): string {
	if (typeof value !== "string") return invalid("category");
	const match = CATEGORY.exec(value);
	if (!match) return invalid("category");
	// 識別子、hook、tool名。固定語彙の値ではないため、形だけを確かめる。
	const identifier = match[4] ?? match[6] ?? match[7];
	if (identifier !== undefined && !isToken(identifier))
		return invalid("category");
	return value;
}

const oneOf = <T extends string>(
	values: readonly T[],
	value: unknown,
	field: string,
): T =>
	typeof value === "string" && (values as readonly string[]).includes(value)
		? (value as T)
		: invalid(field);

const absolutePath = (value: unknown, field: string): string =>
	typeof value === "string" && isAbsolute(value) ? value : invalid(field);

function parseComponent(
	value: unknown,
	category: string,
	changeType: ChangeType,
): ProposalComponent | null {
	if (value === undefined) {
		// MCP serverを削除するmcp_config、claude_md、止められた操作のhookのscriptの変更だけがcomponentを持たない。
		return changeType === "mcp_config" ||
			changeType === "claude_md" ||
			changesHookScript({ category, change_type: changeType, component: null })
			? null
			: invalid("component");
	}
	if (!isObject(value)) return invalid("component");
	const kind = oneOf(COMPONENT_KINDS[changeType], value.kind, "component.kind");
	const source = oneOf(COMPONENT_SOURCES, value.source, "component.source");
	const { id } = value;
	if (typeof id !== "string" || !isToken(id)) return invalid("component.id");
	return { kind, source, id };
}

type RecordInput = Omit<
	ProposalRecord,
	| "agent"
	| "proposal_id"
	| "recorded_at"
	| "attribution"
	| "attributed_agent_session_id"
	| "applied_detected_at"
	| "followup_output_at"
> & { body: string };

const sha256 = (text: string) =>
	createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

// 「提案の記録」: 期待する内容のhashはconfig snapshotのcomponentのhashと同じ式で求める。
function expectedHash(
	input: Record<string, unknown>,
	component: ProposalComponent | null,
): string {
	const usesValue = component !== null && VALUE_KINDS.has(component.kind);
	if (usesValue) {
		if (!("value" in input)) return invalid("value");
		return hashValue(hashInput(component.kind, input.value));
	}
	if (typeof input.content !== "string") return invalid("content");
	return hashFileContent(Buffer.from(input.content, "utf8"));
}

function parseRecordInput(text: string): RecordInput {
	let input: unknown;
	try {
		input = JSON.parse(text);
	} catch {
		return invalid("input");
	}
	if (!isObject(input)) return invalid("input");
	const category = parseCategory(input.category);
	const changeType = oneOf(PROPOSAL_KINDS, input.change_type, "change_type");
	const allowedChanges = CATEGORY_CHANGE_TYPES[splitCategory(category)[0]];
	if (allowedChanges !== undefined && !allowedChanges.has(changeType))
		return invalid("change_type");
	const scope = oneOf(SCOPES, input.scope, "scope");
	const path = absolutePath(input.path, "path");
	const needsRoot = scope === "repository" || scope === "local";
	if (!needsRoot && input.project_root !== undefined)
		return invalid("project_root");
	const projectRoot = needsRoot
		? absolutePath(input.project_root, "project_root")
		: null;
	const component = parseComponent(input.component, category, changeType);
	if (
		component !== null &&
		CONTENT_KINDS.has(component.kind) &&
		typeof input.content !== "string"
	)
		return invalid("content");
	const hash = expectedHash(input, component);
	const evidence = input.evidence_agent_session_ids;
	if (
		!Array.isArray(evidence) ||
		evidence.length === 0 ||
		!evidence.every((id) => typeof id === "string" && isToken(id))
	)
		return invalid("evidence_agent_session_ids");
	if (typeof input.body !== "string" || input.body.trim() === "")
		return invalid("body");
	// 記録できない提案は表示しないため、端末の画面と`proposals/`に秘密を残さない。
	if (isToolStopCategory(category) && hasSecret(input.body))
		return invalid("body");
	return {
		category,
		change_type: changeType,
		scope,
		path,
		project_root: projectRoot,
		component,
		expected_hash: hash,
		detects_applied:
			(component !== null && !UNDETECTED_CHANGES.has(changeType)) ||
			changesHookScript({ category, change_type: changeType, component }),
		evidence_agent_session_ids: [...new Set(evidence as string[])],
		body: input.body,
	};
}

// 「提案の記録」: category、change_type、path、expected_hashの4つの鍵の正規化したJSONのhash。
const proposalIdOf = (input: {
	category: string;
	change_type: string;
	path: string;
	expected_hash: string;
}) =>
	sha256(
		canonicalJson({
			category: input.category,
			change_type: input.change_type,
			path: input.path,
			expected_hash: input.expected_hash,
		}),
	);

export type RecordResult = {
	proposal_id: string;
	created: boolean;
	attributed_agent_session_id: string | null;
};

export class RecordWriteError extends Error {}

// 同じproposal_idが既にあれば本文だけを置き換え、帰属と検出の記録は変えない。
export async function recordProposal(
	text: string,
	paths: InsightsPaths,
	// Claude Codeの記録の基点（`recordBase`）。
	configDir: string,
	now: () => number,
): Promise<RecordResult> {
	const input = parseRecordInput(text);
	await validateHookBlockPath(input, configDir);
	const sessions = await readAnalysisSessions(paths.analysis);
	const agent = evidenceAgent(input.evidence_agent_session_ids, sessions);
	if (agent === "codex") validateForCodex(input);
	validateToolStop(input, sessions);
	const proposals = await readProposals(paths.proposals);
	const proposalId = proposalIdOf(input);
	const existing = proposals.find((p) => p.proposal_id === proposalId);
	const { body, ...fields } = input;
	const record: ProposalRecord =
		existing ??
		(() => {
			const decided = decideAttribution(
				input.evidence_agent_session_ids,
				sessions,
			);
			return {
				...fields,
				agent,
				proposal_id: proposalId,
				recorded_at: new Date(now()).toISOString(),
				attribution: decided.attribution,
				attributed_agent_session_id: decided.sessionId,
				applied_detected_at: null,
				followup_output_at: null,
			};
		})();
	try {
		await ensureDir(paths.proposalBodies);
		await writeFileAtomic(join(paths.proposalBodies, `${proposalId}.md`), body);
		if (!existing)
			await writeProposals(paths.proposals, [...proposals, record]);
	} catch {
		throw new RecordWriteError();
	}
	return {
		proposal_id: proposalId,
		created: !existing,
		attributed_agent_session_id: record.attributed_agent_session_id,
	};
}
