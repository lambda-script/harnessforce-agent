import { access, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { codexStatePath } from "@harnessforce/agent-core/work-location";
import type { SessionRegistration } from "@harnessforce/semconv";

/**
 * correlation.md「Codexのhook」: SessionStartが保存する登録と、送信の結果の印。Claude Codeのpluginが`scratchpad_dir`へ置くもの
 * に当たり、Codexでは作業位置の記録と同じ状態のdirectoryに置く。
 */
export type CodexRegistrationState = {
	sessionId: string;
	registration: string;
	registered: string;
	unauthorized: string;
	firstPromptSent: string;
};

/** 状態のdirectoryを使えない場合はundefinedを返す。 */
export async function codexRegistrationState(
	temporaryDirectory: string,
	sessionId: string,
): Promise<CodexRegistrationState | undefined> {
	const registration = await codexStatePath(
		temporaryDirectory,
		sessionId,
		(id) => `codex-${id}.registration.json`,
	);
	if (!registration) return undefined;
	// session IDは`.`を含まないため、作業位置の記録（`codex-<id>.json`）と名前が重ならない。
	const mark = (name: string) =>
		join(dirname(registration), `codex-${sessionId}.${name}`);
	return {
		sessionId,
		registration,
		registered: mark("registered"),
		unauthorized: mark("unauthorized"),
		firstPromptSent: mark("first-prompt-sent"),
	};
}

export const saveRegistration = (
	state: CodexRegistrationState,
	registration: SessionRegistration,
) =>
	writeFile(state.registration, JSON.stringify(registration), { mode: 0o600 });

export const putMark = (path: string) => writeFile(path, "", { mode: 0o600 });

export const hasMark = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

// 印をwxで排他的に作るため、同時に届いたpromptでもtrueになるのは1つだけである。
export const claimMark = (path: string) =>
	writeFile(path, "", { flag: "wx", mode: 0o600 }).then(
		() => true,
		() => false,
	);

// 読めない、壊れた、または別のsessionの内容は、保存が無い場合と同じに扱う。
export async function loadRegistration(
	state: CodexRegistrationState,
): Promise<SessionRegistration | undefined> {
	try {
		const saved: unknown = JSON.parse(
			await readFile(state.registration, "utf8"),
		);
		const isThisSession =
			typeof saved === "object" &&
			saved !== null &&
			(saved as { agent_session_id?: unknown }).agent_session_id ===
				state.sessionId;
		return isThisSession ? (saved as SessionRegistration) : undefined;
	} catch {
		return undefined;
	}
}
