import { isAbsolute } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import {
	codexLocationStatePath,
	type LocationEvent,
	locationsToSend,
	observedDirectories,
	recordDecidedRepositories,
	recordObservedPairs,
	sendLocations,
	undecidedRepositories,
} from "@harnessforce/agent-core/work-location";
import { isToken } from "@harnessforce/semconv";
import { allowedLocations, reapplyHeldSilently } from "../allow/engine.js";
import { isSendingBlocked } from "../client-update.js";
import {
	allowDepsOf,
	forgetUnauthorized,
	MAX_INPUT_BYTES,
	resolveDestination,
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
	// turnの終わりごとに、保留に判定を当て直す。送らないと決めたsessionの`Stop`も、作業位置を記録できない端末の`Stop`もここを通る。
	if (event === "stop") await reapplyHeldSilently(allowDepsOf(deps));
	const statePath = await codexLocationStatePath(
		deps.hookTmpDir,
		input.sessionId,
	);
	if (!statePath) return;
	const directories = observedDirectories(
		"codex",
		event,
		input.fields,
		input.cwd,
	);
	const state = await recordObservedPairs(statePath, directories, deps);
	if (event !== "stop") return;
	// 送る組が無いturnでは、keychainの読み出しを伴う送信先の解決をしない。
	if (!locationsToSend(state)) return;
	if (await isSendingBlocked(deps)) return;
	// 送信先が無い理由は、SessionStartのhookが警告する。
	const { destination, workspaceId } = await resolveDestination(
		{ ...deps, stderr: () => {} },
		{ sessionId: input.sessionId },
	);
	if (!destination) return;
	// 利用者用のkeyで送る端末は、開始時に許可したsessionの、許可したrepositoryの分だけ送る。
	const undecided =
		workspaceId === undefined ? [] : undecidedRepositories(state);
	const decided =
		workspaceId === undefined || undecided.length === 0
			? state
			: await recordDecidedRepositories(
					statePath,
					state,
					undecided,
					new Set(
						await allowedLocations(
							allowDepsOf(deps),
							{ agent: "codex", sessionId: input.sessionId, workspaceId },
							undecided,
						),
					),
				);
	const sent = await sendLocations(
		statePath,
		decided,
		{ agent: "codex", sessionId: input.sessionId },
		destination,
		deps.fetch,
	);
	if (sent.kind === "sent")
		await forgetUnauthorized(deps, sent.outcome, workspaceId);
	if (sent.kind !== "sent" || sent.outcome.kind === "accepted") return;
	report(
		deps,
		`failed (${sent.outcome.kind === "unauthorized" ? "unauthorized" : sent.outcome.reason})`,
	);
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
