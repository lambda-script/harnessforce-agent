import type { RequestFailure } from "./http.js";
import type { ContentSettings } from "./login-settings.js";
import { printable } from "./terminal.js";

// correlation.md「CLI」の確かめる順の終端。ログインしていないことと接続先の違いを別の文言にし、何をすべきかを分ける。
export const NOT_LOGGED_IN_MESSAGE =
	"You are not logged in to Harnessforce. Run `harnessforce login`";
export const DESTINATION_MISMATCH_MESSAGE =
	"The Harnessforce destination differs from the one saved by `harnessforce login`. Run `harnessforce login` again";

// correlation.md「CLI」の`harnessforce login`、control-plane.md「IngestKey と ApiToken」、telemetry-pipeline.mdが定める文言。
export const LOGIN_MESSAGES = {
	success:
		"Connected to Harnessforce. Restart Claude Code to apply the settings",
	// 手順8の最後の行。成功の後に利用者が次に打つcommandを1つだけ示す。
	next: "Next: run `harnessforce import` to send your past sessions",
	// client-collection-control.md「loginが聞くこと、書くもの」: 対話できない端末で構成が決まらない。何も書かずに終える。
	presetMissing:
		"Choose what this machine sends before logging in: answer the question of `harnessforce login` in a terminal, or pass `--preset metadata|team` (with `--projects <key,...>` when the Workspace has more than one Project). Nothing was sent to Harnessforce",
	// client-collection-control.md「config directoryごとの設定」: scopeは端末の構成を狭めるため、端末の構成が先に要る。
	targetNeedsPreset:
		"Choose this machine's preset before logging in one agent: run `harnessforce login` without `--agent` first. Nothing was sent to Harnessforce",
	targetAgentNotSelected:
		"This machine does not send this agent. Add it with `harnessforce config set agents <agents>` first. Nothing was sent to Harnessforce",
	// client-collection-control.md「非対話の導入と、組織が配る構成」。
	presetNotManaged:
		"This machine's organization allows only the preset in /etc/harnessforce/managed.json. Choose that preset. Nothing was sent to Harnessforce",
	managedFileInvalid:
		"/etc/harnessforce/managed.json cannot be read, so no preset can be chosen until it is fixed. Ask the administrator who placed it to fix it. Nothing was sent to Harnessforce",
	projectsUnreadable:
		"Could not read the Projects of the Workspace, so no preset or Projects were chosen and no agent settings were written. Run `harnessforce login` again",
	// 同「setupが聞くこと」: Projectが無いWorkspaceでは構成だけを選び、何も送らない。
	noProject:
		"This Workspace has no Project with a repository yet, so this machine sends nothing. After a repository is assigned to a Project, run `harnessforce config add include-project <project key>`",
	// `--connect-only`: 接続だけを済ませ、agentの設定はまだ書いていない。
	connected:
		"Connected to Harnessforce. No agent settings were written yet: choose a preset below, then run `harnessforce login --preset <name>` (with `--projects <key,...>` when the Workspace has more than one Project)",
	notNow:
		"No preset was chosen, so this machine sends nothing. Run `harnessforce login` again to choose one",
	// 手順2: ブラウザが開いたかによらず、何を待っているか、どこで操作するか、いつまで待つか、どう止めるかを示す。
	opening:
		"Opening the Harnessforce login page in your browser. If it does not open, visit this URL:",
	waiting:
		"Waiting for you to log in (up to 5 minutes). Press Ctrl+C to cancel.",
	browserFailed: "Could not open a browser. Open the URL above to log in.",
	deviceSettingsUnreadable:
		"Cannot read the device settings (`~/.harnessforce/config.json`), so content is not sent",
	mcpPluginInstallFailed:
		"The MCP server is on, but the harnessforce-mcp plugin could not be installed in Claude Code, so Claude Code has no MCP tools yet. Claude Code downloads the plugin from GitHub and npm. Check the network and proxy of this machine, then run `harnessforce config set mcp on`",
	// 書いたsettingsの固定を、Claude Codeが取得済みのmarketplaceの写しへ当てられなかった。写しは古いrefのまま使われる。
	claudeMarketplaceNotSynced:
		"Wrote the Claude Code settings, but could not apply them to the copy of the Harnessforce marketplace Claude Code has. Run `harnessforce config set plugin-auto-update` with on or off to apply them",
	// client-updates.md「Claude Codeのplugin」: 自動更新を有効にしたことと、止める手段を示す。
	pluginAutoUpdateOn:
		"Automatic updates for the Harnessforce plugin are on. To turn them off, run `harnessforce config set plugin-auto-update off` or use /plugin",
	pluginPinSkipped:
		"Could not look up the Harnessforce plugin release to pin Claude Code to (from `claude plugin list`, npm and GitHub), so its version is not pinned. Run `harnessforce config set plugin-auto-update off` to pin it once they can be reached",
	codexPinFailed:
		"Could not pin the Harnessforce plugin for Codex because `codex plugin marketplace remove harnessforce-agent` failed",
	invalidUrl: "The connection URL is invalid",
	keychainUnavailable:
		"The OS keychain is unavailable, so the ingest key cannot be saved",
	// Linuxで両方の保存先が使えなかったときだけ、keychainを使えない文言に続ける。
	linuxKeychainUnavailable:
		"Neither the Secret Service (GNOME Keyring or KWallet) nor the kernel keyring is available. In containers and CI, ask an Owner or Admin to distribute a Workspace ingest key through managed settings",
	// Linuxで両方の保存先を使えない理由に`keyctl`の欠如を含むとき、上の文言に続ける。
	installKeyutils:
		"Install keyutils (keyctl) or start a Secret Service provider such as GNOME Keyring",
	waitingForSecretService:
		"Waiting for the Secret Service unlock prompt (up to 60 seconds)",
	savedToKernelKeyring:
		"The Secret Service is unavailable, so the ingest key was saved in the kernel keyring. It is lost on reboot or after a period of disuse. If it disappears, run `harnessforce login` again",
	tooManyKeys:
		"There are too many ingest keys in the keychain, so `harnessforce login` cannot run",
	tooManyCredentials:
		"There are too many ingest keys or login entries in the keychain, so `harnessforce login` cannot run",
	settingsUnreadable: "Cannot read the Claude Code user settings",
	// 送信を決める鍵と宛先を書けない端末では、keyを発行する前に止める。
	deviceSettingsUnwritable:
		"Cannot read or write the device settings (`~/.harnessforce/config.json`). Fix or remove the file, then run `harnessforce login` again",
	// 他のharnessforce（hookを含む）が`config.json`を書いていて待ちきれなかった。fileは壊れていないので、直させない。
	deviceSettingsBusy:
		"Another harnessforce command is writing the device settings (`~/.harnessforce/config.json`). Run `harnessforce login` again",
	listenFailed: "Could not start waiting for the login",
	timeout: "The login did not complete in time. Run `harnessforce login` again",
	accessDenied: "The login was denied",
	noWorkspace:
		"You are not a member of any Workspace. Create a Workspace or accept an invitation, then run `harnessforce login` again",
	loginFailed: "The login failed. Run `harnessforce login` again",
	viewer:
		"The view-only role cannot issue an ingest key. Contact a Workspace administrator",
	limitOwnerAdmin:
		"The number of active ingest keys has reached the limit. Ask members to revoke unused keys in My ingest keys on their account page",
	limitMember:
		"The ingest key limit has been reached. Contact a Workspace administrator",
	gateUnavailable:
		"Could not apply the change on the receiving side. Nothing was changed. Try again",
	saveFailed: "Could not save the ingest key. Run `harnessforce login` again",
	forwarderAuthorityReplaced:
		"The local forwarder certificate was recreated. Restart any running Codex so that it sends to the forwarder again",
	codexRetiredHelper:
		"This Codex configuration was written by an older harnessforce and sends nothing. Run `harnessforce login` to point Codex at the local forwarder",
	codexSaveFailed:
		"Could not write the Codex configuration. Run `harnessforce login` again",
	contentNotStored:
		"This workspace does not store content, so sending content was not enabled. An owner or admin can turn it on under Collection & retention in the workspace settings, then run `harnessforce config set send-content on` again",
	contentNotSent:
		"Content is not sent from this machine. Run `harnessforce config set send-content on` to send it",
	// client-collection-control.md「loginが聞くこと、書くもの」: 書く前と`--dry-run`の差分。
	dryRun:
		"harnessforce login would write the following (dry run, nothing was written):",
	noChanges: "No settings change",
	// 書く前に他のprocessがfileを書き換えたので、今の内容から求め直した差分を続けて示す。
	replanned:
		"A settings file changed while logging in, so harnessforce login will write the following instead:",
} as const;

