import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import { resolveCliDestinations } from "../destinations.js";
import { keychainUnavailableMessage } from "../shared/messages.js";
import { userSettingsPath } from "../shared/settings.js";
import { stopWith } from "../shared/stop.js";
import { parseStoredApiToken } from "./api-token.js";
import {
	apiTokenAccount,
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
	urlOriginAccount,
} from "./keychain.js";

export type AccessDeps = {
	env: Env;
	keychain: Keychain;
	homeDir: string;
	defaultUrl: string;
};

// 終端ごとの文言。harnessforce runとharnessforce importは、ApiTokenが無い場合の文言だけが異なる。
export type AccessMessages = Record<
	| "keychainUnavailable"
	| "loginRequired"
	| "destinationMismatch"
	| "invalidUrl"
	| "apiTokenMissing",
	string
>;

export type CliAccess = {
	workspaceId: string;
	ingestKey: string;
	ingestEndpoint: string;
	ingest: URL;
	readApiBase: URL;
	accessToken: string;
};

/**
 * correlation.md「CLI」の確かめる順、「CLIの宛先の決め方」、送信先の固定。どの終端でもRead APIとingestへ何も送らない。
 * decidedWorkspaceIdは、送るWorkspaceの規則（client-collection-control.md「Workspaceと端末」）で決めたWorkspace。
 * 省くと、直近にloginしたWorkspaceを使う（`harnessforce config`、`harnessforce status`など、repositoryに依らない読み出し）。
 */
export async function verifyCliAccess(
	deps: AccessDeps,
	messages: AccessMessages,
	decidedWorkspaceId?: string,
): Promise<CliAccess> {
	const { keychain } = deps;
	const stop = (message: keyof AccessMessages) => stopWith(messages[message]);
	if (!(await keychain.isAvailable().catch(() => false)))
		stopWith(
			keychainUnavailableMessage(keychain, messages.keychainUnavailable),
		);
	// 使えると確かめた後の読み出しの失敗も、keychainを使えない場合と同じ終端とする。
	const read = (account: string) =>
		keychain.get(account).catch(() => stop("keychainUnavailable"));
	const destinations = await resolveCliDestinations(
		deps.env,
		userSettingsPath(deps.env, deps.homeDir),
		deps.defaultUrl,
		deps.homeDir,
	);

	const workspaceId =
		decidedWorkspaceId ?? destinations.workspaceId ?? stop("loginRequired");
	const ingestKey =
		(await read(ingestKeyAccount(workspaceId))) || stop("loginRequired");
	const ingestEndpoint = destinations.ingestEndpoint ?? stop("loginRequired");
	const ingest = parseAllowedUrl(ingestEndpoint) ?? stop("invalidUrl");
	// hookが拒否する送信先へ、hookと同じ利用者用のkeyを送らない。
	const ingestOrigin = await read(ingestOriginAccount(workspaceId));
	if (ingestOrigin !== ingest.origin) stop("destinationMismatch");
	// 形の違う値（以前のversionのharnessforce loginが保存した値を含む）は、ApiTokenが無いものとして扱う。
	const apiToken =
		parseStoredApiToken(
			await read(apiTokenAccount(workspaceId)),
			workspaceId,
		) ?? stop("apiTokenMissing");
	const readApiBase =
		parseAllowedUrl(destinations.readApiUrl) ?? stop("invalidUrl");
	// shellやrepositoryのsettingsが書き換えた接続先へApiTokenを送らない。harnessforce loginが使った接続先のoriginへだけ送る。
	const urlOrigin = await read(urlOriginAccount(workspaceId));
	if (urlOrigin !== readApiBase.origin) stop("destinationMismatch");
	return {
		workspaceId,
		ingestKey,
		ingestEndpoint,
		ingest,
		readApiBase,
		accessToken: apiToken.accessToken,
	};
}
