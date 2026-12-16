import type { Fetch } from "@harnessforce/agent-core/types";
import { parseAllowedUrl, underBase } from "@harnessforce/agent-core/url";
import {
	parseTokenPair,
	type StoredApiToken,
} from "../credentials/api-token.js";
import {
	failureOfStatus,
	REQUEST_TIMEOUT_MS,
	type RequestFailure,
	readJsonObjectBody,
} from "../shared/http.js";
import {
	type ContentSettings,
	parseContentSettings,
} from "../shared/login-settings.js";

export type CredentialRequest = {
	code: string;
	code_verifier: string;
	client_id: string;
	redirect_uri: string;
	revoke_key_hashes: readonly string[];
	revoke_api_token_hashes: readonly string[];
};

export type Issued = {
	workspaceId: string;
	ingestKey: string;
	apiToken: StoredApiToken;
	ingestEndpoint: string;
	content: ContentSettings;
};

// correlation.md「CLI」の手順3と4の応答。RequestFailureは「いずれにも当たらない応答」と通信の失敗。
export type CredentialOutcome =
	| { kind: "issued"; issued: Issued }
	| { kind: "invalid_grant" }
	| { kind: "viewer" }
	| { kind: "limit"; role: LimitRole }
	| { kind: "gate_unavailable" }
	| RequestFailure;
type LimitRole = "owner" | "admin" | "member";

// control-plane.md「IngestKey と ApiToken」のWorkspaceのidの形式。
const WORKSPACE_ID = /^[A-Za-z0-9-]{1,128}$/;
const NO_WHITESPACE = /^\S+$/;
const LIMIT_ROLES: ReadonlySet<string> = new Set(["owner", "admin", "member"]);

function parseIssued(body: Record<string, unknown>): Issued | undefined {
	const {
		workspace_id: workspaceId,
		ingest_key: ingestKey,
		ingest_endpoint: ingestEndpoint,
		content,
	} = body;
	if (
		typeof workspaceId !== "string" ||
		typeof ingestKey !== "string" ||
		typeof ingestEndpoint !== "string" ||
		!WORKSPACE_ID.test(workspaceId)
	)
		return undefined;
	const apiToken = parseTokenPair(body, workspaceId);
	const parsedContent = parseContentSettings(content);
	const isValid =
		ingestKey.startsWith(`hf_ik_${workspaceId}_`) &&
		NO_WHITESPACE.test(ingestKey) &&
		apiToken !== undefined &&
		parsedContent !== undefined &&
		parseAllowedUrl(ingestEndpoint) !== undefined;
	return isValid && apiToken && parsedContent
		? {
				workspaceId,
				ingestKey,
				apiToken,
				ingestEndpoint,
				content: parsedContent,
			}
		: undefined;
}

function classify(
	status: number,
	body: Record<string, unknown> | undefined,
): CredentialOutcome {
	const code = body?.code;
	if (status === 201) {
		const issued = body && parseIssued(body);
		return issued ? { kind: "issued", issued } : { kind: "unusable" };
	}
	if (status === 400 && code === "invalid_grant")
		return { kind: "invalid_grant" };
	if (status === 403 && code === "viewer_cannot_issue_ingest_key")
		return { kind: "viewer" };
	const role = body?.role;
	if (
		status === 409 &&
		code === "ingest_key_limit" &&
		typeof role === "string" &&
		LIMIT_ROLES.has(role)
	)
		return { kind: "limit", role: role as LimitRole };
	if (status === 503 && code === "gate_unavailable")
		return { kind: "gate_unavailable" };
	return failureOfStatus(status);
}

export async function requestCredentials(
	base: URL,
	request: CredentialRequest,
	fetchImpl: Fetch,
): Promise<CredentialOutcome> {
	try {
		const response = await fetchImpl(
			underBase(base, "api/v1/cli/credentials"),
			{
				method: "POST",
				headers: {
					accept: "application/json",
					"content-type": "application/json",
				},
				body: JSON.stringify(request),
				// redirect先へauthorization codeを渡さない。
				redirect: "error",
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			},
		);
		return classify(response.status, await readJsonObjectBody(response));
	} catch {
		return { kind: "unreachable" };
	}
}
