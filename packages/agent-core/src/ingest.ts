import type {
	ConfigSnapshot,
	SessionImport,
	SessionRegistration,
	SessionTurn,
	SessionUsageSummary,
	SessionWait,
	SessionWorkLocation,
} from "@harnessforce/semconv";
import { isObject } from "./object.js";
import type { Fetch } from "./types.js";
import { parseAllowedUrl, underBase } from "./url.js";

export type IngestItem =
	| SessionRegistration
	| ConfigSnapshot
	| SessionUsageSummary
	| SessionWorkLocation
	| SessionImport
	| SessionWait
	| SessionTurn;
// pluginはClaude Codeのpluginの設定（userConfig）に利用者が置いたkey。
export type KeyKind = "user" | "workspace" | "plugin";
export type KeyedDestination = {
	ingestBase: URL;
	key: string;
	keyKind: KeyKind;
};
// agent-coverage.md「cloudの動作」: Claude Codeのcloudのsessionはkeyを持たない。agent proxyがnetwork secretを付ける。
export type CloudDestination = { ingestBase: URL; keyKind: "cloud" };
export type Destination = KeyedDestination | CloudDestination;
export type IngestPath =
	| "v1/sessions"
	| "v1/sessions/locations"
	| "v1/sessions/waits"
	| "v1/sessions/turns"
	| "v1/config-snapshots"
	| "v1/session-usage"
	| "v1/imports/sessions";
// ingest-api.md「汎用ingest API」の200の応答の`rejected[]`のうち、schemaに違反した項目の名前を持つもの。
export type RejectedField = { index: number; field: string };
export type SendOutcome =
	| { kind: "accepted"; rejected?: RejectedField[] }
	| { kind: "unauthorized" }
	| { kind: "failed"; reason: string };

// pluginのhookとCLIのhookが共有する、ingestへの送信。correlation.md「hook」の共通の規則: 送信の上限時間。
const SEND_TIMEOUT_MS = 2000;
// control-plane.md「IngestKey と ApiToken」: `hf_ik_<workspace_id>_<secret>`。Workspaceのidは`_`を含まない。
const INGEST_KEY_WORKSPACE = /^hf_ik_([A-Za-z0-9-]{1,128})_/;

export const workspaceIdOf = (key: string): string | undefined =>
	INGEST_KEY_WORKSPACE.exec(key)?.[1];

// keyを持たないcloudの送信先は、Workspaceを知らない。利用の要約の状態を結べるよう、VMの中の1つの帰属先として扱う。
export const workspaceIdOfDestination = (
	destination: Destination,
): string | undefined =>
	destination.keyKind === "cloud" ? "cloud" : workspaceIdOf(destination.key);

// HARNESSFORCE_ENDPOINTはpathを含んでよいbase URL。schemeを確かめ、末尾の/を除いたpathを持つbaseを返す。
export function ingestBaseFrom(endpoint: string | undefined): URL | undefined {
	const base = parseAllowedUrl(endpoint);
	if (!base) return undefined;
	// userinfo、query、fragmentは送信先に含めない。
	const ingestBase = new URL(base.origin);
	ingestBase.pathname = base.pathname.replace(/\/+$/, "");
	return ingestBase;
}

// bodyは要素1つの配列として送る（ingest-api.md「汎用ingest API」）。
export const postItem = (
	destination: Destination,
	path: IngestPath,
	item: IngestItem,
	fetchImpl: Fetch,
	timeoutMs: number = SEND_TIMEOUT_MS,
): Promise<SendOutcome> =>
	postItems(destination, path, [item], fetchImpl, timeoutMs);

// 本文を読めない応答は、拒まれた要素の無い受け付けとする。2xxは要求を受け付けている。
async function rejectedFieldsOf(response: Response): Promise<RejectedField[]> {
	const body: unknown = await response.json().catch(() => undefined);
	if (!isObject(body) || !Array.isArray(body.rejected)) return [];
	return body.rejected.flatMap((entry: unknown) =>
		isObject(entry) &&
		typeof entry.index === "number" &&
		typeof entry.field === "string"
			? [{ index: entry.index, field: entry.field }]
			: [],
	);
}

// bodyは要素の配列とする（ingest-api.md「汎用ingest API」）。
export async function postItems(
	destination: Destination,
	path: IngestPath,
	items: readonly IngestItem[],
	fetchImpl: Fetch,
	timeoutMs: number = SEND_TIMEOUT_MS,
): Promise<SendOutcome> {
	try {
		const response = await fetchImpl(underBase(destination.ingestBase, path), {
			method: "POST",
			headers: {
				...(destination.keyKind === "cloud"
					? {}
					: { authorization: `Bearer ${destination.key}` }),
				"content-type": "application/json",
			},
			body: JSON.stringify(items),
			// redirect先へkeyを渡さない。redirectは送信の失敗として扱う。
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!response.ok) {
			await response.body?.cancel();
			return response.status === 401
				? { kind: "unauthorized" }
				: { kind: "failed", reason: `HTTP ${response.status}` };
		}
		const rejected = await rejectedFieldsOf(response);
		return rejected.length
			? { kind: "accepted", rejected }
			: { kind: "accepted" };
	} catch (error) {
		return {
			kind: "failed",
			reason: error instanceof Error ? error.name : "unknown",
		};
	}
}
