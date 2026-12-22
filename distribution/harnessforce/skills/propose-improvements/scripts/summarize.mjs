import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, open, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
// ../../packages/agent-core/src/client-update.ts
const UPDATE_COMMANDS = {
	cli: "npm install -g @harnessforce/cli@latest",
	"claude-code-plugin": "claude plugin update harnessforce@harnessforce-agent"
};
const MAJOR_MINOR_PATCH = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\r?\n?$/;
const versionParts = (version) => MAJOR_MINOR_PATCH.exec(version)?.slice(1).map(Number);
/**
* client-updates.md「pluginが必要とするCLIの版」: 導入済みのCLIが必要な版より古いときの1行。出力が読めなければ判定しない。
* 送信の可否はserverの判定だけで決まるため、この1行は送信を止めない。
*/
function cliBelowRequiredLine(versionOutput, required) {
	const installed = versionParts(versionOutput);
	const needed = versionParts(required);
	if (!installed || !needed) return void 0;
	const differing = installed.findIndex((part, i) => part !== needed[i]);
	if (differing < 0 || (installed[differing] ?? 0) > (needed[differing] ?? 0)) return void 0;
	return `Harnessforce plugin needs CLI ${required} or later, but CLI ${installed.join(".")} is installed. Update it: \`${UPDATE_COMMANDS.cli}\``;
}
// ../../packages/agent-core/src/process/lookup.ts
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const NPM_SHIM_MAX_BYTES = 65536;
const SHEBANG_MAX_BYTES = 256;
const CMD_UNSAFE = /["%!\r\n]/;
const NPM_SHIM_PROG_LINE = "SET \"_prog=%dp0%\\node.exe\"";
const NPM_SHIM_LAUNCH_LINE = /"%_prog%"[ \t]+"%dp0%\\([^"]+)"[ \t]+%\*$/;
const pathFor = (platform) => platform === "win32" ? win32 : posix;
const isBatch = (file) => /\.(cmd|bat)$/i.test(file);
function envValue(env, name, platform) {
	if (platform !== "win32") return env[name];
	const upper = name.toUpperCase();
	const key = Object.keys(env).find((k) => k.toUpperCase() === upper);
	return key === void 0 ? void 0 : env[key];
}
async function readBytes(path, length) {
	try {
		const handle = await open(path, "r");
		try {
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await handle.read(buffer, 0, length, 0);
			return buffer.subarray(0, bytesRead);
		} finally {
			await handle.close();
		}
	} catch {
		return;
	}
}
const defaultFs = {
	isFile: async (path) => {
		try {
			return (await stat(path)).isFile();
		} catch {
			return false;
		}
	},
	isExecutable: async (path) => {
		try {
			await access(path, constants.X_OK);
			return true;
		} catch {
			return false;
		}
	},
	exists: async (path) => {
		try {
			await stat(path);
			return true;
		} catch {
			return false;
		}
	},
	readSmallText: async (path, maxBytes) => {
		const bytes = await readBytes(path, maxBytes + 1);
		return bytes === void 0 || bytes.length > maxBytes ? void 0 : bytes.toString("utf8");
	},
	readHead: async (path, maxBytes) => (await readBytes(path, maxBytes))?.toString("utf8")
};
async function excludedDirectories(context) {
	const path = pathFor(context.platform);
	const fs = context.fs ?? defaultFs;
	const key = (dir) => {
		const resolved = path.resolve(dir);
		return context.platform === "win32" ? resolved.toLowerCase() : resolved;
	};
	const exact = new Set(context.bases.map(key));
	const roots = [];
	for (const base of context.bases) {
		let dir = path.resolve(base);
		for (;;) {
			if (await fs.exists(path.join(dir, ".git"))) {
				roots.push(key(dir));
				break;
			}
			const parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	return (dir) => {
		const candidate = key(dir);
		if (exact.has(candidate)) return true;
		return roots.some((root) => {
			const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
			return candidate === root || candidate.startsWith(prefix);
		});
	};
}
function candidateNames(name, context) {
	if (context.platform !== "win32") return [name];
	const extensions = (envValue(context.env, "PATHEXT", "win32") ?? DEFAULT_PATHEXT).split(";").filter(Boolean);
	const extension = win32.extname(name).toLowerCase();
	if (extension && extensions.some((e) => e.toLowerCase() === extension)) return [name];
	return extensions.map((e) => `${name}${e}`);
}
async function isRunnable(file, context) {
	const fs = context.fs ?? defaultFs;
	if (!await fs.isFile(file)) return false;
	return context.platform === "win32" || fs.isExecutable(file);
}
async function findIn(name, context, excluded) {
	const path = pathFor(context.platform);
	const dirs = (envValue(context.env, "PATH", context.platform) ?? "").split(path.delimiter).filter((dir) => dir !== "" && path.isAbsolute(dir) && !excluded(dir));
	for (const dir of dirs) for (const candidate of candidateNames(name, context)) {
		const file = path.join(dir, candidate);
		if (await isRunnable(file, context)) return file;
	}
}
async function findCommand(name, context) {
	return findIn(name, context, await excludedDirectories(context));
}
async function npmShimScript(file, fs) {
	if (!/\.cmd$/i.test(file)) return void 0;
	const text = await fs.readSmallText(file, NPM_SHIM_MAX_BYTES);
	if (text === void 0) return void 0;
	const lines = text.split(/\r?\n/);
	if (!lines.some((line) => line.trim() === NPM_SHIM_PROG_LINE)) return void 0;
	const launches = lines.flatMap((line) => {
		const match = NPM_SHIM_LAUNCH_LINE.exec(line);
		return match?.[1] === void 0 ? [] : [match[1]];
	});
	const [script] = launches;
	if (launches.length !== 1 || script === void 0 || CMD_UNSAFE.test(script)) return void 0;
	return win32.join(win32.dirname(file), script);
}
async function isEnvNodeScript(file, fs) {
	const head = await fs.readHead(file, SHEBANG_MAX_BYTES);
	const end = head?.indexOf("\n") ?? -1;
	if (head === void 0 || end < 0) return false;
	const line = head.slice(0, end).replace(/\r$/, "");
	if (!line.startsWith("#!")) return false;
	const words = line.slice(2).split(/[ \t]+/).filter(Boolean);
	const [interpreter, program] = words;
	return words.length === 2 && interpreter !== void 0 && posix.isAbsolute(interpreter) && posix.basename(interpreter) === "env" && program === "node";
}
async function nodeScriptFor(file, context) {
	const fs = context.fs ?? defaultFs;
	if (context.platform === "win32") return npmShimScript(file, fs);
	return await isEnvNodeScript(file, fs) ? file : void 0;
}
function cmdExe(context, excluded) {
	const usable = (file) => win32.isAbsolute(file) && !excluded(win32.dirname(file));
	const comSpec = envValue(context.env, "ComSpec", "win32");
	if (comSpec !== void 0 && usable(comSpec)) return comSpec;
	const systemRoot = envValue(context.env, "SystemRoot", "win32");
	if (systemRoot === void 0 || !win32.isAbsolute(systemRoot)) return void 0;
	if (excluded(systemRoot)) return void 0;
	const file = win32.join(systemRoot, "System32", "cmd.exe");
	return usable(file) ? file : void 0;
}
async function commandLineFor(file, args, context, { quoteArgs = true } = {}) {
	const script = await nodeScriptFor(file, context);
	if (script !== void 0) return {
		file: context.execPath ?? process.execPath,
		args: [script, ...args],
		verbatim: false
	};
	if (context.platform !== "win32" || !isBatch(file)) return {
		file,
		args: [...args],
		verbatim: false
	};
	if ([file, ...args].some((word) => CMD_UNSAFE.test(word))) return void 0;
	const shell = cmdExe(context, await excludedDirectories(context));
	if (shell === void 0) return void 0;
	return {
		file: shell,
		args: [
			"/d",
			"/s",
			"/c",
			`"${quoteArgs ? [file, ...args].map((word) => `"${word}"`).join(" ") : [`"${file}"`, ...args].join(" ")}"`
		],
		verbatim: true
	};
}
// src/required-cli-version.ts
const REQUIRED_CLI_VERSION = "0.18.0";
// src/insights-summary.mjs
const USAGE = "Usage: /harnessforce:insights [--all] [--no-send]";
const HF_MISSING = "`harnessforce` was not found. Install the CLI with `/harnessforce:setup`";
const ALLOWED_FLAGS = /* @__PURE__ */ new Set(["--all", "--no-send"]);
const AGENTS = {
	claude_code: "Claude Code",
	codex: "Codex"
};
const MINIMUM_SESSIONS = 10;
const INTERVENTION_MIN_SESSIONS = 3;
const INTERVENTION_MIN_COUNT = 10;
const LOOP_MIN_OCCURRENCES = 3;
const MCP_MIN_CONFIGURED_SESSIONS = 10;
const MAX_EVIDENCE = 20;
const USAGE_MIN_SESSIONS = 3;
const STOP_MIN_SESSIONS = 3;
const STOP_MIN_COUNT = 10;
const MODEL_CHOICE_MIN_SESSIONS = 10;
const MODEL_CHOICE_MIN_SHARE = .9;
const SESSION_USAGE_KINDS = ["frequent_compaction", "low_cache_reuse"];
const IMPROVES_BY = {
	"intervention.kind": "decrease",
	"loop.kind": "decrease",
	mcp_server: "decrease",
	"usage.kind=frequent_compaction": "decrease",
	"usage.kind=low_cache_reuse": "increase",
	hook_block: "decrease",
	tool_failure: "decrease"
};
const INTERVENTION_KINDS = [
	"approval",
	"continue",
	"ci_relay",
	"review_relay",
	"answer",
	"other"
];
const LOOP_KINDS = [
	"issue_to_pr",
	"ci_fix",
	"review_response",
	"test_fix",
	"lint_fix",
	"dependency_update"
];
const median = (values) => {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const secondsText = (value) => value === null ? "—" : `${value.toFixed(1)}s`;
const newestFirst = (a, b) => a.session.started_at < b.session.started_at ? 1 : a.session.started_at > b.session.started_at ? -1 : a.session.agent_session_id.localeCompare(b.session.agent_session_id);
function measure(sessions, pick, countField, medianField) {
	const measured = sessions.map((session) => ({
		session,
		value: pick(session.report)
	})).filter(({ value }) => value?.measurement === "measured");
	if (measured.length === 0) return void 0;
	const hits = measured.filter(({ value }) => value[countField] > 0);
	return {
		total: measured.reduce((sum, { value }) => sum + value[countField], 0),
		median: median(measured.map(({ value }) => value[medianField]).filter((m) => typeof m === "number")),
		hits: hits.map(({ session, value }) => ({
			session,
			count: value[countField]
		})),
		measured
	};
}
function mcpServers(sessions) {
	const byServer = /* @__PURE__ */ new Map();
	for (const session of sessions) for (const element of session.report.mcp_servers ?? []) {
		const entries = byServer.get(element.server) ?? [];
		entries.push({
			session,
			element
		});
		byServer.set(element.server, entries);
	}
	return [...byServer.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([server, entries]) => {
		const configured = entries.filter(({ element }) => element.configured);
		const sum = (field, measurement) => {
			const measured = entries.filter(({ element }) => element[measurement] === "measured");
			return measured.length === 0 ? void 0 : measured.reduce((total, { element }) => total + element[field], 0);
		};
		return {
			server,
			configured,
			calls: sum("calls", "measurement"),
			failures: sum("failures", "failures_measurement")
		};
	});
}
function evidenceLines(hits, unit) {
	const sorted = [...hits].sort(newestFirst);
	const lines = ["    Evidence sessions (newest first):"];
	for (const { session, count } of sorted.slice(0, MAX_EVIDENCE)) lines.push(`      ${session.agent_session_id} ${session.started_at} ${session.repository ?? "-"} sendable=${session.sendable} ${count}${unit} ${session.transcript_path}`);
	if (sorted.length > MAX_EVIDENCE) lines.push(`      and ${sorted.length - MAX_EVIDENCE} more`);
	return lines;
}
const missing = (parts) => parts.filter(([amount]) => amount > 0).map(([amount, unit]) => `${amount}${unit}`).join(", ");
const percent = (share) => `${(share * 100).toFixed(1)}%`;
function modelShares(sessions) {
	const counted = sessions.filter((s) => s.usage && s.usage.models !== null && s.usage.subagent_models !== null);
	const totals = (field) => {
		const byModel = /* @__PURE__ */ new Map();
		for (const s of counted) for (const m of s.usage[field]) byModel.set(m.model, (byModel.get(m.model) ?? 0) + m.output_tokens);
		return byModel;
	};
	const main = totals("models");
	const subagent = totals("subagent_models");
	const denominator = [...main.values(), ...subagent.values()].reduce((total, v) => total + v, 0);
	if (denominator === 0) return null;
	const shares = (byModel) => [...byModel].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([model, tokens]) => ({
		model,
		share: tokens / denominator
	}));
	return {
		main: shares(main),
		subagent: shares(subagent)
	};
}
const sharesText = (shares) => shares === null ? "none" : [...shares.main.map((m) => `main ${m.model} ${percent(m.share)}`), ...shares.subagent.map((m) => `subagent ${m.model} ${percent(m.share)}`)].join(", ");
function topMainModel(sessions) {
	const byModel = /* @__PURE__ */ new Map();
	for (const s of sessions) for (const m of s.usage.models) byModel.set(m.model, (byModel.get(m.model) ?? 0) + m.output_tokens);
	const total = [...byModel.values()].reduce((sum, v) => sum + v, 0);
	const [model, tokens] = [...byModel].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0] ?? [void 0, 0];
	return model === void 0 || total === 0 ? void 0 : {
		model,
		tokens,
		share: tokens / total
	};
}
const valueText = (value) => value === null ? "no value" : typeof value === "number" ? String(Number(value.toFixed(3))) : sharesText(value);
function improvesBy(category) {
	return IMPROVES_BY[category] ?? IMPROVES_BY[category.split("=")[0]];
}
function renderFollowups(followups) {
	if (!Array.isArray(followups) || followups.length === 0) return [];
	const lines = ["Before and after the previous suggestion (Before/after difference (does not show causation). The starting point is the time the application was detected):"];
	for (const f of followups) {
		lines.push(`- ${f.category} (${f.change_type} ${f.path}) starting point ${f.origin}`, `    Before ${f.before.from} to ${f.before.to}: ${f.before.sessions} session(s), ${valueText(f.before.value)}`, `    After ${f.after.from} to ${f.after.to}: ${f.after.sessions} session(s), ${valueText(f.after.value)}`);
		if (f.no_comparison_data) lines.push("    No comparison data");
		if (f.before_outside_range) lines.push("    Part of the earlier period is outside the analysis range");
		const direction = improvesBy(f.category);
		const isImproved = direction === "decrease" ? f.after.value < f.before.value : f.after.value > f.before.value;
		if (direction !== void 0 && !f.no_comparison_data && !isImproved) lines.push("    Did not move in the improving direction. Use this as the basis when making a suggestion for the same target");
	}
	lines.push("");
	return lines;
}
function usageTargets(sessions, agent) {
	const lines = [];
	const withUsage = sessions.filter((s) => s.usage);
	for (const kind of SESSION_USAGE_KINDS) {
		const category = `usage.kind=${kind}`;
		if (withUsage.length === 0) {
			lines.push(`- ${category}: not measured, so no suggestion is made`);
			continue;
		}
		const hits = withUsage.filter((s) => s.usage.kinds.includes(kind));
		if (hits.length < USAGE_MIN_SESSIONS) {
			lines.push(`- ${category}: Not enough data: needs at least ${USAGE_MIN_SESSIONS} matching sessions (${USAGE_MIN_SESSIONS - hits.length} more session(s) needed)`);
			continue;
		}
		lines.push(`- ${category}: a suggestion can be made (${hits.length} session(s))`, ...evidenceLines(hits.map((session) => ({
			session,
			count: kind !== "frequent_compaction" ? Number(session.usage.cache_reuse_ratio.toFixed(3)) : agent === "codex" ? session.usage.compactions : session.usage.compactions_auto
		})), kind !== "frequent_compaction" ? " (cache reuse ratio)" : agent === "codex" ? " compaction(s)" : " auto-compaction(s)"));
	}
	if (agent === "codex") return lines;
	const category = "usage.kind=model_choice";
	const withModels = withUsage.filter((s) => Array.isArray(s.usage.models) && s.usage.models.length > 0);
	if (withUsage.length === 0) {
		lines.push(`- ${category}: not measured, so no suggestion is made`);
		return lines;
	}
	if (withModels.length < MODEL_CHOICE_MIN_SESSIONS) {
		lines.push(`- ${category}: Not enough data: needs at least ${MODEL_CHOICE_MIN_SESSIONS} sessions with models (${MODEL_CHOICE_MIN_SESSIONS - withModels.length} more session(s) needed)`);
		return lines;
	}
	const top = topMainModel(withModels);
	if (top === void 0 || top.share < MODEL_CHOICE_MIN_SHARE) {
		lines.push(`- ${category}: not suggested: no single model accounts for ${MODEL_CHOICE_MIN_SHARE * 100}% or more of the main output_tokens${top ? ` (largest: ${top.model} ${percent(top.share)})` : ""}`);
		return lines;
	}
	lines.push(`- ${category}: a suggestion can be made (${withModels.length} session(s), ${top.model} ${percent(top.share)})`, ...evidenceLines(withModels.map((session) => ({
		session,
		count: session.usage.models.find((m) => m.model === top.model)?.output_tokens ?? 0
	})), ` output_tokens (${top.model})`));
	return lines;
}
const TOOL_STOPS = [{
	category: "hook_block",
	field: "hook_blocks",
	nameField: "hook",
	heading: () => "Tool calls stopped by hooks (this device only; not sent):"
}, {
	category: "tool_failure",
	field: "tool_failures",
	nameField: "tool",
	heading: (agent) => `Failed tool calls (this device only; not sent${agent === "codex" ? "; Only shell commands and file changes are measured" : ""}):`
}];
function toolStops(sessions, { field, nameField }) {
	const measured = sessions.filter((s) => Array.isArray(s.usage?.[field]));
	const byName = /* @__PURE__ */ new Map();
	for (const session of measured) for (const item of session.usage[field]) {
		const hits = byName.get(item[nameField]) ?? [];
		hits.push({
			session,
			count: item.count
		});
		byName.set(item[nameField], hits);
	}
	return {
		isMeasured: measured.length > 0,
		notMeasured: sessions.length - measured.length,
		totals: [...byName].map(([name, hits]) => ({
			name,
			hits,
			total: hits.reduce((sum, { count }) => sum + count, 0)
		})).sort((a, b) => b.total - a.total || (a.name < b.name ? -1 : 1))
	};
}
function renderToolStops(sessions, agent) {
	return TOOL_STOPS.flatMap((kind) => {
		const { isMeasured, notMeasured, totals } = toolStops(sessions, kind);
		const lines = [kind.heading(agent)];
		if (!isMeasured) return [...lines, "  not measured"];
		if (totals.length === 0) lines.push("  none");
		for (const { name, hits, total } of totals) lines.push(`  ${name}: ${total} time(s), ${hits.length} session(s)`);
		if (notMeasured > 0) lines.push(`  not measured: ${notMeasured} session(s)`);
		return lines;
	});
}
function toolStopTargets(sessions) {
	return TOOL_STOPS.flatMap((kind) => {
		const { isMeasured, totals } = toolStops(sessions, kind);
		if (!isMeasured) return [`- ${kind.category}: not measured, so no suggestion is made`];
		return (totals.length > 0 ? totals.map((t) => ({
			...t,
			label: `${kind.category}=${t.name}`
		})) : [{
			label: kind.category,
			hits: [],
			total: 0
		}]).flatMap(({ label, hits, total }) => {
			const lacking = missing([[STOP_MIN_SESSIONS - hits.length, " session(s)"], [STOP_MIN_COUNT - total, " time(s)"]]);
			return lacking ? [`- ${label}: Not enough data: needs at least ${STOP_MIN_SESSIONS} sessions and at least ${STOP_MIN_COUNT} times in total (${lacking} more needed)`] : [`- ${label}: a suggestion can be made (${hits.length} session(s), ${total} time(s))`, ...evidenceLines(hits, " time(s)")];
		});
	});
}
function render(output, agent) {
	const sessions = output.sessions.filter((s) => (s.agent ?? "claude_code") === agent);
	const lines = [
		`Sessions analyzed: ${output.session_count} (analyzer ${output.analyzer_version}, parser ${output.parser_version})`,
		"",
		"Human interventions (count, sessions with interventions, median wait time):"
	];
	const interventions = INTERVENTION_KINDS.map((kind) => ({
		kind,
		result: measure(sessions, (r) => r.interventions?.[kind], "count", "wait_seconds_median")
	}));
	for (const { kind, result } of interventions) lines.push(result === void 0 ? `  ${kind}: not measured` : `  ${kind}: ${result.total} time(s), ${result.hits.length} session(s), ${secondsText(result.median)}`);
	lines.push("", "Repeatable loops (count, interventions during them, median duration):");
	const loops = LOOP_KINDS.map((kind) => ({
		kind,
		result: measure(sessions, (r) => r.loops?.[kind], "occurrences", "duration_seconds_median")
	}));
	for (const { kind, result } of loops) {
		if (result === void 0) {
			lines.push(`  ${kind}: not measured`);
			continue;
		}
		const count = result.measured.reduce((sum, { value }) => sum + value.interventions, 0);
		lines.push(`  ${kind}: ${result.total} time(s), ${count} intervention(s), ${secondsText(result.median)}`);
	}
	lines.push("", "MCP servers (sessions where configured, calls, failures):");
	const servers = mcpServers(sessions);
	if (servers.length === 0) lines.push("  (no MCP servers in the records)");
	for (const s of servers) lines.push(`  ${s.server}: configured in ${s.configured.length} session(s), ${s.calls === void 0 ? "calls: not measured" : `${s.calls} call(s)`}, ${s.failures === void 0 ? "failures: not measured" : `${s.failures} failure(s)`}`);
	const withUsage = sessions.filter((s) => s.usage);
	lines.push("", "Usage (matching sessions):");
	for (const kind of SESSION_USAGE_KINDS) lines.push(withUsage.length === 0 ? `  ${kind}: not measured` : `  ${kind}: ${withUsage.filter((s) => s.usage.kinds.includes(kind)).length} session(s)`);
	lines.push(`  model (share of output_tokens): ${sharesText(modelShares(withUsage))}`);
	lines.push("", ...renderToolStops(sessions, agent));
	lines.push("", ...renderFollowups(output.followups));
	if (output.sufficient?.[agent] !== true) {
		lines.push(`Not enough data, so no suggestions are made: ${sessions.length} ${AGENTS[agent]} session(s) analyzed. Suggestions need at least ${MINIMUM_SESSIONS} (${MINIMUM_SESSIONS - sessions.length} more needed)`);
		return lines;
	}
	lines.push("Targets for suggestions:");
	for (const { kind, result } of interventions) {
		const category = `intervention.kind=${kind}`;
		if (result === void 0) {
			lines.push(`- ${category}: not measured, so no suggestion is made`);
			continue;
		}
		const lacking = missing([[INTERVENTION_MIN_SESSIONS - result.hits.length, " session(s)"], [INTERVENTION_MIN_COUNT - result.total, " time(s)"]]);
		if (lacking) {
			lines.push(`- ${category}: Not enough data: needs at least ${INTERVENTION_MIN_SESSIONS} sessions and at least ${INTERVENTION_MIN_COUNT} times in total (${lacking} more needed)`);
			continue;
		}
		lines.push(`- ${category}: a suggestion can be made (${result.hits.length} session(s), ${result.total} time(s))`, ...evidenceLines(result.hits, " time(s)"));
	}
	for (const { kind, result } of loops) {
		const category = `loop.kind=${kind}`;
		if (result === void 0) {
			lines.push(`- ${category}: not measured, so no suggestion is made`);
			continue;
		}
		if (result.total < LOOP_MIN_OCCURRENCES) {
			lines.push(`- ${category}: Not enough data: needs at least ${LOOP_MIN_OCCURRENCES} times in total (${LOOP_MIN_OCCURRENCES - result.total} more needed)`);
			continue;
		}
		lines.push(`- ${category}: a suggestion can be made (${result.total} time(s) in total)`, ...evidenceLines(result.hits, " time(s)"));
	}
	for (const s of servers.filter((server) => server.server !== "unlisted")) {
		const category = `mcp_server=${s.server}`;
		if (s.calls === void 0 && s.failures === void 0) {
			lines.push(`- ${category}: not measured, so no suggestion is made`);
			continue;
		}
		if (s.configured.length < MCP_MIN_CONFIGURED_SESSIONS) {
			lines.push(`- ${category}: Not enough data: needs at least ${MCP_MIN_CONFIGURED_SESSIONS} sessions where it was configured (${MCP_MIN_CONFIGURED_SESSIONS - s.configured.length} more needed)`);
			continue;
		}
		lines.push(`- ${category}: a suggestion can be made (configured in ${s.configured.length} session(s))`, ...evidenceLines(s.configured.map(({ session, element }) => ({
			session,
			count: element.calls ?? 0
		})), " call(s)"));
	}
	lines.push(...usageTargets(sessions, agent), ...toolStopTargets(sessions));
	return lines;
}
async function harnessforceCommand(args) {
	const context = {
		platform: process.platform,
		env: process.env,
		bases: [process.cwd()]
	};
	const file = await findCommand("harnessforce", context);
	return file === void 0 ? void 0 : commandLineFor(file, args, context);
}
function parseArgs(args) {
	const flags = [];
	let agent = "claude_code";
	for (let i = 0; i < args.length; i += 1) if (args[i] === "--agent") {
		agent = args[i + 1];
		i += 1;
	} else if (ALLOWED_FLAGS.has(args[i])) flags.push(args[i]);
	else return void 0;
	return Object.hasOwn(AGENTS, agent ?? "") ? {
		agent,
		flags
	} : void 0;
}
async function run(args) {
	const parsed = parseArgs(args);
	if (parsed === void 0) {
		process.stderr.write(`${USAGE}\n`);
		return 2;
	}
	const { agent, flags } = parsed;
	const version = await harnessforceCommand(["--version"]);
	if (version && true) {
		const result = spawnSync(version.file, version.args, {
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			encoding: "utf8",
			windowsVerbatimArguments: version.verbatim
		});
		const line = result.status === 0 ? cliBelowRequiredLine(result.stdout, REQUIRED_CLI_VERSION) : void 0;
		if (line !== void 0) {
			process.stderr.write(`${line}\n`);
			return 1;
		}
	}
	const command = await harnessforceCommand([
		"insights",
		"--json",
		"--agent",
		agent,
		...new Set(flags)
	]);
	const hf = command ? spawnSync(command.file, command.args, {
		stdio: [
			"ignore",
			"pipe",
			"inherit"
		],
		encoding: "utf8",
		maxBuffer: 268435456,
		windowsVerbatimArguments: command.verbatim
	}) : void 0;
	if (!hf || hf.error?.code === "ENOENT") {
		process.stderr.write(`${HF_MISSING}\n`);
		return 1;
	}
	const code = hf.status ?? 1;
	let output;
	try {
		output = JSON.parse(hf.stdout);
	} catch {
		return code;
	}
	process.stdout.write(`${render(output, agent).join("\n")}\n`);
	return code;
}
process.exitCode = await run(process.argv.slice(2));
export {};