// correlation.md「CLI」の手順2から4: loginの要求が使える応答を得られなかった。原因が端末の通信、server、拒否のどれかで、
// 次の行動を分ける。応答の本文とURLは、codeやtokenを含みうるため示さない。
export function loginRequestFailedMessage(failure: RequestFailure): string {
	switch (failure.kind) {
		case "unreachable":
			return "Could not reach Harnessforce from this machine. Check the network connection, VPN and proxy, then run `harnessforce login` again";
		case "server_error":
			return `Harnessforce could not complete the login because of a problem on its side (HTTP ${failure.status}). The settings and keys on this machine were not changed. Wait a few minutes, then run \`harnessforce login\` again`;
		case "rejected":
			return failure.status === 429
				? "Harnessforce refused the login because of too many requests (HTTP 429). Wait a minute, then run `harnessforce login` again"
				: `Harnessforce refused the login (HTTP ${failure.status}). The settings and keys on this machine were not changed. Update the CLI with \`npm install -g @harnessforce/cli@latest\`, then run \`harnessforce login\` again. If it is refused again, contact a Workspace administrator`;
		case "unusable":
			return "This version of the CLI cannot use the answer Harnessforce returned. Update the CLI with `npm install -g @harnessforce/cli@latest`, then run `harnessforce login` again";
	}
}

