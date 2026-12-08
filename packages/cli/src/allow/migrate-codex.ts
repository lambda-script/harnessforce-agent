import { mkdir } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { patch } from "@decimalturn/toml-patch";
import type { FixedCliContext } from "@harnessforce/agent-core/cli-location";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import {
	readDeviceSettings,
	updateDeviceSettings,
} from "../config/device-settings.js";
import {
	DEVICE_DESTINATION_KEYS,
	readDeviceDestinations,
	readSettingsEnv,
} from "../destinations.js";
import { FORWARD_PORT_KEY, forwardPortOf } from "../forward/config.js";
import { acquireForwardLock } from "../forward/lock.js";
import { chooseForwardPort } from "../forward/port.js";
import { forwardPaths, prepareMaterial } from "../forward/store.js";
import {
	CODEX_HELPER_ARGS,
	codexConfigPath,
	mergeCodexConfig,
	parseCodexConfig,
	readExistingCodexConfig,
	withoutHarnessforce,
	withoutHarnessforceCodex,
} from "../shared/codex-config.js";
import { plain } from "../shared/config-diff.js";
import { loginCommands, recognizers } from "../shared/fixed-cli.js";
import { userSettingsPath } from "../shared/settings.js";
import { writeAllOrNothing } from "../shared/staged-write.js";
import { parseDeviceChoices } from "./choices.js";

// client-collection-control.md「既存の端末の更新」: この仕様より前のloginがCodexの`config.toml`へ書いた`[otel]`
// （ingestを直接指すexporterと、退役した`otel-headers --agent codex`のhelper、それより前の平文の`headers`）を、
// 新しいCLIの最初の実行（hookとhelperを含む）で、転送口へ向ける値に置き換える。退役したhelperは終了コード3で終わり、
// 置き換えるまでCodexのテレメトリが届かないためである。OSへの登録はどのOSでも作らない。転送口はhookとhelperが起動する。

export type CodexMigrationDeps = {
	env: Env;
	homeDir: string;
	platform: NodeJS.Platform;
	now: () => Date;
	isPortFree: (port: number) => Promise<boolean>;
	context: FixedCliContext;
	sleep?: (ms: number) => Promise<unknown>;
};

const FILE_MODE = 0o600;
const RETIRED_HELPER = "otel-headers --agent codex";
// 転送口の起動と同じlockを持つ。同時に走ったhookとhelperが、CAとserverの鍵を別々に作って混ぜないためである。
const LOCK_LIMIT_MS = 2_000;
// 置き換えたことを次のsessionの開始で1行示すまで残す`config.json`の鍵。示したら消す。
export const CODEX_MIGRATION_NOTICE_KEY = "codex_otel_migrated";

export const codexMigrationNotice =
	"Codex on this machine now sends through the local forwarder of Harnessforce, so sessions in repositories this machine does not send are no longer sent. Codex sessions started before this keep sending as before until they end. An ingest key that an earlier login wrote into ~/.codex/config.toml stays valid until you run `harnessforce logout` or revoke it under My ingest keys";

const originOf = (url: string): string | undefined => {
	try {
		return new URL(url).origin;
	} catch {
		return undefined;
	}
};

// 以前のloginが書いた`[otel]`か: exporterがingestを直接指すか、退役したhelperを使う。本文の区分だけの`[otel]`は
// `harnessforce config set send-content`が書いたものであり、置き換えない。転送口のhelperを持つのに番号を記録していない
// `[otel]`は、置き換えた後に記録の前で止まったものであり、やり直す。
function isEarlierLogin(
	otel: Readonly<Record<string, unknown>>,
	ingestEndpoint: string,
): boolean {
	const helper = otel.headers_helper;
	if (
		typeof helper === "string" &&
		(helper.endsWith(RETIRED_HELPER) || helper.endsWith(CODEX_HELPER_ARGS))
	)
		return true;
	const ingestOrigin = originOf(ingestEndpoint);
	if (ingestOrigin === undefined) return false;
	return ["exporter", "trace_exporter", "metrics_exporter"].some((key) => {
		const exporter = otel[key];
		const otlp = isObject(exporter) ? exporter["otlp-http"] : undefined;
		const endpoint = isObject(otlp) ? otlp.endpoint : undefined;
		return typeof endpoint === "string" && originOf(endpoint) === ingestOrigin;
	});
}

type Destination = {
	url: string;
	ingestEndpoint: string;
	workspaceId?: string;
};

// 以前のloginは送信先をuser settingsの`env`へ書き、後のloginは`config.json`へ書く。
async function readDestination(
	deps: CodexMigrationDeps,
): Promise<Destination | undefined> {
	const [settings, recorded] = await Promise.all([
		readSettingsEnv(userSettingsPath(deps.env, deps.homeDir)),
		readDeviceDestinations(deps.homeDir),
	]);
	const url = recorded.HARNESSFORCE_URL ?? settings.HARNESSFORCE_URL;
	const ingestEndpoint =
		recorded.HARNESSFORCE_ENDPOINT ?? settings.HARNESSFORCE_ENDPOINT;
	if (url === undefined || ingestEndpoint === undefined) return undefined;
	const workspaceId =
		recorded.HARNESSFORCE_WORKSPACE_ID ?? settings.HARNESSFORCE_WORKSPACE_ID;
	return { url, ingestEndpoint, workspaceId };
}

