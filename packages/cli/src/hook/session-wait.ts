import { isAbsolute } from "node:path";
import { postItems } from "@harnessforce/agent-core/ingest";
import { isObject } from "@harnessforce/agent-core/object";
import { recordWaits } from "@harnessforce/agent-core/session-wait";
import { codexStateFiles } from "@harnessforce/agent-core/work-location";
import { isToken } from "@harnessforce/semconv";
import { isSendingBlocked } from "../client-update.js";
import { hasMark, putMark } from "./codex-registration-state.js";
import {
	forgetUnauthorized,
	MAX_INPUT_BYTES,
	resolveDestination,
	type SessionStartDeps,
} from "./session-start.js";

// Codexは`SessionEnd`のhookを同期で最長3秒で打ち切るため、送信を短くする。
const SESSION_END_SEND_TIMEOUT_MS = 1500;

type Input = {
	sessionId: string;
	event: unknown;
	toolName: unknown;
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
	if (
		typeof sessionId !== "string" ||
		!isToken(sessionId) ||
		typeof cwd !== "string" ||
		!isAbsolute(cwd)
	)
		return undefined;
	return {
		sessionId,
		event: fields.hook_event_name,
		toolName: fields.tool_name,
	};
}

async function send(input: Input, deps: SessionStartDeps): Promise<void> {
	const file = await codexStateFiles(deps.hookTmpDir, input.sessionId);
	if (!file) return;
	const waits = await recordWaits(input.event, {
		agent: "codex",
		sessionId: input.sessionId,
		toolName: input.toolName,
		markOf: (kind) => file(`wait-${kind}`),
		now: deps.now(),
	});
	if (waits.length === 0) return;
	// 401を受けたsessionの印は、登録のものと同じである。
	const unauthorized = file("unauthorized");
	if ((await hasMark(unauthorized)) || (await isSendingBlocked(deps))) return;
	// 開始時の判定の記録だけを読む。送信先が無い理由は、SessionStartのhookが警告する。
	const { destination, workspaceId } = await resolveDestination(
		{ ...deps, stderr: () => {} },
		{ sessionId: input.sessionId },
	);
	if (!destination) return;
	const outcome = await postItems(
		destination,
		"v1/sessions/waits",
		waits,
		deps.fetch,
		input.event === "SessionEnd" ? SESSION_END_SEND_TIMEOUT_MS : undefined,
	);
	if (outcome.kind === "failed")
		deps.stderr(`harnessforce: session wait failed (${outcome.reason})\n`);
	if (outcome.kind === "unauthorized") {
		deps.stderr("harnessforce: session wait failed (unauthorized)\n");
		await putMark(unauthorized).catch(() => {});
		await forgetUnauthorized(deps, outcome, workspaceId);
	}
}

/**
 * correlation.md「agentの待ち」。Codexの`PermissionRequest`、`PostToolUse`、`UserPromptSubmit`、`Stop`、`SessionEnd`の
 * hookが起動する。どの失敗でもsessionを止めず、再送せず、常にexit 0で終える。`Stop`はstdoutにJSONを期待するため、
 * 空のobjectを書く。他のeventは何も書かない。`PermissionRequest`の出力は許可の判定になり、`UserPromptSubmit`の平文は
 * agentのcontextに加わるためである。
 */
export async function sessionWaitHook(deps: SessionStartDeps): Promise<number> {
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	const input = parseInput(raw);
	if (input)
		await send(input, deps).catch((error) =>
			deps.stderr(
				`harnessforce: session wait failed (${error instanceof Error ? error.name : "unknown"})\n`,
			),
		);
	if (input?.event === "Stop") deps.stdout("{}\n");
	return 0;
}
