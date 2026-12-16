import {
	type AnalysisReport,
	INTERVENTION_KINDS,
	LOOP_KINDS,
} from "@harnessforce/semconv";
import { modelShares, type SessionUsage } from "./usage.js";

type Measured = {
	measurement: "measured" | "not_measured";
	[field: string]: number | string | null;
};

const median = (values: readonly number[]): number | null => {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

// 端末へ出す値は印字可能なASCIIだけにする。制御文字に加え、UTF-8の2バイト目が0x80-0x9Fになる文字は、
// 8bitのC1を解釈する端末でCSIなどとして働く。例: "a\u001b" → "a\\u{1b}"
const escapeForTerminal = (text: string) =>
	text.replace(
		/[^\x20-\x7e]/gu,
		(c) => `\\u{${(c.codePointAt(0) as number).toString(16)}}`,
	);

// JSONとしての値を変えずに、印字可能なASCIIと改行だけで書く。改行はspaceによる字下げだけに現れる。
export const asciiJson = (value: unknown, space?: number) =>
	JSON.stringify(value, null, space).replace(
		/[^\n\x20-\x7e]/g,
		(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);

const secondsText = (value: number | null) =>
	value === null ? "—" : `${value.toFixed(1)}s`;

// kindごとの合計。1つでも計測したsessionがあれば計測した値として合計し、無ければ「未計測」とする（0と区別する）。
function summarize(
	reports: readonly AnalysisReport[],
	group: "interventions" | "loops",
	kind: string,
	countField: string,
	medianField: string,
) {
	const values = reports
		.map((r) => (r[group] as unknown as Record<string, Measured>)[kind])
		.filter((v): v is Measured => v?.measurement === "measured");
	if (values.length === 0) return undefined;
	const total = values.reduce(
		(sum, v) => sum + ((v[countField] as number) ?? 0),
		0,
	);
	const medians = values
		.map((v) => v[medianField])
		.filter((m): m is number => typeof m === "number");
	return { total, median: median(medians), values };
}

// improvement-loop.md「Fidelity」: 未計測のカテゴリは「未計測」と表示し、0と区別する。本文は表示しない。
export function renderAnalysis(
	analyzed: readonly { report: AnalysisReport; usage: SessionUsage }[],
	header: {
		sessionCount: number;
		analyzerVersion: string;
		parserVersion: string;
	},
): string {
	const reports = analyzed.map((a) => a.report);
	const lines = [
		`Sessions analyzed: ${header.sessionCount} (analyzer ${header.analyzerVersion}, parser ${header.parserVersion})`,
		"Human interventions (count, median of per-session median wait time):",
	];
	for (const kind of INTERVENTION_KINDS) {
		const s = summarize(
			reports,
			"interventions",
			kind,
			"count",
			"wait_seconds_median",
		);
		lines.push(
			s === undefined
				? `  ${kind}: not measured`
				: `  ${kind}: ${s.total} time(s), ${secondsText(s.median)}`,
		);
	}
	lines.push(
		"Repeatable loops (count, interventions during them, median of median duration):",
	);
	for (const kind of LOOP_KINDS) {
		const s = summarize(
			reports,
			"loops",
			kind,
			"occurrences",
			"duration_seconds_median",
		);
		const interventions =
			s?.values.reduce(
				(sum, v) => sum + ((v.interventions as number) ?? 0),
				0,
			) ?? 0;
		lines.push(
			s === undefined
				? `  ${kind}: not measured`
				: `  ${kind}: ${s.total} time(s), ${interventions} intervention(s), ${secondsText(s.median)}`,
		);
	}
	const servers = new Map<
		string,
		{ calls: number | null; failures: number | null; configured: number }
	>();
	for (const report of reports)
		for (const s of report.mcp_servers) {
			const current = servers.get(s.server) ?? {
				calls: 0,
				failures: 0,
				configured: 0,
			};
			servers.set(s.server, {
				calls:
					current.calls === null || s.calls === null
						? null
						: current.calls + s.calls,
				failures:
					current.failures === null || s.failures === null
						? null
						: current.failures + s.failures,
				configured: current.configured + (s.configured ? 1 : 0),
			});
		}
	lines.push("MCP servers (calls, failures, sessions where configured):");
	if (servers.size === 0) lines.push("  none");
	for (const [server, s] of [...servers].sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	))
		lines.push(
			`  ${escapeForTerminal(server)}: ${s.calls === null ? "not measured" : `${s.calls} call(s)`}, ${s.failures === null ? "not measured" : `${s.failures} failure(s)`}, ${s.configured} session(s)`,
		);
	lines.push(...renderUsage(analyzed), ...renderToolStops(analyzed));
	return `${lines.join("\n")}\n`;
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

function modelLine(label: string, usages: readonly SessionUsage[]): string {
	const shares = modelShares(usages);
	const parts = shares && [
		...shares.main.map(
			(m) => `main ${escapeForTerminal(m.model)} ${percent(m.share)}`,
		),
		...shares.subagent.map(
			(m) => `subagent ${escapeForTerminal(m.model)} ${percent(m.share)}`,
		),
	];
	return `  ${label} (share of output_tokens): ${parts ? parts.join(", ") : "none"}`;
}

// improvement-loop.md「端末だけの値」: usage.kindごとのsessionの数と、modelごとのoutput_tokensの割合。
// Claude CodeとCodexのmodelは別のproviderのものであり、合わせた割合は使い分けを表さないため、agentごとに示す。
function renderUsage(
	analyzed: readonly { report: AnalysisReport; usage: SessionUsage }[],
): string[] {
	const lines = ["Usage (this device only; not sent):"];
	for (const kind of ["frequent_compaction", "low_cache_reuse"] as const)
		lines.push(
			`  ${kind}: ${analyzed.filter((a) => a.usage.kinds.includes(kind)).length} session`,
		);
	const usagesOf = (agent: AnalysisReport["agent"]) =>
		analyzed.filter((a) => a.report.agent === agent).map((a) => a.usage);
	lines.push(modelLine("model", usagesOf("claude_code")));
	const codex = usagesOf("codex");
	if (codex.length > 0) lines.push(modelLine("Codex model", codex));
	return lines;
}

const AGENT_LABELS = [
	{ agent: "claude_code", label: "Claude Code", failureLabel: "Claude Code" },
	{
		agent: "codex",
		label: "Codex",
		// Codexの記録は、web検索などの成否を持たない。
		failureLabel: "Codex (Only shell commands and file changes are measured)",
	},
] as const;

// nullのsessionは合計に含めず、その数を"not measured"として添える。すべてnullなら"not measured"だけを示す。
function countLines(
	label: string,
	sessions: readonly (readonly { name: string; count: number }[] | null)[],
): string[] {
	const measured = sessions.filter((s) => s !== null);
	if (measured.length === 0) return [`  ${label}: not measured`];
	const totals = new Map<string, { count: number; sessions: number }>();
	for (const { name, count } of measured.flat()) {
		const total = totals.get(name) ?? { count: 0, sessions: 0 };
		totals.set(name, {
			count: total.count + count,
			sessions: total.sessions + 1,
		});
	}
	const lines =
		totals.size === 0
			? [`  ${label}: none`]
			: [...totals]
					.sort(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1))
					.map(
						([name, total]) =>
							`  ${label} ${escapeForTerminal(name)}: ${total.count} time(s), ${total.sessions} session(s)`,
					);
	const notMeasured = sessions.length - measured.length;
	return notMeasured === 0
		? lines
		: [...lines, `  ${label} not measured: ${notMeasured} session(s)`];
}

// improvement-loop.md「止められた操作と失敗」: agentごとの、hookとtoolごとのsessionの数と合計の回数。
function renderToolStops(
	analyzed: readonly { report: AnalysisReport; usage: SessionUsage }[],
): string[] {
	const blocks: string[] = [];
	const failures: string[] = [];
	for (const { agent, label, failureLabel } of AGENT_LABELS) {
		const usages = analyzed
			.filter((a) => a.report.agent === agent)
			.map((a) => a.usage);
		if (usages.length === 0) continue;
		blocks.push(
			...countLines(
				label,
				usages.map(
					(u) =>
						u.hook_blocks?.map((b) => ({ name: b.hook, count: b.count })) ??
						null,
				),
			),
		);
		failures.push(
			...countLines(
				failureLabel,
				usages.map(
					(u) =>
						u.tool_failures?.map((f) => ({ name: f.tool, count: f.count })) ??
						null,
				),
			),
		);
	}
	if (blocks.length === 0) return [];
	return [
		"Tool calls stopped by hooks (this device only; not sent):",
		...blocks,
		"Failed tool calls (this device only; not sent):",
		...failures,
	];
}

// 端末のtimezoneのoffset付きのISO 8601（improvement-loop.md「文言と終了コード」の取得時刻）。
export function localIso(ms: number): string {
	const offsetMinutes = -new Date(ms).getTimezoneOffset();
	const sign = offsetMinutes >= 0 ? "+" : "-";
	const absolute = Math.abs(offsetMinutes);
	const pad = (n: number) => String(n).padStart(2, "0");
	const local = new Date(ms + offsetMinutes * 60_000)
		.toISOString()
		.slice(0, 19);
	return `${local}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}