// 対話できない端末で、選ばれていない項目のflagを示す。
// 2つ以上のProjectを持つWorkspaceで、送るProjectを渡されなかった。接続は済んでいる。
export const projectsMissingMessage = (projects: readonly { key: string }[]) =>
	`This Workspace has more than one Project. Run \`harnessforce login --preset <name> --projects <key,...>\` with the keys of the Projects to send (${projects.map((project) => printable(project.key)).join(", ")}). Nothing is sent until you choose`;

export const unknownProjectsMessage = (
	keys: readonly string[],
	projects: readonly { key: string }[],
) =>
	`${keys.length > 0 ? `No Project has the key ${keys.map(printable).join(", ")}` : "`--projects` names no Project"}. The Projects of this Workspace: ${projects.map((project) => printable(project.key)).join(", ") || "none"}. No agent settings were written`;

// 利用者が別の値にしたため書かなかった、送信に要る値。
export const userValueMessage = (file: string, key: string, expected: string) =>
	`${file}: ${key} is set to a value that is not Harnessforce's, so it was left as is. To send to Harnessforce, set it to ${JSON.stringify(expected)}`;

// 書く前の差分がHarnessforceの値以外を変える。何も書かずに終える。
export const foreignChangeMessage = (file: string, keys: readonly string[]) =>
	`harnessforce login would change settings that are not Harnessforce's in ${file} (${keys.join(", ")}), so nothing was written. Report this at https://github.com/lambda-script/harnessforce-agent/issues`;

// 内容を求めてから書くまでの間に、他のprocessが書き換えた。keyは保存済みで、もう一度loginすれば今の内容から書く。
export const changedMeanwhileMessage = (file: string) =>
	`${file} changed while harnessforce login was running, so no settings file was written. Run \`harnessforce login\` again`;

// 手順8: Codexの`config.toml`を書いた後の案内。trustは利用者の操作で、`harnessforce login`は代行できない。
// KWalletは解錠の確認を1つずつ順に出すため、前の確認が他のwindowの後ろで答えられずに残ると、loginの確認は表示されない。
export const kwalletUnlockHint = (walletLabel = "kdewallet") =>
	`KWallet asks for the password of the wallet "${walletLabel}" in a "KDE Wallet Service" window. If no window appears, an earlier request may be waiting behind other windows: answer that window, or log out and back in, then run \`harnessforce login\` again`;

// pinVersionは、pluginを固定する端末でpluginを入れる案内に付ける`--ref`の版（nullは最新版を読めなかった）。
export const codexNotes = (configPath: string, pinVersion?: string | null) =>
	[
		`Wrote the Codex configuration (${configPath}). Restart Codex to apply it`,
		"Codex hooks do not run until you trust them in Codex's /hooks. Trust the harnessforce SessionStart, UserPromptSubmit, SubagentStart, PostToolUse, and Stop hooks in /hooks",
		// correlation.md「Codexのplugin」: skillはClaude Codeと同じpluginで届く。Claude Codeの`/plugin install`と同じく利用者が入れる。
		`To let Codex record sessions on Issues, install the Harnessforce plugin: run \`codex plugin marketplace add lambda-script/harnessforce-agent${pinVersion === undefined ? "" : ` --ref @harnessforce/claude-code-plugin@${pinVersion ?? "<version>"}`}\` and \`codex plugin add harnessforce@harnessforce-agent\``,
		// client-updates.md「Codexのplugin」: Codexのmarketplaceの更新を切り替える設定は効かず、止める手段はrefの固定だけ。
		// 起動時の入れ直しは0.172.0で確かめた事実として示し、他の版の動きを約束しない。
		"To pin the Harnessforce plugin for Codex, run `codex plugin marketplace remove harnessforce-agent`, then `codex plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@<version>` with the version that `codex plugin list` shows (in our check, Codex 0.172.0 reinstalled the plugin at startup after the marketplace changed)",
	].join("\n");

