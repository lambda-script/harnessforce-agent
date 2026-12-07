import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readManagedEnv } from "@harnessforce/agent-core/managed";
import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import type { AgentProcess } from "./allow/agent-process.js";
import {
	EXIT_KEY_MISSING,
	EXIT_NOT_ALLOWED,
	EXIT_WITHHELD,
	WITHHELD_LINE,
} from "./allow/command.js";
import type { Decision } from "./allow/decide.js";
import { type AllowDeps, decideForAgentProcess } from "./allow/engine.js";
import { notSendingLine } from "./allow/messages.js";
import {
	DESTINATION_VARIABLES,
	destinationsOf,
	readUserKey,
} from "./allow/user-key.js";
import { readSendContent } from "./config/device-settings.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
	type Keychain,
} from "./credentials/keychain.js";
import { readSettingsEnv } from "./destinations.js";
import { helperDestinations } from "./shared/codex-config.js";
import { userSettingsPath } from "./shared/settings.js";

// correlation.md「CLI」の終了コード。hookはこれで表示する文言を選ぶ（correlation.md「送信の健全性」）。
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
	| { kind: "failed" }
	// 許可していないrepository。理由を1行でstderrへ書く。
	| { kind: "refused"; decision: Decision };

export type OtelHeadersDeps = AllowDeps & {
	managedDir: string;
	// helperのprocessの現在のdirectory（sessionを起動したdirectory）。
	cwd: string;
	// helperの祖先のagentのprocess。特定できなければundefined。
	agentProcess: () => Promise<AgentProcess | undefined>;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	endStdout: () => Promise<void>;
};

// correlation.md「CLI」の`harnessforce otel-headers`。Claude Codeの`otelHeadersHelper`とpluginのhookが起動する。
// keyが得られない場合はstdoutへ何も出力せず失敗し、Claude Codeが利用者へ通知する。
// kernelのkeyringから読んだ利用者用のkeyは、出力の後にSecret Serviceへ移す。hookは1秒で打ち切るため、hookからの起動では移さない。
// 利用者用のkeyを出す前に、現在のdirectoryのrepositoryを判定し、決めたWorkspaceのkeyだけを出す
// （client-collection-control.md「Claude Code」）。
export async function otelHeaders(deps: OtelHeadersDeps): Promise<number> {
	return respond(selectKey(deps), deps.env, deps);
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

// correlation.md「CLI」: login済みのWorkspaceが無い場合は、keyが無い場合と同じ終了コードで終わる。
const exitOfRefusal = (decision: Decision) =>
	decision.result === "not_logged_in" ? EXIT_KEY_MISSING : EXIT_NOT_ALLOWED;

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
		stderr(WITHHELD_LINE);
		return EXIT_WITHHELD;
	}
	if (selection.kind === "refused") {
		stderr(`${notSendingLine(selection.decision)}\n`);
		return exitOfRefusal(selection.decision);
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

async function selectKey(deps: OtelHeadersDeps): Promise<KeySelection> {
	const { env } = deps;
	// managed settingsのfileが配るWorkspace用のkeyを優先し、テレメトリとsession registrationのkeyを揃える。
	// processの環境変数はrepositoryのsettingsが書けるため、Workspace用のkeyには使わない。
	// Workspace用のkeyで送る端末には判定を当てない（client-collection-control.md「組織が配った端末」）。
	const managed = await readManagedEnv(deps.managedDir, [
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
	const decision = await decideForAgentProcess(deps, {
		agent: "claude_code",
		cwd: deps.cwd,
		process: await deps.agentProcess().catch(() => undefined),
	});
	const { workspaceId } = decision;
	if (decision.result !== "send" || workspaceId === undefined)
		return { kind: "refused", decision };
	const key = await readUserKey(env, deps.keychain, workspaceId);
	return key.kind === "key" ? { kind: "key", key: key.key, user: key } : key;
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

// 組織がfileの`OTEL_EXPORTER_OTLP_*ENDPOINT`で自前のcollectorへ送る構成を壊さないため、`HARNESSFORCE_ENDPOINT`だけとは比べない。
function isShippedDestination(env: Env, shippedOrigins: string[]): boolean {
	return destinationsOf(env).every((value) => {
		const origin = parseAllowedUrl(value)?.origin;
		return origin !== undefined && shippedOrigins.includes(origin);
	});
}
