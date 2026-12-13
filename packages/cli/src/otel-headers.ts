import { readManagedEnv } from "@harnessforce/agent-core/managed";
import type { Env } from "@harnessforce/agent-core/types";
import { parseAllowedUrl } from "@harnessforce/agent-core/url";
import type { AgentProcess } from "./allow/agent-process.js";
import {
	EXIT_KEY_MISSING,
	EXIT_NOT_ALLOWED,
	EXIT_WITHHELD,
	recordPluginWithoutVersion,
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
import { readScopedSettings, sendContentOf } from "./config/scopes.js";
import type { Keychain } from "./credentials/keychain.js";
import { CONTENT_ENV_NAMES } from "./shared/login-settings.js";

// correlation.md「CLI」の終了コード。hookはこれで表示する文言を選ぶ（correlation.md「送信の健全性」）。
const EXIT_FAILED = 1;

// 変数の名前だけを示す。値はrepositoryが書いたものでありうる。
const CONTENT_WITHHELD_LINE =
	"harnessforce: user key withheld (OTEL_LOG_* turns on content that send-content off does not send)\n";

type KeySelection =
	// 利用者用のkeyは、読んだkeychainとWorkspaceを持つ。移す処理が保存先の判定を繰り返さないためである。
	| {
			kind: "key";
			key: string;
			user?: { keychain: Keychain; workspaceId: string };
	  }
	| { kind: "missing" }
	| { kind: "withheld" }
	// 本文を送らないと選んだ端末で、Claude Codeの本文の変数が有効。
	| { kind: "contentWithheld" }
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
	await recordPluginWithoutVersion(deps.env, deps.homeDir).catch(() => {});
	return respond(selectKey(deps), deps.env, deps);
}

type Output = Pick<OtelHeadersDeps, "stdout" | "stderr" | "endStdout">;

// correlation.md「CLI」: login済みのWorkspaceが無い場合は、keyが無い場合と同じ終了コードで終わる。
const exitOfRefusal = (decision: Decision) =>
	decision.result === "not_logged_in" ? EXIT_KEY_MISSING : EXIT_NOT_ALLOWED;

async function respond(
	selecting: Promise<KeySelection>,
	env: Env,
	{ stdout, stderr, endStdout }: Output,
): Promise<number> {
	const selection = await selecting.catch(
		(): KeySelection => ({ kind: "failed" }),
	);
	if (selection.kind === "withheld") {
		stderr(WITHHELD_LINE);
		return EXIT_WITHHELD;
	}
	if (selection.kind === "contentWithheld") {
		stderr(CONTENT_WITHHELD_LINE);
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
		})}\n`,
	);
	const { user } = selection;
	if (user && !env.HARNESSFORCE_NO_MIGRATE) {
		await endStdout();
		await user.keychain.migrateFromKernel?.(user.workspaceId).catch(() => {});
	}
	return 0;
}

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
		if (!isShippedDestination(env, shippedOrigins)) return { kind: "withheld" };
		// 本文の選択は、repositoryの判定と違い、Workspace用のkeyで送る端末にも当てる。
		if (await turnsOnUnsentContent(deps)) return { kind: "contentWithheld" };
		return { kind: "key", key: managed.HARNESSFORCE_INGEST_KEY };
	}
	const decision = await decideForAgentProcess(deps, {
		agent: "claude_code",
		cwd: deps.cwd,
		process: await deps.agentProcess().catch(() => undefined),
	});
	const { workspaceId } = decision;
	if (decision.result !== "send" || workspaceId === undefined)
		return { kind: "refused", decision };
	if (await turnsOnUnsentContent(deps)) return { kind: "contentWithheld" };
	const key = await readUserKey(env, deps.keychain, workspaceId);
	return key.kind === "key" ? { kind: "key", key: key.key, user: key } : key;
}

// 組織がfileの`OTEL_EXPORTER_OTLP_*ENDPOINT`で自前のcollectorへ送る構成を壊さないため、`HARNESSFORCE_ENDPOINT`だけとは比べない。
function isShippedDestination(env: Env, shippedOrigins: string[]): boolean {
	return destinationsOf(env).every((value) => {
		const origin = parseAllowedUrl(value)?.origin;
		return origin !== undefined && shippedOrigins.includes(origin);
	});
}

// Claude Codeの本文の変数を無効と読む値。ほかの値は、Claude Codeが有効と読む書き方が版で変わっても本文を出さないよう、有効とする。
const CONTENT_OFF_VALUES: ReadonlySet<string> = new Set([
	"",
	"0",
	"false",
	"no",
	"off",
]);

// loginが書かない`OTEL_LOG_RAW_API_BODIES`も、APIの要求と応答の本文を運ぶため確かめる。
const CHECKED_CONTENT_ENV = [
	...CONTENT_ENV_NAMES,
	"OTEL_LOG_RAW_API_BODIES",
] as const;

// privacy-and-retention.md「本文の送信の設定」: Claude Codeは本文をingestへ直接送り、本文を止めるのは`harnessforce login`が
// user settingsへ書く`0`だけである。repositoryのsettingsとshellの環境変数はそれを上書きしうるため、helperのprocessに渡った値で
// 確かめ、本文を送らないと選んだ端末ではkeyを出さない。managed settingsが配る変数は、端末の選択より優先される組織の決定として除く。
async function turnsOnUnsentContent(deps: OtelHeadersDeps): Promise<boolean> {
	const sendContent = await readScopedSettings(
		deps.homeDir,
		"claude_code",
		deps.env,
	).then(sendContentOf, () => "unreadable" as const);
	if (sendContent === true) return false;
	const managed = await readManagedEnv(deps.managedDir, CHECKED_CONTENT_ENV);
	return CHECKED_CONTENT_ENV.some(
		(name) =>
			managed[name] === undefined &&
			!CONTENT_OFF_VALUES.has((deps.env[name] ?? "").trim().toLowerCase()),
	);
}
