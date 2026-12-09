import { type RefreshDeps, readBaseOf } from "../allow/refresh.js";
import { createApiTokenSession } from "../credentials/api-token-session.js";
import type { LinkOutcome } from "./read-api.js";

// Workspaceの`harnessforce login`のApiTokenで、`harnessforce link`と`harnessforce status`が要求を呼ぶ。tokenの更新は他の
// commandと同じとする。`missing`はそのWorkspaceのApiTokenか接続先が無い、`expired`はloginの期限切れ。

export type WorkspaceCall = <T>(
	request: (base: URL, accessToken: string) => Promise<LinkOutcome<T>>,
) => Promise<LinkOutcome<T> | { kind: "missing" } | { kind: "expired" }>;

export async function workspaceCall(
	workspaceId: string,
	deps: Pick<
		RefreshDeps,
		"env" | "homeDir" | "defaultUrl" | "keychain" | "fetch" | "now" | "sleep"
	>,
): Promise<WorkspaceCall | undefined> {
	const readBase = await readBaseOf(workspaceId, deps).catch(() => undefined);
	if (!readBase) return undefined;
	const session = createApiTokenSession({
		keychain: deps.keychain,
		workspaceId,
		readBase,
		fetch: deps.fetch,
		now: deps.now,
		sleep: deps.sleep,
		homeDir: deps.homeDir,
	});
	return async (request) => {
		const outcome = await session
			.withToken(
				(accessToken) => request(readBase, accessToken),
				(result) => result.kind === "unauthorized",
			)
			.catch(() => ({ kind: "failed" }) as const);
		if (outcome.kind === "ok") return outcome.value;
		return outcome;
	};
}
