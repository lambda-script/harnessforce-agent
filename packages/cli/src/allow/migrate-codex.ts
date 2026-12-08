import { isDeepStrictEqual } from "node:util";
import type { FixedCliContext } from "@harnessforce/agent-core/cli-location";
import { isObject } from "@harnessforce/agent-core/object";
import type { Env } from "@harnessforce/agent-core/types";
import {
	readDeviceSettings,
	updateDeviceSettings,
} from "../config/device-settings.js";
import { readDeviceDestinations, readSettingsEnv } from "../destinations.js";
import { FORWARD_PORT_KEY, forwardPortOf } from "../forward/config.js";
import { chooseForwardPort } from "../forward/port.js";
import { forwardPaths, prepareMaterial } from "../forward/store.js";
import {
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
};

const FILE_MODE = 0o600;
const RETIRED_HELPER = "otel-headers --agent codex";

// 以前のloginが書いた`[otel]`か: exporterがingestを直接指すか、退役したhelperを使う。本文の区分だけの`[otel]`は
// `harnessforce config set send-content`が書いたものであり、置き換えない。
function isEarlierLogin(
	otel: Readonly<Record<string, unknown>>,
	ingestEndpoint: string,
): boolean {
	const helper = otel.headers_helper;
	if (typeof helper === "string" && helper.endsWith(RETIRED_HELPER))
		return true;
	let ingestOrigin: string;
	try {
		ingestOrigin = new URL(ingestEndpoint).origin;
	} catch {
		return false;
	}
	return ["exporter", "trace_exporter", "metrics_exporter"].some((key) => {
		const exporter = otel[key];
		const otlp = isObject(exporter) ? exporter["otlp-http"] : undefined;
		const endpoint = isObject(otlp) ? otlp.endpoint : undefined;
		if (typeof endpoint !== "string") return false;
		try {
			return new URL(endpoint).origin === ingestOrigin;
		} catch {
			return false;
		}
	});
}

/**
 * 転送口の受け口の番号を記録していない端末（転送口より前のlogin）で、`config.toml`にHarnessforceの項目が残っていれば置き換える。
 * 置き換えた後に番号を記録し、2回目からは何もしない。Harnessforceの値以外が変わる場合と、送信先を読めない場合は何もしない。
 */
export async function migrateCodexConfig(
	deps: CodexMigrationDeps,
): Promise<"migrated" | "skipped"> {
	const device = await readDeviceSettings(deps.homeDir);
	if (device.kind === "unreadable" || forwardPortOf(device) !== undefined)
		return "skipped";
	const path = codexConfigPath(deps.env, deps.homeDir);
	const text = await readExistingCodexConfig(path);
	const { isOurHead } = recognizers(deps.context);
	if (text === undefined || withoutHarnessforce(text, isOurHead) === text)
		return "skipped";
	// 以前のloginは送信先をuser settingsの`env`へ書き、後のloginは`config.json`へ書く。
	const [settings, recorded] = await Promise.all([
		readSettingsEnv(userSettingsPath(deps.env, deps.homeDir)),
		readDeviceDestinations(deps.homeDir),
	]);
	const connection = recorded.HARNESSFORCE_URL ?? settings.HARNESSFORCE_URL;
	const ingestEndpoint =
		recorded.HARNESSFORCE_ENDPOINT ?? settings.HARNESSFORCE_ENDPOINT;
	if (connection === undefined || ingestEndpoint === undefined)
		return "skipped";
	const port = await chooseForwardPort(deps.env, deps.homeDir, deps.isPortFree);
	if (port === undefined) return "skipped";

	const before = parseCodexConfig(text);
	const otel = isObject(before.otel) ? before.otel : {};
	if (!isEarlierLogin(otel, ingestEndpoint)) return "skipped";
	const servers = isObject(before.mcp_servers) ? before.mcp_servers : {};
	const { codexHeads, codexHeadersHelper } = await loginCommands(deps.context);
	const input = {
		heads: codexHeads,
		headersHelper: codexHeadersHelper,
		isOurHead,
		connection,
		ingestEndpoint,
		// 本文の区分は、以前のloginか`harnessforce config set send-content`が書いた値のままにする。更新だけで送るものを変えない。
		logUserPrompt: otel.log_user_prompt === true,
		logAgentResponses: otel.log_agent_responses === true,
		forward: { port, caCertPath: forwardPaths(deps.homeDir).caCert },
		mcp: servers.harnessforce !== undefined,
	};
	const merged = mergeCodexConfig(text, input).text;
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
	// `config.toml`を書いた後に記録する。記録の前に止まっても、次の実行が同じ置き換えをやり直せる。
	await updateDeviceSettings(deps.homeDir, (current) => ({
		...current,
		[FORWARD_PORT_KEY]: port,
	}));
	return "migrated";
}
