import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { readJsonFile, writeJsonFile } from "../insights/store.js";
import {
	type ContentSettings,
	parseContentSettings,
} from "../shared/login-settings.js";

// `harnessforce login --connect-only`の接続の記録。setupは接続の後に構成を聞き、続けて`harnessforce login`でagentの設定を
// 書く。その`harnessforce login`は、この記録が新しければブラウザでの認証をやり直さず、保存したkeyのまま書く。
// 認証を2回求めると、setupの手順と待ち時間が仕様の前より増えるためである（plan「単位A4」の回数の確認）。

// 接続から、認証をやり直さずに使える時間。setupの質問に答える間を超え、Workspaceの設定が変わりうるほど長くしない。
export const CONNECTION_REUSE_MS = 60 * 60 * 1000;

const FORMAT_VERSION = 1;

export type Connection = {
	workspaceId: string;
	// `harnessforce login`の接続先。違う接続先へのloginでは使わない。
	url: string;
	ingestEndpoint: string;
	content: ContentSettings;
	connectedAtMs: number;
};

const connectionPath = (homeDir: string) =>
	join(homeDir, ".harnessforce", "connected.json");

export async function writeConnection(
	homeDir: string,
	connection: Connection,
): Promise<void> {
	const path = connectionPath(homeDir);
	await mkdir(dirname(path), { recursive: true });
	await writeJsonFile(path, {
		format_version: FORMAT_VERSION,
		workspace_id: connection.workspaceId,
		url: connection.url,
		ingest_endpoint: connection.ingestEndpoint,
		// `GET /api/v1/workspace`の`content`と同じ形で書き、同じ関数で読む。
		content: {
			prompts: connection.content.isPromptsStored,
			model_and_tools: connection.content.isModelAndToolsStored,
			visibility: connection.content.visibility,
			retention_days: connection.content.retentionDays,
		},
		connected_at: new Date(connection.connectedAtMs).toISOString(),
	});
}

/** 同じ接続先への、新しい接続の記録。無い、古い、読めない記録はundefined。 */
export async function readConnection(
	homeDir: string,
	url: string,
	nowMs: number,
): Promise<Connection | undefined> {
	const value = await readJsonFile(connectionPath(homeDir)).catch(
		() => undefined,
	);
	if (!isObject(value) || value.format_version !== FORMAT_VERSION)
		return undefined;
	const {
		workspace_id: workspaceId,
		url: recordedUrl,
		ingest_endpoint: ingestEndpoint,
		connected_at: connectedAt,
	} = value;
	if (
		typeof workspaceId !== "string" ||
		typeof ingestEndpoint !== "string" ||
		typeof connectedAt !== "string" ||
		recordedUrl !== url
	)
		return undefined;
	const content = parseContentSettings(value.content);
	const connectedAtMs = Date.parse(connectedAt);
	if (!content || Number.isNaN(connectedAtMs)) return undefined;
	const age = nowMs - connectedAtMs;
	if (age < 0 || age >= CONNECTION_REUSE_MS) return undefined;
	return { workspaceId, url, ingestEndpoint, content, connectedAtMs };
}

export const removeConnection = (homeDir: string) =>
	rm(connectionPath(homeDir), { force: true }).catch(() => undefined);
