import { isAbsolute } from "node:path";
import type { KeyedDestination as Destination } from "@harnessforce/agent-core/ingest";
import { isObject } from "@harnessforce/agent-core/object";
import { isToken } from "@harnessforce/semconv";
import { isSendingBlocked } from "../client-update.js";
import { sendCodexConfigSnapshot } from "./codex-config-snapshot.js";
import {
	buildRegistration,
	MAX_INPUT_BYTES,
	resolveSubagentDestination,
	type SessionStartDeps,
	sendRegistration,
} from "./session-start.js";

type Input = {
	agentId: string;
	cwd: string;
	parentSessionId: string | undefined;
};

// 登録するのはsubagentのthread（`agent_id`）である。親の`session_id`は、親のsessionの判定の記録を読むためだけに使う。
function parseInput(raw: string): Input | undefined {
	let fields: unknown;
	try {
		fields = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!isObject(fields)) return undefined;
	const { agent_id: agentId, cwd, session_id: parentSessionId } = fields;
	// 空のcwdで`git -C ""`を呼ぶと現在のdirectoryが対象になるため、絶対pathだけを受け付ける。
	if (
		typeof agentId !== "string" ||
		!isToken(agentId) ||
		typeof cwd !== "string" ||
		!isAbsolute(cwd)
	)
		return undefined;
	return {
		agentId,
		cwd,
		parentSessionId:
			typeof parentSessionId === "string" && isToken(parentSessionId)
				? parentSessionId
				: undefined,
	};
}

async function registerThread(
	input: Input,
	destination: Destination,
	deps: SessionStartDeps,
): Promise<void> {
	const registration = await buildRegistration(
		input.agentId,
		input.cwd,
		destination,
		deps,
	);
	if (!registration) return;
	const outcome = await sendRegistration(
		registration,
		destination,
		undefined,
		deps,
	);
	// 401は親の`SessionStart`のhookが利用者に示す。ここではstderrに残すだけにする。
	if (outcome.kind === "unauthorized")
		deps.stderr("harnessforce: session registration failed (unauthorized)\n");
}

// subagentのSessionは親と別のSessionであり、構成を受け取らないと棚卸しで数えられない（correlation.md「Codexのhook」）。
async function sendSnapshot(
	input: Input,
	destination: Destination,
	deps: SessionStartDeps,
): Promise<void> {
	const outcome = await sendCodexConfigSnapshot(
		input.agentId,
		input.cwd,
		destination,
		deps,
	);
	if (outcome?.kind === "unauthorized")
		deps.stderr("harnessforce: config snapshot failed (unauthorized)\n");
}

const reportError =
	(deps: SessionStartDeps, subject: string) => (error: unknown) =>
		deps.stderr(
			`harnessforce: ${subject} failed (${error instanceof Error ? error.name : "unknown"})\n`,
		);

async function register(input: Input, deps: SessionStartDeps): Promise<void> {
	if (await isSendingBlocked(deps)) return;
	const { destination, omitsConfigSnapshot } = await resolveSubagentDestination(
		deps,
		input,
	);
	if (!destination) return;
	await Promise.all([
		registerThread(input, destination, deps).catch(
			reportError(deps, "session registration"),
		),
		omitsConfigSnapshot
			? undefined
			: sendSnapshot(input, destination, deps).catch(
					reportError(deps, "config snapshot"),
				),
	]);
}

/**
 * correlation.md「Codexのhook」。Codexの`SubagentStart`のhookが起動する。subagentのthreadは自分の`conversation.id`を持ち、
 * `SessionStart`が発火しないため、ここで登録する。stdoutの平文はsubagentのcontextに加えられるため、何も出力しない。どの失敗でも
 * sessionを止めず、常にexit 0で終える。
 */
export async function subagentStart(deps: SessionStartDeps): Promise<number> {
	const raw = await deps
		.readStdin(MAX_INPUT_BYTES)
		.then((buffer) => buffer.toString("utf8"))
		.catch(() => "");
	const input = parseInput(raw);
	if (input)
		await register(input, deps).catch((error) =>
			deps.stderr(
				`harnessforce: session registration failed (${error instanceof Error ? error.name : "unknown"})\n`,
			),
		);
	return 0;
}