// 通信できない端末では、npmの再試行で上限まで待つ。止まったと思わせない。
export const MCP_PLUGIN_INSTALLING =
	"Installing the harnessforce-mcp plugin in Claude Code (up to 2 minutes)";

export type LoginMessage = keyof typeof LOGIN_MESSAGES;

// client-collection-control.md「端末の選択」: `remove`の後の`add`が失敗した場合は、実行し直すcommandを示す。
export const codexAddFailedLine = (retry: string) =>
	`Could not add the Harnessforce marketplace back to Codex. Run \`${retry}\``;

// correlation.md「CLI」の手順6「退役した利用枠のstatusLineの修復」の1行。
export const retiredStatusLineRestoredMessage = (backupPath: string) =>
	`Restored the Claude Code status line that the retired \`harnessforce usage-limits\` command had replaced. The previous settings are backed up at ${backupPath}`;
export const retiredStatusLineRemovedMessage = (backupPath: string) =>
	`Removed the Claude Code status line of the retired \`harnessforce usage-limits\` command because the status line it replaced was not recorded. The previous settings are backed up at ${backupPath}`;
export const retiredStatusLineBackupFailedMessage =
	"Could not back up the Claude Code user settings, so the status line left by the retired `harnessforce usage-limits` command was not changed. Run `harnessforce login` again to retry";

// correlation.md「CLI」の手順8: 割り当てたrepositoryが無い間の最後の行。手順2か3の画面のURLが分からなければ場所だけを示す。
export const assignRepositoriesNextMessage = (url: string | undefined) =>
	`Next: once repositories are assigned to a project ${url === undefined ? "in Harnessforce" : `at ${url}`}, run \`harnessforce import\` to send your past sessions`;

// buildの既定以外の接続先へ向けたときに、利用者が気づくための1行。
export const nonDefaultConnectionMessage = (url: string) =>
	`Connecting to ${url} (not the default production endpoint)`;

// portを確保できなかったときの文言。既定の8080は一般的なHTTPのportで衝突しやすいため、
// 使えなかったportと`harnessforce login --port`の逃げ道を示す（correlation.md「CLI」）。
export const listenFailedMessage = (port: number) =>
	`${LOGIN_MESSAGES.listenFailed}. Stop the process using port ${port}, or specify another port with \`harnessforce login --port\``;

// keychainが使えるかを確かめて使えなかったときの文言。Linuxでは両方の保存先が使えない理由と逃げ道を続ける（correlation.md「実行環境」）。
export const keychainUnavailableMessage = (
	keychain: { unavailableHint?: string },
	message: string = LOGIN_MESSAGES.keychainUnavailable,
) =>
	keychain.unavailableHint
		? `${message}. ${keychain.unavailableHint}`
		: message;

export const CONTENT_READERS = {
	all_members: "Everyone in the workspace can read it",
	owners_admins_and_sender: "Owners, admins and you can read it",
	sender_only: "Within the workspace, only you can read it",
} as const;

// correlation.md「端末の本文の送信の設定」の「`on`を適用した」: `1`にした区分、読める人、保持期間を示す。
export function contentEnabledMessage(content: ContentSettings): string {
	const categories = [
		...(content.isPromptsStored ? ["the prompts you type"] : []),
		...(content.isModelAndToolsStored
			? ["model responses and tool input and output"]
			: []),
	].join(", ");
	return `Sending ${categories} is now enabled. Values that match known patterns for secrets and personal information are masked, but not everything can be detected. ${CONTENT_READERS[content.visibility]}. It is deleted after ${content.retentionDays} days. To stop sending it, run \`harnessforce config set send-content off\`.`;
}

export function recordingsEnabledMessage(content: ContentSettings): string {
	const off =
		"To stop sending them, run `harnessforce config set send-recordings off`.";
	if (!content.isModelAndToolsStored)
		return `send-recordings is on, but this Workspace does not store model and tool content, so it discards recordings until an owner or admin turns that on. ${off}`;
	return `Sending recordings of the verification browser is now enabled. The recordings include the text on the pages, the console output (including uncaught errors) and the URLs of requests. Only the values in input fields and the page text matched by recording.mask are masked; nothing in the console output is. ${CONTENT_READERS[content.visibility]}. It is deleted after ${content.retentionDays} days. ${off}`;
}

