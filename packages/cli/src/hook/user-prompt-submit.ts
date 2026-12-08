import { isAbsolute } from "node:path";
import { REVOKED_KEY_MESSAGES } from "@harnessforce/agent-core/hook-warning";
import { isObject } from "@harnessforce/agent-core/object";
import { isToken } from "@harnessforce/semconv";
import { readSessionStartDecision } from "../allow/engine.js";
import { isSendingBlocked } from "../client-update.js";
import {
	claimMark,
	codexRegistrationState,
	hasMark,
	loadRegistration,
} from "./codex-registration-state.js";
import {
	buildRegistration,
	forgetUnauthorized,
	MAX_INPUT_BYTES,
	recordSessionDecision,
	resolveDestination,
	type SessionStartDeps,
	sendRegistration,
} from "./session-start.js";

type Input = { sessionId: string; cwd: string };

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
	return { sessionId, cwd };
}

const hasSessionDecision = async (deps: SessionStartDeps, sessionId: string) =>
	(await readSessionStartDecision(deps, { agent: "codex", sessionId })) !==
	undefined;

async function resend(input: Input, deps: SessionStartDeps): Promise<void> {
	const state = await codexRegistrationState(deps.hookTmpDir, input.sessionId);
	if (!state) return;
	if ((await hasMark(state.registered)) || (await hasMark(state.unauthorized)))
		return;
	if (!(await claimMark(state.firstPromptSent))) return;
	if (await isSendingBlocked(deps)) return;
	// 送信先が無い理由は、SessionStartのhookが警告する。
	// 開始時の判定の記録があればそれに従う。SessionStartのhookが記録より前に終わったsessionだけ、このhookの`cwd`で
	// SessionStartと同じに判定して記録する（correlation.md「hook」: 代わりの登録のkeyの選び方はSessionStartと同じ）。
	const { destination, workspaceId } = await resolveDestination(
		{ ...deps, stderr: () => {} },
		input,
	);
	if (!destination) return;
	const registration =
		(await loadRegistration(state)) ??
		(await buildRegistration(input.sessionId, input.cwd, destination, deps));
	if (!registration) return;
	const outcome = await sendRegistration(
		registration,
		destination,
		state,
		deps,
	);
	await forgetUnauthorized(deps, outcome, workspaceId);
	// `async`のhookの`systemMessage`も警告として示される（agent-telemetry.md「UserPromptSubmitの入力」）。
	if (outcome.kind === "unauthorized")
		deps.stdout(
			`${JSON.stringify({ systemMessage: REVOKED_KEY_MESSAGES[destination.keyKind] })}\n`,
		);
}

/**
 * correlation.md「Codexのhook」。Codexの`UserPromptSubmit`のhookが起動する。最初のpromptで、SessionStartの送信が失敗して
 * いれば保存した登録を再送し、保存が無ければ代わりの登録を送る。どの失敗でもsessionを止めず、常にexit 0で終える。
 */
export async function userPromptSubmit(
	deps: SessionStartDeps,
): Promise<number> {
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	const input = parseInput(raw);
	// SessionStartのhookが記録より前に終わったsessionを、転送口が決められるようにする。
	if (input && !(await hasSessionDecision(deps, input.sessionId)))
		await recordSessionDecision(deps, input);
	if (input)
		await resend(input, deps).catch((error) =>
			deps.stderr(
				`harnessforce: session registration failed (${error instanceof Error ? error.name : "unknown"})\n`,
			),
		);
	return 0;
}
