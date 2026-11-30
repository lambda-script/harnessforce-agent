import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readManagedEnv } from "@harnessforce/agent-core/managed";
import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import { readSendContent } from "./config/device-settings.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
} from "./credentials/keychain.js";
import { readSettingsEnv } from "./destinations.js";
import { helperDestinations } from "./shared/codex-config.js";
import { userSettingsPath } from "./shared/settings.js";

// keyを付けて送られうる送信先（correlation.md「CLI」の送信先の固定）。
const DESTINATION_VARIABLES = [
	"HARNESSFORCE_ENDPOINT",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
	"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
	"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
	"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
] as const;
// 送信先の値はrepositoryが書いたものでありうるため、含めない。
const WITHHELD = "harnessforce: user key withheld (destination not verified)\n";

// correlation.md「CLI」の終了コード。hookはこれで表示する文言を選ぶ（correlation.md「送信の健全性」）。
const EXIT_KEY_MISSING = 3;
const EXIT_WITHHELD = 4;
const EXIT_FAILED = 1;

type KeySelection =
	// 利用者用のkeyは、読んだkeychainとWorkspaceを持つ。移す処理が保存先の判定を繰り返さないためである。
	| {
			kind: "key";
			key: string;
			user?: { keychain: Keychain; workspaceId: string };
	  }
	| { kind: "missing" }
	| { kind: "withheld" }
	| { kind: "failed" };

// correlation.md「CLI」の`harnessforce otel-headers`。Claude Codeの`otelHeadersHelper`とpluginのhookが起動する。
// keyが得られない場合はstdoutへ何も出力せず失敗し、Claude Codeが利用者へ通知する。
// kernelのkeyringから読んだ利用者用のkeyは、出力の後にSecret Serviceへ移す。hookは1秒で打ち切るため、hookからの起動では移さない。
export async function otelHeaders(
	env: Env,
	managedDir: string,
	keychain: Keychain,
	stdout: (text: string) => void,
	stderr: (text: string) => void,
	endStdout: () => Promise<void>,
): Promise<number> {
	return respond(selectKey(env, managedDir, keychain), env, {
		stdout,
		stderr,
		endStdout,
	});
}

export type CodexOtelHeadersDeps = {
	env: Env;
	homeDir: string;
	// Codexはuser層のhelperを`CODEX_HOME`を現在のdirectoryとして起動する。
	cwd: string;
	keychain: Keychain;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	endStdout: () => Promise<void>;
};

// correlation.md「Codexのheaders helper」の`harnessforce otel-headers --agent codex`。Codexの`[otel].headers_helper`が起動する。
// Codexはhelperが失敗すると成功するまでそのexporterの送信を止めるため、終了コードは`harnessforce otel-headers`と同じとする。
export function codexOtelHeaders(deps: CodexOtelHeadersDeps): Promise<number> {
	return respond(selectCodexKey(deps), deps.env, deps, async () => ({
		"Harnessforce-Send-Content": await sendContentHeader(deps.homeDir),
	}));
}

// `harnessforce config get send-content`と同じ規則で読む。読めない設定は、`harnessforce login`と同じく送らない指示とし、
// keyは出力する。helperが失敗するとCodexはlogsとtracesの送信をすべて止めるためである。
async function sendContentHeader(homeDir: string): Promise<"on" | "off"> {
	return (await readSendContent(homeDir)) === true ? "on" : "off";
}

type Output = Pick<CodexOtelHeadersDeps, "stdout" | "stderr" | "endStdout">;

async function respond(
	selecting: Promise<KeySelection>,
	env: Env,
	{ stdout, stderr, endStdout }: Output,
	extraHeaders: () => Promise<Record<string, string>> = async () => ({}),
): Promise<number> {
	const selection = await selecting.catch(
		(): KeySelection => ({ kind: "failed" }),
	);
	if (selection.kind === "withheld") {
		stderr(WITHHELD);
		return EXIT_WITHHELD;
	}
	if (selection.kind === "missing") return EXIT_KEY_MISSING;
	if (selection.kind === "failed") return EXIT_FAILED;
	stdout(
		`${JSON.stringify({
			Authorization: `Bearer ${selection.key}`,
			...(await extraHeaders()),
		})}\n`,
	);
	const { user } = selection;
	if (user && !env.HARNESSFORCE_NO_MIGRATE) {
		await endStdout();
		await user.keychain.migrateFromKernel?.(user.workspaceId).catch(() => {});
	}
	return 0;
}

const KEYCHAIN_READ_TIMEOUT_MS = 1_000;

