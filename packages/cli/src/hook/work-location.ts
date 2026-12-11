import { isAbsolute } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import {
	codexLocationStatePath,
	hasPendingWork,
	type LocationEvent,
	observedDirectories,
	recordObservedWork,
	sendAllWork,
} from "@harnessforce/agent-core/work-location";
import { isToken } from "@harnessforce/semconv";
import { deliverWork } from "../allow/deliver.js";
import { reapplyHeldSilently } from "../allow/engine.js";
import { isSendingBlocked } from "../client-update.js";
import {
	allowDepsOf,
	MAX_INPUT_BYTES,
	resolveWorkspaceDestination,
	type SessionStartDeps,
} from "./session-start.js";

type Input = {
	sessionId: string;
	cwd: string;
	fields: Record<string, unknown>;
};

function parseInput(raw: string): Input | undefined {
	let fields: unknown;
	try {
		fields = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!isObject(fields)) return undefined;
	const { session_id: sessionId, cwd } = fields;
	// 空のcwdで`git -C ""`を呼ぶと現在のdirectoryが対象になるため、絶対pathだけを受け付ける。
	if (
		typeof sessionId !== "string" ||
		!isToken(sessionId) ||
		typeof cwd !== "string" ||
		!isAbsolute(cwd)
	)
		return undefined;
	return { sessionId, cwd, fields };
}

const report = (deps: SessionStartDeps, detail: string) =>
	deps.stderr(`harnessforce: session location ${detail}\n`);

async function observe(
	event: LocationEvent,
	input: Input,
	deps: SessionStartDeps,
): Promise<void> {
	const statePath = await codexLocationStatePath(
		deps.hookTmpDir,
		input.sessionId,
	);
	const directories = observedDirectories(
		"codex",
		event,
		input.fields,
		input.cwd,
	);
	const state = statePath
		? await recordObservedWork(statePath, directories, deps, {
				includeAllTrees: event === "stop",
			})
		: undefined;
	if (event !== "stop") return;
	if (await isSendingBlocked(deps)) return;
	// turnの終わりごとに、保留に判定を当て直し、`send`になったものを送る。送らないと決めたsessionの`Stop`も、作業位置を記録できない
	// 端末の`Stop`もここを通る。
	await reapplyHeldSilently(allowDepsOf(deps));
	if (!statePath || !state || !hasPendingWork(state)) return;
	const item = { agent: "codex", sessionId: input.sessionId } as const;
	// Workspace用のkeyの端末には判定を当てず、記録したすべての作業をそのWorkspaceへ送る（session-scope.md M21）。
	const workspace = await resolveWorkspaceDestination({
		...deps,
		stderr: () => {},
	});
	if (workspace) {
		if (!workspace.destination) return;
		const sent = await sendAllWork(
			statePath,
			state,
			item,
			workspace.destination,
			deps.fetch,
		);
		if (sent.kind === "sent" && sent.outcome.kind !== "accepted")
			report(
				deps,
				`failed (${sent.outcome.kind === "unauthorized" ? "unauthorized" : sent.outcome.reason})`,
			);
		return;
	}
	const delivered = await deliverWork(allowDepsOf(deps), item, statePath);
	if (delivered.kind !== "delivered") return;
	if (delivered.isUnauthorized) report(deps, "failed (unauthorized)");
	else if (delivered.failed[0] !== undefined)
		report(deps, `failed (${delivered.failed[0]})`);
}

/**
 * correlation.md「Codexのhook」「sessionの作業位置」。Codexの`PostToolUse`と`Stop`のhookが起動する。どの失敗でもsessionを
 * 止めず、常にexit 0で終える。`Stop`はstdoutにJSONを期待するため、空のobjectだけを書く。
 */
export async function workLocationHook(
	event: "post-tool-use" | "stop",
	deps: SessionStartDeps,
): Promise<number> {
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	const input = parseInput(raw);
	if (input)
		await observe(event, input, deps).catch((error) =>
			report(
				deps,
				`failed (${error instanceof Error ? error.name : "unknown"})`,
			),
		);
	if (event === "stop") deps.stdout("{}\n");
	return 0;
}
