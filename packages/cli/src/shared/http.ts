import { isObject } from "@harnessforce/agent-core/object";

// correlation.md「CLI」: Harnessforceへの1回の要求の上限時間。
export const REQUEST_TIMEOUT_MS = 30_000;

export async function readJsonObjectBody(
	response: Response,
): Promise<Record<string, unknown> | undefined> {
	try {
		const value: unknown = await response.json();
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

// 要求が使える応答を得られなかった理由。端末の通信、server、要求の拒否で、利用者が次に行うことが違う
// （correlation.md「CLI」）。
export type RequestFailure =
	// 接続できない、上限時間を超えた。
	| { kind: "unreachable" }
	| { kind: "server_error"; status: number }
	| { kind: "rejected"; status: number }
	// 成功の応答の内容を使えない。
	| { kind: "unusable" };

export function failureOfStatus(status: number): RequestFailure {
	if (status >= 500) return { kind: "server_error", status };
	if (status >= 400) return { kind: "rejected", status };
	return { kind: "unusable" };
}