async function selectKey(
	env: Env,
	managedDir: string,
	unlimited: Keychain,
): Promise<KeySelection> {
	// managed settingsのfileが配るWorkspace用のkeyを優先し、テレメトリとsession registrationのkeyを揃える。
	// processの環境変数はrepositoryのsettingsが書けるため、Workspace用のkeyには使わない。
	const managed = await readManagedEnv(managedDir, [
		"HARNESSFORCE_INGEST_KEY",
		...DESTINATION_VARIABLES,
	]);
	if (managed.HARNESSFORCE_INGEST_KEY) {
		// v2.1.282より前のClaude Codeでは、fileが配らない送信先の変数をrepositoryが書ける。
		// 拒否してもhookが選ぶkeyと揃えるため、利用者用のkeyへ切り替えない。
		const shippedOrigins = DESTINATION_VARIABLES.map(
			(name) => parseAllowedUrl(managed[name])?.origin,
		).filter((origin) => origin !== undefined);
		return isShippedDestination(env, shippedOrigins)
			? { kind: "key", key: managed.HARNESSFORCE_INGEST_KEY }
			: { kind: "withheld" };
	}
	const workspaceId = env.HARNESSFORCE_WORKSPACE_ID;
	if (!workspaceId) return { kind: "missing" };
	// hookはこのprocessを1秒で打ち切る（correlation.md「実行環境」）。解錠の確認を待つ操作もその時間で止める。
	const keychain = unlimited.withTimeout(KEYCHAIN_READ_TIMEOUT_MS);
	if (!(await keychain.isAvailable())) return { kind: "failed" };
	const key = await keychain.get(ingestKeyAccount(workspaceId));
	if (!key) return { kind: "missing" };
	const pinnedOrigin = await keychain.get(ingestOriginAccount(workspaceId));
	return pinnedOrigin && isPinnedDestination(env, pinnedOrigin)
		? { kind: "key", key, user: { keychain, workspaceId } }
		: { kind: "withheld" };
}

// Codexがhelperのprocessへどの環境変数を渡すかは確かめられていないため、Workspaceはuser settingsからも読む。
// managed settingsのWorkspace用のkeyは使わない。
async function selectCodexKey({
	env,
	homeDir,
	cwd,
	keychain: unlimited,
}: CodexOtelHeadersDeps): Promise<KeySelection> {
	const workspaceId =
		env.HARNESSFORCE_WORKSPACE_ID ||
		(await readSettingsEnv(userSettingsPath(env, homeDir)))
			.HARNESSFORCE_WORKSPACE_ID;
	if (!workspaceId) return { kind: "missing" };
	// Codexでもkeychainの読み出しは1秒を上限とする（correlation.md「Claude CodeとCodexの差」の送信のkey）。
	const keychain = unlimited.withTimeout(KEYCHAIN_READ_TIMEOUT_MS);
	if (!(await keychain.isAvailable())) return { kind: "failed" };
	const key = await keychain.get(ingestKeyAccount(workspaceId));
	if (!key) return { kind: "missing" };
	const pinnedOrigin = await keychain.get(ingestOriginAccount(workspaceId));
	const config = await readFile(join(cwd, "config.toml"), "utf8").catch(
		() => undefined,
	);
	const destinations =
		config === undefined ? [undefined] : helperDestinations(config, env);
	// helperのheaderはOTLP/HTTPのすべてのexporterに付くため、keyが届きうる送信先をすべて確かめる。
	const isPinned =
		pinnedOrigin !== undefined &&
		destinations.length > 0 &&
		destinations.every(
			(value) => parseAllowedUrl(value)?.origin === pinnedOrigin,
		);
	return isPinned
		? { kind: "key", key, user: { keychain, workspaceId } }
		: { kind: "withheld" };
}

// projectのsettingsのenvはuser settingsより優先されるため、repositoryが送信先を書き換えて利用者用のkeyを受け取ることを防ぐ。
function isPinnedDestination(env: Env, pinnedOrigin: string): boolean {
	return destinationsOf(env).every(
		(value) => parseAllowedUrl(value)?.origin === pinnedOrigin,
	);
}

// 組織がfileの`OTEL_EXPORTER_OTLP_*ENDPOINT`で自前のcollectorへ送る構成を壊さないため、`HARNESSFORCE_ENDPOINT`だけとは比べない。
function isShippedDestination(env: Env, shippedOrigins: string[]): boolean {
	return destinationsOf(env).every((value) => {
		const origin = parseAllowedUrl(value)?.origin;
		return origin !== undefined && shippedOrigins.includes(origin);
	});
}

// otelHeadersHelperのprocessに渡る環境変数は記載されていない。変数が無ければOTLPの送信先はrepositoryが変えられないため、確かめずに出す。
function destinationsOf(env: Env): string[] {
	return DESTINATION_VARIABLES.map((name) => env[name]).filter(
		(value): value is string => Boolean(value),
	);
}
