import { unexpectedArgument } from "../help.js";
import { type CollectDeps, collectOnce } from "./collect.js";
import { hasMarker } from "./marker.js";
import { type SetupDeps, setupCodex } from "./setup.js";
import { type WatchDeps, watch } from "./watch.js";

export type CollectArgs =
	{ kind: "once"; postCommit: boolean } | { kind: "watch" } | { kind: "setup" };

export function parseCollectArgs(
	args: readonly string[],
): CollectArgs | { error: string } {
	const [first, second, extra] = args;
	if (first === undefined) return { kind: "once", postCommit: false };
	if (first === "setup") {
		if (second === undefined) return { error: 'missing the agent: "codex"' };
		if (second !== "codex") return { error: unexpectedArgument(second) };
		if (extra !== undefined) return { error: unexpectedArgument(extra) };
		return { kind: "setup" };
	}
	if (second !== undefined) return { error: unexpectedArgument(second) };
	if (first === "--watch") return { kind: "watch" };
	if (first === "--post-commit") return { kind: "once", postCommit: true };
	return { error: unexpectedArgument(first) };
}

export type CollectCommandDeps = CollectDeps &
	Omit<SetupDeps, "stdout" | "stderr"> &
	Pick<WatchDeps, "pid" | "isAlive"> & { stdout: (text: string) => void };

/**
 * `harnessforce collect`: Codexのcloudの経路（cli-collection.md「Codexのcloud」）。印の無い端末では何もせずに0で終わり、
 * 手元のCodexが同じ`AGENTS.md`を読んで実行しても送らない。agentとtaskを止めないため、送れなくても0で終わる。
 */
export async function collectCommand(
	args: CollectArgs,
	deps: CollectCommandDeps,
): Promise<number> {
	if (args.kind === "setup") return setupCodex(deps);
	if (!hasMarker(deps.homeDir)) return 0;
	const once = () =>
		collectOnce(
			{ postCommit: args.kind === "once" && args.postCommit },
			deps,
		).catch(() => "failed" as const);
	if (args.kind === "watch")
		return watch({
			homeDir: deps.homeDir,
			pid: deps.pid,
			isAlive: deps.isAlive,
			sleep: deps.sleep,
			collect: once,
		});
	await once();
	return 0;
}
