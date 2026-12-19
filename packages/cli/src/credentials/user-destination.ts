import {
	type KeyedDestination as Destination,
	ingestBaseFrom,
} from "@harnessforce/agent-core/ingest";
import type { Env } from "@harnessforce/agent-core/types";
import { resolveCliDestinations } from "../destinations.js";
import { userSettingsPath } from "../shared/settings.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
} from "./keychain.js";

export type UserDestinationDeps = {
	env: Env;
	homeDir: string;
	keychain: Keychain;
};

// `skipped`は送れない端末。`not configured`は送信先が無い場合。
export type UserDestination =
	| { kind: "ok"; destination: Destination }
	| {
			kind: "skipped";
			reason:
				| "not configured"
				| "invalid endpoint"
				| "no ingest key"
				| "keychain unreadable"
				| "destination not verified";
	  };

// 判定で決めたWorkspaceの利用者用のkeyを、`harnessforce login`が固定した送信先のoriginへだけ出す
// （correlation.md「CLI」の送信先の固定）。環境変数とuser settingsの`HARNESSFORCE_WORKSPACE_ID`は、送るWorkspaceを決めない。
export async function resolveUserDestination(
	deps: UserDestinationDeps,
	workspaceId: string,
): Promise<UserDestination> {
	const { ingestEndpoint } = await resolveCliDestinations(
		deps.env,
		userSettingsPath(deps.env, deps.homeDir),
		"",
		deps.homeDir,
	);
	if (!ingestEndpoint) return { kind: "skipped", reason: "not configured" };
	const ingestBase = ingestBaseFrom(ingestEndpoint);
	if (!ingestBase) return { kind: "skipped", reason: "invalid endpoint" };
	if (!(await deps.keychain.isAvailable()))
		return { kind: "skipped", reason: "keychain unreadable" };
	const key = await deps.keychain.get(ingestKeyAccount(workspaceId));
	if (!key) return { kind: "skipped", reason: "no ingest key" };
	const pinnedOrigin = await deps.keychain.get(
		ingestOriginAccount(workspaceId),
	);
	if (pinnedOrigin !== ingestBase.origin)
		return { kind: "skipped", reason: "destination not verified" };
	return {
		kind: "ok",
		destination: { ingestBase, key, keyKind: "user" },
	};
}