// 置き換える前に確かめる条件。番号を記録済みの端末、Codexを対象から外した端末、Harnessforceの`[otel]`が無い端末は何もしない。
async function migrationTarget(deps: CodexMigrationDeps) {
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable" || forwardPortOf(device) !== undefined)
		return undefined;
	if (!parseDeviceChoices(device).agents.has("codex")) return undefined;
	const path = codexConfigPath(deps.env, deps.homeDir);
	const text = await readExistingCodexConfig(path);
	const { isOurHead } = recognizers(deps.context);
	if (text === undefined || withoutHarnessforce(text, isOurHead) === text)
		return undefined;
	const destination = await readDestination(deps);
	if (destination === undefined) return undefined;
	const before = parseCodexConfig(text);
	const otel = isObject(before.otel) ? before.otel : {};
	if (!isEarlierLogin(otel, destination.ingestEndpoint)) return undefined;
	return { path, text, before, otel, destination, isOurHead };
}

/**
 * 転送口の受け口の番号を記録していない端末（転送口より前のlogin）で、`config.toml`の`[otel]`にHarnessforceの値が残っていれば、
 * `[otel]`だけを転送口へ向ける値に置き換える。置き換えた後に、番号と、転送口が読む送信先を`config.json`へ記録し、2回目からは
 * 何もしない。Harnessforceの値以外が変わる場合と、送信先を読めない場合は何もしない。
 */
export async function migrateCodexConfig(
	deps: CodexMigrationDeps,
): Promise<"migrated" | "skipped"> {
	if ((await migrationTarget(deps)) === undefined) return "skipped";
	// lockのfileを置くdirectory。中身（CAと鍵）は、lockを持った後にprepareMaterialが作り、権限を確かめる。
	await mkdir(forwardPaths(deps.homeDir).dir, { recursive: true, mode: 0o700 });
	const release = await acquireForwardLock(
		deps.homeDir,
		LOCK_LIMIT_MS,
		deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
	);
	if (release === undefined) return "skipped";
	try {
		return await migrateLocked(deps);
	} finally {
		await release();
	}
}

async function migrateLocked(
	deps: CodexMigrationDeps,
): Promise<"migrated" | "skipped"> {
	// lockを待つ間に、他のprocessが置き換え終えたかもしれない。
	const target = await migrationTarget(deps);
	if (target === undefined) return "skipped";
	const { path, text, before, otel, destination, isOurHead } = target;
	const port = await chooseForwardPort(deps.env, deps.homeDir, deps.isPortFree);
	if (port === undefined) return "skipped";
	const servers = isObject(before.mcp_servers) ? before.mcp_servers : {};
	const { codexHeads, codexHeadersHelper } = await loginCommands(deps.context);
	const input = {
		heads: codexHeads,
		headersHelper: codexHeadersHelper,
		isOurHead,
		connection: destination.url,
		ingestEndpoint: destination.ingestEndpoint,
		// 本文の区分は、以前のloginか`harnessforce config set send-content`が書いた値のままにする。更新だけで送るものを変えない。
		logUserPrompt: otel.log_user_prompt === true,
		logAgentResponses: otel.log_agent_responses === true,
		forward: { port, caCertPath: forwardPaths(deps.homeDir).caCert },
		mcp: servers.harnessforce !== undefined,
	};
	// 置き換えるのは`[otel]`だけとする。hookとMCP serverは、次のloginが書く。
	const desired = {
		...before,
		otel: parseCodexConfig(mergeCodexConfig(text, input).text).otel,
	};
	const merged = patch(text, desired);
	if (
		!isDeepStrictEqual(
			plain(withoutHarnessforceCodex(before, input)),
			plain(withoutHarnessforceCodex(parseCodexConfig(merged), input)),
		)
	)
		return "skipped";
	await prepareMaterial(
		deps.homeDir,
		{ platform: deps.platform, env: deps.env },
		deps.now().getTime(),
	);
	await writeAllOrNothing([{ path, content: merged, mode: FILE_MODE }]);
	// `config.toml`を書いた後に記録する。記録の前に止まっても、転送口のhelperを持つ`[otel]`として次の実行がやり直せる。
	const written = await updateDeviceSettings(deps.homeDir, (current) => ({
		...current,
		...absent(
			current,
			DEVICE_DESTINATION_KEYS.HARNESSFORCE_URL,
			destination.url,
		),
		...absent(
			current,
			DEVICE_DESTINATION_KEYS.HARNESSFORCE_ENDPOINT,
			destination.ingestEndpoint,
		),
		...absent(
			current,
			DEVICE_DESTINATION_KEYS.HARNESSFORCE_WORKSPACE_ID,
			destination.workspaceId,
		),
		[FORWARD_PORT_KEY]: port,
		[CODEX_MIGRATION_NOTICE_KEY]: true,
	}));
	return written === "ok" ? "migrated" : "skipped";
}

// 転送口と`harnessforce status`は送信先を`config.json`から読む。記録済みの値は変えない。
const absent = (
	current: Readonly<Record<string, unknown>>,
	key: string,
	value: string | undefined,
): Record<string, string> =>
	value === undefined || typeof current[key] === "string"
		? {}
		: { [key]: value };

/** 置き換えた後の最初のsessionの開始で示す1行。示しただけでは消さない（markCodexMigrationNoticeShown）。 */
export async function dueCodexMigrationNotice(
	homeDir: string,
): Promise<string | undefined> {
	const settings = await readDeviceSettings(homeDir);
	return settings.kind === "ok" &&
		settings.value[CODEX_MIGRATION_NOTICE_KEY] === true
		? codexMigrationNotice
		: undefined;
}

export async function markCodexMigrationNoticeShown(
	homeDir: string,
): Promise<void> {
	await updateDeviceSettings(homeDir, (current) => {
		if (!Object.hasOwn(current, CODEX_MIGRATION_NOTICE_KEY)) return undefined;
		const { [CODEX_MIGRATION_NOTICE_KEY]: _shown, ...rest } = current;
		return rest;
	});
}
