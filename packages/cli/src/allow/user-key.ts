import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import {
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
} from "../credentials/keychain.js";

// correlation.md「CLI」: 判定で決めたWorkspaceの利用者用IngestKeyの読み出しと、送信先の固定。

// keyを付けて送られうる送信先。
export const DESTINATION_VARIABLES = [
	"HARNESSFORCE_ENDPOINT",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
	"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
	"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
	"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
] as const;

// hookはこのprocessを1秒で打ち切る（correlation.md「実行環境」）。解錠の確認を待つ操作もその時間で止める。
const KEYCHAIN_READ_TIMEOUT_MS = 1_000;

export type UserKey =
	// 読んだkeychainを持つ。移す処理が保存先の判定を繰り返さないためである。
	| { kind: "key"; key: string; keychain: Keychain; workspaceId: string }
	| { kind: "missing" }
	| { kind: "withheld" }
	| { kind: "failed" };

// otelHeadersHelperのprocessに渡る環境変数は記載されていない。変数が無ければOTLPの送信先はrepositoryが変えられないため、確かめずに出す。
export function destinationsOf(env: Env): string[] {
	return DESTINATION_VARIABLES.map((name) => env[name]).filter(
		(value): value is string => Boolean(value),
	);
}

// projectのsettingsのenvはuser settingsより優先されるため、repositoryが送信先を書き換えて利用者用のkeyを受け取ることを防ぐ。
const isPinnedDestination = (env: Env, pinnedOrigin: string): boolean =>
	destinationsOf(env).every(
		(value) => parseAllowedUrl(value)?.origin === pinnedOrigin,
	);

export async function readUserKey(
	env: Env,
	unlimited: Keychain,
	workspaceId: string,
): Promise<UserKey> {
	try {
		const keychain = unlimited.withTimeout(KEYCHAIN_READ_TIMEOUT_MS);
		if (!(await keychain.isAvailable())) return { kind: "failed" };
		const key = await keychain.get(ingestKeyAccount(workspaceId));
		if (!key) return { kind: "missing" };
		const pinnedOrigin = await keychain.get(ingestOriginAccount(workspaceId));
		return pinnedOrigin && isPinnedDestination(env, pinnedOrigin)
			? { kind: "key", key, keychain, workspaceId }
			: { kind: "withheld" };
	} catch {
		return { kind: "failed" };
	}
}
