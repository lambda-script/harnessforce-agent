import { isClaudeCodeCloud } from "@harnessforce/agent-core/cloud";
import { RESTART_FAILED_WARNING } from "@harnessforce/agent-core/hook-warning";
import {
	relaunchThroughEnvProxy,
	relaunchWithoutRuntimeVariables,
	type SpawnSelf,
} from "@harnessforce/agent-core/process/runtime-env";
import type { Env } from "@harnessforce/agent-core/types";
import { canInsightsSend } from "./insights/insights.js";

// keyやtokenを送るsubcommand。`harnessforce otel-headers`と`harnessforce config get`は通信を行わないため起動し直さない（correlation.md「Node.jsの実行時の変数」）。
// `harnessforce config set`は、ログイン済みかと値による分岐の前に起動し直すため、`off`とログイン済みでない場合も起動し直す。
// `harnessforce insights`は送りうる分析だけを起動し直し、通信を行わない`record`、`clear`、`schedule`、`--no-send`を付けた分析は起動し直さない。
const SENDING_COMMANDS = new Set([
	"login",
	"logout",
	"run",
	"import",
	"status",
	"hook",
	"session",
	"link",
	"recordings",
]);
const isSending = (argv: readonly string[]) =>
	SENDING_COMMANDS.has(argv[0] ?? "") ||
	(argv[0] === "config" && argv[1] === "set") ||
	// 許可の写しの取得と、`check --issue`のIssueの解決はApiTokenを送る。写しと端末の記録だけで決める判定は起動し直さない。
	(argv[0] === "allow" && argv.includes("--refresh")) ||
	(argv[0] === "check" && argv.includes("--issue")) ||
	(argv[0] === "insights" && canInsightsSend(argv.slice(1)));
const HOOK_RESTART_FAILED =
	"harnessforce: session registration skipped (restart failed)";
const RESTART_FAILED = "Could not restart harnessforce";

type RelaunchDeps = {
	platform: NodeJS.Platform;
	env: Env;
	spawnSelf: SpawnSelf;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	// Codexのcloudの動作の印があるか（agent-coverage.md「cloudの動作」）。
	isCodexCloud: () => boolean;
};

/**
 * agent-coverage.md「cloudの動作」: cloudのVMの`harnessforce collect`は、proxyとCAの変数を残し、環境のproxyを通して送る。
 * network secretはproxyを通る要求にだけ付くためである。印の無い端末と`setup`は送らないため起動し直さない。
 * 起動し直せなくてもtaskを止めない。
 */
async function relaunchCollect(
	argv: readonly string[],
	deps: RelaunchDeps,
): Promise<number | undefined> {
	if (argv[1] === "setup" || !deps.isCodexCloud()) return undefined;
	const outcome = await relaunchThroughEnvProxy({
		env: deps.env,
		spawnSelf: deps.spawnSelf,
	});
	if (outcome.kind === "not-needed") return undefined;
	return outcome.kind === "exited" ? outcome.code : 0;
}

/**
 * agent-coverage.md「cloudの動作」: Claude Codeのcloudの`harnessforce recordings upload`も、環境のproxyを通して送る。
 * 起動し直せなくてもsessionを止めない。
 */
async function relaunchCloudRecordings(
	deps: RelaunchDeps,
): Promise<number | undefined> {
	const outcome = await relaunchThroughEnvProxy({
		env: deps.env,
		spawnSelf: deps.spawnSelf,
	});
	if (outcome.kind === "not-needed") return undefined;
	if (outcome.kind === "exited") return outcome.code;
	deps.stdout("Recording not uploaded: could not restart harnessforce\n");
	return 0;
}

// 起動し直した場合はその終了コード、このprocessで続ける場合はundefinedを返す。
export async function relaunchHf(
	argv: readonly string[],
	deps: RelaunchDeps,
): Promise<number | undefined> {
	if (argv[0] === "collect") return relaunchCollect(argv, deps);
	if (argv[0] === "recordings" && isClaudeCodeCloud(deps.env))
		return relaunchCloudRecordings(deps);
	if (!isSending(argv)) return undefined;
	const outcome = await relaunchWithoutRuntimeVariables({
		platform: deps.platform,
		env: deps.env,
		stash: true,
		spawnSelf: deps.spawnSelf,
	});
	if (outcome.kind === "not-needed") return undefined;
	if (outcome.kind === "exited") return outcome.code;
	// hookはどの失敗でもsessionを止めず、常にexit 0で終える（correlation.md「hook」）。
	if (argv[0] === "hook") {
		deps.stderr(`${HOOK_RESTART_FAILED}\n`);
		// correlation.md「hookの警告」: Codexのhookは平文の警告1行だけを出す。
		deps.stdout(`${RESTART_FAILED_WARNING}\n`);
		return 0;
	}
	deps.stderr(`${RESTART_FAILED}\n`);
	return 1;
}
