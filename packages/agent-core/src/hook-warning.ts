import type { KeyKind } from "./ingest.js";

// correlation.md「hookの警告」: hookが送れない状態を、利用者へ1行で伝える文言。文言にkey、path、host、session IDを含めない。
export const UNSUPPORTED_NODE_WARNING =
	"Harnessforce hooks require Node.js 18 or later";
export const RESTART_FAILED_WARNING = "Could not restart the Harnessforce hook";
export const INVALID_ENDPOINT_WARNING =
	"The Harnessforce destination is invalid. Run `harnessforce login` again";
export const REGISTRATION_FAILED_WARNING =
	"Harnessforce session registration failed. Check your network connection";

// correlation.md「hook」の共通の規則: 401を受けたときに、選んだkeyの種類ごとに示す文言。
// Workspace用のkeyは管理者がmanaged settingsで配るもので、`harnessforce login`では直らない。
export const REVOKED_KEY_MESSAGES: Record<KeyKind, string> = {
	user: "Your ingest key has been revoked. Run `harnessforce login`",
	workspace:
		"The Workspace's ingest key has been revoked. Contact a Workspace administrator",
	plugin:
		"The ingest key in the harnessforce plugin settings has been revoked. Set a new one with `claude plugin configure harnessforce@harnessforce-agent --values-stdin`",
};

// agent-coverage.md「cloudの動作」: cloudのsessionの送信が401を受けた。agent proxyが付けるnetwork secretが環境に無い。
export const CLOUD_NETWORK_SECRET_MISSING_WARNING =
	"Harnessforce did not record this cloud session because its environment has no network secret for the Harnessforce ingest. Add one in the environment settings";

// network secretが無い環境では、agent proxyが宛先を許さずCONNECTを断り、要求はingestへ届かない（401にならない）。
export const CLOUD_INGEST_UNREACHABLE_WARNING =
	"Harnessforce could not reach its ingest from this cloud session. Add a network secret for the Harnessforce ingest in the environment settings";

// VMの起動直後は、network secretがあっても登録が送信の上限時間に間に合わないことがある。最初のpromptのhookが送り直す。
export const CLOUD_INGEST_TIMED_OUT_WARNING =
	"Harnessforce's ingest did not answer in time at the start of this cloud session. The hooks send the session again with the first prompt";

// 環境の`HARNESSFORCE_URL`がHarnessforceの環境の接続先でない。sessionのmetadataをその宛先へ出さない。
export const CLOUD_URL_NOT_HARNESSFORCE_WARNING =
	"Harnessforce did not record this cloud session because HARNESSFORCE_URL in its environment is not a Harnessforce address. Fix it in the environment settings";

// 送信が未設定のときの案内は、Claude Codeのpluginではsetup、Codexのhookではloginとする。
export const notConfiguredWarning = (agent: Agent): string =>
	agent === "claude_code"
		? "Harnessforce sending is not configured. Run `/harnessforce:setup`"
		: "Harnessforce sending is not configured. Run `harnessforce login`";

type Agent = "claude_code" | "codex";

// correlation.md「hookの警告」: Codexもheaders helperが同じkeychainからkeyを読むため、keyが無ければ登録とテレメトリの両方が止まる。
const stopped = (agent: Agent) =>
	agent === "claude_code"
		? "telemetry is not being sent"
		: "sessions are not being registered and telemetry is not being sent";

export const keyMissingWarning = (agent: Agent): string =>
	`Harnessforce cannot find your ingest key, so ${stopped(agent)}. Run \`harnessforce login\``;

export const keyUnreadableWarning = (agent: Agent): string =>
	`Harnessforce could not read your ingest key from the OS keychain, so ${
		agent === "claude_code"
			? "telemetry may not be sent"
			: "sessions may not be registered and telemetry may not be sent"
	}. Unlock the keychain or run \`harnessforce login\``;

// Codexの送信先はrepositoryの.claude/settings.jsonに左右されないため、repositoryの設定を確かめる案内を含めない。
export const DESTINATION_MISMATCH_WARNING: Record<Agent, string> = {
	claude_code:
		"Telemetry is not being sent because the Harnessforce destination differs from the one saved by `harnessforce login`. Check this repository's settings or run `harnessforce login` again",
	codex:
		"Sessions are not being registered because the Harnessforce destination differs from the one saved by `harnessforce login`. Run `harnessforce login` again",
};

// correlation.md「CLIの固定の場所」: Node.jsの版を切り替えると、版ごとに導入したCLIがPATHから消える。
export const CLI_NOT_FOUND_WARNING =
	"Harnessforce cannot find its CLI (command not found), so telemetry is not being sent. If you changed your Node.js version, run `/harnessforce:setup` again";

export const OTEL_HEADERS_HELPER_UNRUNNABLE_WARNING =
	"Claude Code cannot run the Harnessforce otelHeadersHelper (command not found), so telemetry is not being sent. If you changed your Node.js version, run `/harnessforce:setup` again";

export const TELEMETRY_NOT_CONFIGURED_WARNING =
	"Claude Code telemetry for Harnessforce is not configured. Run `harnessforce login`";

// session contextを出せない起動の失敗では、`systemMessage`だけのobjectを出す。
export const warningOnlyOutput = (message: string): string =>
	`${JSON.stringify({ systemMessage: message })}\n`;
