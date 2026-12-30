import {
	type FixedCliContext,
	type HelperForm,
	helperFormOf,
	isFixedLauncherRunnable,
} from "./cli-location.js";
import { readJsonObjectFile } from "./config/files.js";
import { readManagedEnv } from "./managed.js";
import { isObject } from "./object.js";
import { findCommand, type LookupContext } from "./process/lookup.js";

// `harnessforce login`の手順6が書く値（correlation.md「CLI」）。exporterは一覧の形でotlpを含めばよい。
const EXPECTED = {
	CLAUDE_CODE_ENABLE_TELEMETRY: (value: string) => value === "1",
	OTEL_LOGS_EXPORTER: (value: string) => includesOtlp(value),
	OTEL_METRICS_EXPORTER: (value: string) => includesOtlp(value),
	OTEL_TRACES_EXPORTER: (value: string) => includesOtlp(value),
	OTEL_EXPORTER_OTLP_PROTOCOL: (value: string) => value === "http/protobuf",
} as const;
type Name = keyof typeof EXPECTED;
const NAMES = Object.keys(EXPECTED) as Name[];

const includesOtlp = (value: string) =>
	value.split(",").some((exporter) => exporter.trim() === "otlp");

const noGuard = () => {};

// Claude CodeがSessionEndのhook全体に与える時間（ms）の変数。既定は1500で、pluginのhookの`timeout`は延ばさないため、
// `harnessforce login`がuser settingsの`env`へ書き、pluginのhookはこの範囲で終了を待たせる。
export const SESSION_END_TIMEOUT_ENV =
	"CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS";
// `harnessforce login`が書く値。hookが4.8秒まで待ち、起動と終了の余裕を残せる長さである。
export const SESSION_END_TIMEOUT_MS = "6000";

// correlation.md「送信の健全性」のテレメトリの設定。managed settingsのfileの値を、無ければuser settingsの値を使う。
// repositoryのsettingsが止める値は、一覧が記載されておらず判定しない。
export async function isTelemetryConfigured(options: {
	userSettingsPath: string;
	managedDir: string;
}): Promise<boolean> {
	const managed = await readManagedEnv(options.managedDir, NAMES);
	const settings = await readJsonObjectFile(
		options.userSettingsPath,
		noGuard,
	).catch(() => undefined);
	const userEnv = isObject(settings?.env) ? settings.env : {};
	const isEachSet = NAMES.every((name) => {
		const value = managed[name] ?? userEnv[name];
		return typeof value === "string" && EXPECTED[name](value);
	});
	return isEachSet && typeof settings?.otelHeadersHelper === "string";
}

export type HelperState = HelperForm | "unresolved";

// correlation.md「送信の健全性」の`otelHeadersHelper`の起動。user settingsの値が`harnessforce login`の書く形でなければundefined。
export async function otelHeadersHelperState(options: {
	userSettingsPath: string;
	context: FixedCliContext;
	lookup: LookupContext;
}): Promise<HelperState | undefined> {
	const settings = await readJsonObjectFile(
		options.userSettingsPath,
		noGuard,
	).catch(() => undefined);
	const form = helperFormOf(settings?.otelHeadersHelper, options.context);
	if (form === undefined) return undefined;
	const isRunnable =
		form === "fixed"
			? await isFixedLauncherRunnable(options.context)
			: (await findCommand("harnessforce", options.lookup)) !== undefined;
	return isRunnable ? form : "unresolved";
}
