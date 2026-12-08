import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl, underBase } from "@harnessforce/agent-core/url";
import { readSendContent } from "../config/device-settings.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
} from "../credentials/keychain.js";
import { resolveCliDestinations } from "../destinations.js";
import { userSettingsPath } from "../shared/settings.js";
import type { Signal } from "./otlp.js";

// correlation.md「Codexのheaders helper」: 転送口がHarnessforceへ送るときの送信先とheader。keyはCodexへ渡さない。

export type KeyDeps = {
	env: Env;
	homeDir: string;
	defaultUrl: string;
	keychain: Keychain;
};

export type Upstream = {
	url: (signal: Signal) => URL;
	headers: Record<string, string>;
	// kernelのkeyringから読んだkeyを、Secret Serviceへ移す。
	migrate: () => Promise<void>;
};

const KEYCHAIN_READ_TIMEOUT_MS = 5_000;

/**
 * Workspaceへ送るときの送信先とheader。keyが無い、keychainを読めない、送信先のoriginがそのWorkspaceに固定した
 * originと違う場合はundefinedで、呼び出し側はそのsessionのrecordを送らずに捨てる。
 */
export async function readUpstream(
	deps: KeyDeps,
	workspaceId: string,
): Promise<Upstream | undefined> {
	const { ingestEndpoint } = await resolveCliDestinations(
		deps.env,
		userSettingsPath(deps.env, deps.homeDir),
		deps.defaultUrl,
		deps.homeDir,
	);
	const base = parseAllowedUrl(ingestEndpoint);
	if (!base) return undefined;
	try {
		const keychain = deps.keychain.withTimeout(KEYCHAIN_READ_TIMEOUT_MS);
		if (!(await keychain.isAvailable())) return undefined;
		const key = await keychain.get(ingestKeyAccount(workspaceId));
		const pinnedOrigin = await keychain.get(ingestOriginAccount(workspaceId));
		if (!key || pinnedOrigin !== base.origin) return undefined;
		const sendContent = (await readSendContent(deps.homeDir)) === true;
		return {
			url: (signal) => underBase(base, `v1/${signal}`),
			headers: {
				Authorization: `Bearer ${key}`,
				"Harnessforce-Send-Content": sendContent ? "on" : "off",
			},
			migrate: async () => {
				await keychain.migrateFromKernel?.(workspaceId).catch(() => {});
			},
		};
	} catch {
		return undefined;
	}
}