// correlation.md「端末の本文の送信の設定」が定める文言。
export const CONFIG_MESSAGES = {
	usage:
		"Usage: harnessforce config preset [metadata|team], harnessforce config get|set send-content|send-recordings|require-link|omit-config-and-usage|mcp [on|off], harnessforce config get|set session-context [none|minimal|full], harnessforce config get|set agents [claude_code,codex], harnessforce config get|set repository-rules [on|off], harnessforce config get|set plugin-auto-update [on|off], or harnessforce config add|remove include-project <project key> | exclude-repository <owner/name>",
	notChanged:
		"Cannot read the device settings (`~/.harnessforce/config.json`), so the setting was not changed",
	saveFailed: "Could not save the device settings",
	onWithoutPreset:
		"send-content is saved as on, but no preset is chosen on this machine, so it sends nothing. Choose one with `harnessforce config preset metadata|team`",
	// Codexはtool_resultのlog eventへ引数と出力を載せ、log_user_promptやlog_agent_responsesでは止まらない。
	// 転送口がforward/attributes.tsの規則で送信前に落とす。
	recordingsOff: "Recordings are no longer sent from this machine",
	recordingsNotRead:
		"The workspace settings could not be read, so send-recordings was not turned on. Run `harnessforce config set send-recordings on` again",
	off: "Content is no longer sent from this machine. Codex still emits tool arguments and output, but Harnessforce's local forwarder removes them before sending. Restart Claude Code and Codex to apply",
	// managed settingsは本人が上書きできないため、端末の設定だけでは決まらないことを示す。
	managed:
		"Your organization's managed settings also set whether content is sent, and they override this machine's setting. Ask your administrator to change them",
	savedForLogin:
		"Saved. Content will be sent after you run `harnessforce login`",
	restart: "Restart Claude Code and Codex to apply",
	loginExpired: "Your login has expired. Run `harnessforce login`",
	notRead:
		"Saved, but the workspace settings could not be read, so content is not sent yet. Run `harnessforce config set send-content on` again",
} as const;

export const settingsWriteFailedMessage = (value: "on" | "off") =>
	`Could not write the Claude Code user settings. Run \`harnessforce config set send-content ${value}\` again`;
export const codexWriteFailedMessage = (value: "on" | "off") =>
	`Could not write the Codex configuration. Run \`harnessforce config set send-content ${value}\` again`;

// correlation.md「harnessforce logout」が定める文言。
export const LOGOUT_MESSAGES = {
	codexUnreadable: "Cannot read the Codex configuration",
	nothing:
		"You are not logged in to Harnessforce, so there is nothing to log out",
	network:
		"Could not log out because communication with Harnessforce failed. The login of this machine is still active. Run `harnessforce logout` again",
	keychainRemoveFailed:
		"Could not remove the login from the keychain. Run `harnessforce logout` again",
	settingsRemoveFailed:
		"Could not remove the Harnessforce settings. Run `harnessforce logout` again",
	success:
		"Logged out of Harnessforce. Revoked the ingest key and login of this machine and removed the Harnessforce settings. Restart Claude Code and Codex to apply",
} as const;

// 手順3: 失効できなかったWorkspaceのkeyは、利用者がAccountの「My ingest keys」で失効できる。
export const unrevokedKeyMessage = (workspaceId: string) =>
	`Could not revoke the ingest key of this machine for workspace ${workspaceId} because the login had expired or was already revoked. If the key is still listed, revoke it in My ingest keys on your account page`;

// `config.json`を他のharnessforce（hookを含む）が書いていて、待ちきれなかった。fileは壊れていない。
export const DEVICE_SETTINGS_BUSY =
	"Another harnessforce command is writing the device settings (`~/.harnessforce/config.json`). Run the command again";

// client-collection-control.md「session contextの量」: `none`を選ぶ前と選んだ後に示す1行。文言はspecの英文のとおりとする。
export const SESSION_CONTEXT_NONE_LINE =
	"With session context none, Harnessforce stops linking Sessions to Issues automatically. Sessions are linked only when you start the agent with `harnessforce run --issue`, or through pull requests.";

// catch-layers.md「Weekly limit」: 他の道具がstatusLineを書き換えた端末は、消費率を取得しないと示す。`harnessforce login`と
// `harnessforce status`が同じ1行を出す。
export const USAGE_LIMITS_REPLACED_LINE =
	"Claude Code usage limits: not collected, because something else replaced the status line Harnessforce wrapped (unless it still runs `harnessforce status-line`). `harnessforce login --usage-limits on` wraps the current one";
export const USAGE_LIMITS_NOT_WRAPPED_LINE =
	"Claude Code usage limits: not collected, because the status line is not wrapped yet. `harnessforce login` wraps it";
