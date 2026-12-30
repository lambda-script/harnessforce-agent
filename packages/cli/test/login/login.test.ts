import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "@decimalturn/toml-patch";
import {
	launcherPath,
	pointFixedCliAt,
} from "@harnessforce/agent-core/cli-location";
import { storedToken } from "@harnessforce/test-support/api-token";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it, vi } from "vitest";
import { codeChallenge } from "../../src/login/pkce.js";
import { mcpNextSteps } from "../../src/shared/mcp-guide.js";
import { mergeDeviceConfig } from "../support/allow.js";
import {
	fakeKeychain,
	PINNED_SHA,
	untouchableKeychain,
} from "../support/cli.js";
import {
	fakeBrowser,
	issued,
	makeHome,
	runLogin as runLoginWithWaiting,
	sha256,
	startCredentialsServer,
	TOKEN_EXPIRY,
} from "./harness.js";

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

// correlation.md「CLI」の`harnessforce login`が定める文言。
const M = {
	success:
		"Connected to Harnessforce. Restart Claude Code to apply the settings",
	invalidUrl: "The connection URL is invalid",
	keychain: "The OS keychain is unavailable, so the ingest key cannot be saved",
	kernelKeyring:
		"The Secret Service is unavailable, so the ingest key was saved in the kernel keyring. It is lost on reboot or after a period of disuse. If it disappears, run `harnessforce login` again",
	waiting: "Waiting for the Secret Service unlock prompt (up to 60 seconds)",
	tooManyKeys:
		"There are too many ingest keys in the keychain, so `harnessforce login` cannot run",
	tooManyCredentials:
		"There are too many ingest keys or login entries in the keychain, so `harnessforce login` cannot run",
	settings: "Cannot read the Claude Code user settings",
	deviceSettingsUnwritable:
		"Cannot read or write the device settings (`~/.harnessforce/config.json`). Fix or remove the file, then run `harnessforce login` again",
	listen: "Could not start waiting for the login",
	timeout: "The login did not complete in time. Run `harnessforce login` again",
	denied: "The login was denied",
	noWorkspace:
		"You are not a member of any Workspace. Create a Workspace or accept an invitation, then run `harnessforce login` again",
	loginFailed: "The login failed. Run `harnessforce login` again",
	viewer:
		"The view-only role cannot issue an ingest key. Contact a Workspace administrator",
	limitAdmin:
		"The number of active ingest keys has reached the limit. Ask members to revoke unused keys in My ingest keys on their account page",
	limitMember:
		"The ingest key limit has been reached. Contact a Workspace administrator",
	gate: "Could not apply the change on the receiving side. Nothing was changed. Try again",
	saveFailed: "Could not save the ingest key. Run `harnessforce login` again",
	pluginAutoUpdateOn:
		"Automatic updates for the Harnessforce plugin are on. To turn them off, run `harnessforce config set plugin-auto-update off` or use /plugin",
	contentNotStored:
		"This workspace does not store content, so sending content was not enabled. An owner or admin can turn it on under Collection & retention in the workspace settings, then run `harnessforce config set send-content on` again",
	managed:
		"Your organization's managed settings also set whether content is sent, and they override this machine's setting. Ask your administrator to change them",
	contentNotSent:
		"Content is not sent from this machine. Run `harnessforce config set send-content on` to send it",
	deviceSettingsUnreadable:
		"Cannot read the device settings (`~/.harnessforce/config.json`), so content is not sent",
	next: "Next: run `harnessforce import` to send your past sessions",
};

// correlation.md「CLI」の手順2: ブラウザを開く前にstderrへ書く3行。待ちの表示は専用のtestで確かめ、他のtestは除いて比べる。
const OPENING =
	"Opening the Harnessforce login page in your browser. If it does not open, visit this URL:";
const WAITING =
	"Waiting for you to log in (up to 5 minutes). Press Ctrl+C to cancel.";
const waitingLines = (href: string | undefined) =>
	`${OPENING}\n${href}\n${WAITING}\n`;
const WAITING_BLOCK = new RegExp(
	`${OPENING.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n[^\n]*\n${WAITING.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n`,
);
const runLogin = async (
	...args: Parameters<typeof runLoginWithWaiting>
): ReturnType<typeof runLoginWithWaiting> => {
	const result = await runLoginWithWaiting(...args);
	return { ...result, err: result.err.replace(WAITING_BLOCK, "") };
};

// correlation.md「CLI」: 使える応答を得られなかった理由ごとの文言。応答の本文とURLは含めない。
const UNREACHABLE =
	"Could not reach Harnessforce from this machine. Check the network connection, VPN and proxy, then run `harnessforce login` again";
const UNUSABLE =
	"This version of the CLI cannot use the answer Harnessforce returned. Update the CLI with `npm install -g @harnessforce/cli@latest`, then run `harnessforce login` again";
const serverError = (status: number) =>
	`Harnessforce could not complete the login because of a problem on its side (HTTP ${status}). The settings and keys on this machine were not changed. Wait a few minutes, then run \`harnessforce login\` again`;
const rejected = (status: number) =>
	`Harnessforce refused the login (HTTP ${status}). The settings and keys on this machine were not changed. Update the CLI with \`npm install -g @harnessforce/cli@latest\`, then run \`harnessforce login\` again. If it is refused again, contact a Workspace administrator`;

// Codexの`config.toml`を書いた後の案内（correlation.md「CLI」の手順8）。
const codexNotes = (home: string) =>
	[
		`Wrote the Codex configuration (${join(home, ".codex", "config.toml")}). Restart Codex to apply it`,
		"Codex hooks do not run until you trust them in Codex's /hooks. Trust the harnessforce SessionStart, UserPromptSubmit, SubagentStart, PostToolUse, and Stop hooks in /hooks",
		// correlation.md「Codexのplugin」: skillはCodexのpluginで届く。loginは代行しない。
		"To let Codex record sessions on Issues, install the Harnessforce plugin: run `codex plugin marketplace add lambda-script/harnessforce-agent` and `codex plugin add harnessforce@harnessforce-agent`",
		// correlation.md「CLI」の手順8の順序: pluginを入れる行、固定の行（client-updates.md「Codexのplugin」）。
		"To pin the Harnessforce plugin for Codex, run `codex plugin marketplace remove harnessforce-agent`, then `codex plugin marketplace add lambda-script/harnessforce-agent --ref @harnessforce/claude-code-plugin@<version>` with the version that `codex plugin list` shows (in our check, Codex 0.172.0 reinstalled the plugin at startup after the marketplace changed)",
		// 続けて、MCP serverを有効にした端末の残りの手順。このtestの端末には`claude`のcommandが無い。
		...mcpNextSteps(["claude_code", "codex"], { isInstalling: true }),
	].join("\n");
// client-updates.md「Claude Codeのplugin」: pluginの自動更新を有効にした旨を、完了の表示に続けて示す。
// 最後の行は次の1手（手順8）。
const afterContentNotice = (home: string) =>
	`${M.success}\n${M.pluginAutoUpdateOn}\n${codexNotes(home)}\n${M.next}\n`;
// 本文の案内（手順6）は、完了の表示（手順8）より前に出る。既定の応答のWorkspaceは本文を保存しない。
const finished = (home: string) =>
	`${M.contentNotStored}\n${afterContentNotice(home)}`;

const contentEnabled = (categories: string, readers: string, days = 30) =>
	`Sending ${categories} is now enabled. Values that match known patterns for secrets and personal information are masked, but not everything can be detected. ${readers}. It is deleted after ${days} days. To stop sending it, run \`harnessforce config set send-content off\`.`;

const content = (
	overrides: Partial<{
		prompts: boolean;
		model_and_tools: boolean;
		visibility: string;
		retention_days: number;
	}> = {},
) => ({ ...issued.content, ...overrides });

const NO_CONTENT_ENV = {
	OTEL_LOG_USER_PROMPTS: "0",
	OTEL_LOG_ASSISTANT_RESPONSES: "0",
	OTEL_LOG_TOOL_DETAILS: "0",
	OTEL_LOG_TOOL_CONTENT: "0",
};

const codexSaveFailed =
	"Could not write the Codex configuration. Run `harnessforce login` again";

const failed = (message: string) => ({ code: 1, out: "", err: `${message}\n` });

// portを確保できなかったときの文言。使えなかったportと`--port`の逃げ道を示す（correlation.md「CLI」）。
const listenFailed = (port: number) =>
	`${M.listen}. Stop the process using port ${port}, or specify another port with \`harnessforce login --port\``;

const EXISTING = {
	"ws1:ingest-key": "hf_ik_ws1_old",
	"ws1:api-token": storedToken("ws1", "old", TOKEN_EXPIRY),
	"ws2:ingest-key": "hf_ik_ws2_other",
	"ws2:api-token": storedToken("ws2", "other", TOKEN_EXPIRY),
};

// 応答の4つの値を、受け取ったままの文字列で保存する。
const issuedApiToken = {
	access_token: issued.access_token,
	access_token_expires_at: issued.access_token_expires_at,
	refresh_token: issued.refresh_token,
	refresh_token_expires_at: issued.refresh_token_expires_at,
};

const WRAPPED = { type: "command", command: "harnessforce status-line" };
// loginが包む前のstatusLineとして記録したもの。
const wrappedOriginal = (homeDir: string) =>
	(
		Object.values(
			JSON.parse(
				readFileSync(
					join(homeDir, ".harnessforce", "status-line.json"),
					"utf8",
				),
			),
		)[0] as { original?: unknown }
	).original;

describe("harnessforce login", () => {
	it("logs in, issues credentials, stores them and writes user settings", async () => {
		const server = await startCredentialsServer();
		const browser = fakeBrowser();
		const { keychain, items } = fakeKeychain({ items: EXISTING });
		const home = makeHome(
			JSON.stringify({
				model: "opus",
				// 利用者が書いた短い送信間隔も、login が60秒に置き換える。
				env: { EDITOR: "vim", OTEL_LOGS_EXPORT_INTERVAL: "5000" },
				enabledPlugins: { "other@market": true },
			}),
		);
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain,
			openBrowser: browser.open,
		});
		expect(result).toEqual({ code: 0, out: finished(home.home), err: "" });

		const [authorization] = browser.opened;
		expect(`${authorization?.origin}${authorization?.pathname}`).toBe(
			`${server.base}/oauth/authorize`,
		);
		const query = Object.fromEntries(authorization?.searchParams ?? []);
		expect(query).toEqual({
			response_type: "code",
			client_id: "harnessforce-cli",
			redirect_uri: expect.stringMatching(
				/^http:\/\/127\.0\.0\.1:\d+\/callback$/,
			),
			code_challenge: expect.any(String),
			code_challenge_method: "S256",
			state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
		});
		// 結果が決まってから、webの完了画面へ移す。code、stateは載せない。
		expect(await browser.pages[0]).toMatchObject({
			status: 303,
			location: `${server.base}/cli/connected?status=connected&workspace=${issued.workspace_id}`,
			cacheControl: "no-store",
			body: "",
		});

		const [request] = server.credentialRequests;
		expect(request?.headers["content-type"]).toBe("application/json");
		const body = request?.body as Record<string, unknown>;
		expect(body).toEqual({
			code: "code-1",
			code_verifier: expect.any(String),
			client_id: "harnessforce-cli",
			redirect_uri: query.redirect_uri,
			revoke_key_hashes: expect.arrayContaining([
				sha256("hf_ik_ws1_old"),
				sha256("hf_ik_ws2_other"),
			]),
			// keychainのすべてのApiTokenのrefresh tokenのhash。
			revoke_api_token_hashes: expect.arrayContaining([
				sha256("hf_rt_ws1_old"),
				sha256("hf_rt_ws2_other"),
			]),
		});
		expect(body.revoke_key_hashes).toHaveLength(2);
		expect(body.revoke_api_token_hashes).toHaveLength(2);
		expect(codeChallenge(body.code_verifier as string)).toBe(
			query.code_challenge,
		);

		const { "ws1:api-token": apiToken, ...rest } = Object.fromEntries(items);
		expect(JSON.parse(apiToken ?? "")).toEqual(issuedApiToken);
		const { "ws1:api-token": _old, ...existingRest } = EXISTING;
		expect(rest).toEqual({
			...existingRest,
			"ws1:ingest-key": issued.ingest_key,
			// 送信先の固定。ingest_endpointのscheme、host、portだけを保存する。
			"ws1:ingest-origin": "https://ingest.example.test",
			"ws1:url-origin": `http://127.0.0.1:${new URL(server.base).port}`,
		});
		const settings = JSON.parse(home.read() ?? "");
		expect(settings).toEqual({
			model: "opus",
			env: {
				EDITOR: "vim",
				OTEL_LOGS_EXPORT_INTERVAL: "60000",
				HARNESSFORCE_URL: server.base,
				HARNESSFORCE_ENDPOINT: issued.ingest_endpoint,
				OTEL_EXPORTER_OTLP_ENDPOINT: issued.ingest_endpoint,
				HARNESSFORCE_WORKSPACE_ID: "ws1",
				...NO_CONTENT_ENV,
				CLAUDE_CODE_ENABLE_TELEMETRY: "1",
				CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1",
				OTEL_METRICS_INCLUDE_ENTRYPOINT: "true",
				OTEL_METRICS_EXPORTER: "otlp",
				OTEL_LOGS_EXPORTER: "otlp",
				OTEL_TRACES_EXPORTER: "otlp",
				OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
				OTEL_TRACES_EXPORT_INTERVAL: "60000",
				OTEL_METRIC_EXPORT_INTERVAL: "60000",
				CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS: "6000",
			},
			otelHeadersHelper: "harnessforce otel-headers",
			// catch-layers.md「Weekly limit」: statusLineの無い利用者にも、消費率を読むcommandを置く。
			statusLine: WRAPPED,
			enabledPlugins: {
				"other@market": true,
				"harnessforce@harnessforce-agent": true,
				// client-collection-control.md「MCP serverの切り替え」: `team`の構成はMCP serverを有効にする。
				"harnessforce-mcp@harnessforce-agent": true,
			},
			extraKnownMarketplaces: {
				"harnessforce-agent": {
					source: {
						source: "github",
						repo: "lambda-script/harnessforce-agent",
					},
					autoUpdate: true,
				},
			},
		});
		expect(home.read()).not.toContain(issued.ingest_key);
		expect(home.read()).not.toContain(issued.access_token);
		expect(home.read()).not.toContain(issued.refresh_token);
	});

	it("uses --url instead of the build default, including a path, and records it", async () => {
		const server = await startCredentialsServer({ basePath: "/hf" });
		const browser = fakeBrowser();
		const home = makeHome();
		const result = await runLogin(["--url", server.base], {
			homeDir: home.home,
			defaultUrl: "https://default.example.test",
			openBrowser: browser.open,
		});
		expect(result.code).toBe(0);
		// RFC 8414 §3.1: well-knownはhostとpathの間に挿入する。
		expect(server.metadataRequests()).toEqual([
			"/.well-known/oauth-authorization-server/hf",
		]);
		expect(JSON.parse(home.read() ?? "").env.HARNESSFORCE_URL).toBe(
			server.base,
		);
	});

	it("tells the user when the connection is not the build default", async () => {
		const server = await startCredentialsServer();
		const result = await runLogin(["--url", server.base], {
			homeDir: makeHome().home,
			defaultUrl: "https://default.example.test",
			openBrowser: fakeBrowser().open,
		});
		expect(result.code).toBe(0);
		expect(result.out).toContain(
			`Connecting to ${server.base} (not the default production endpoint)\n${M.success}\n`,
		);
	});

	it("adds nothing to the output when the connection is the build default", async () => {
		const server = await startCredentialsServer();
		const result = await runLogin([], {
			homeDir: makeHome().home,
			defaultUrl: server.base,
			openBrowser: fakeBrowser().open,
		});
		expect(result.out).not.toContain("接続先");
		expect(result.out).toContain(`${M.success}\n`);
	});

	it("records the connection URL without userinfo, query or fragment", async () => {
		const server = await startCredentialsServer({ basePath: "/hf" });
		const withUserinfo = server.base.replace("http://", "http://user:pass@");
		const home = makeHome();
		const { keychain, items } = fakeKeychain();
		const result = await runLogin(["--url", `${withUserinfo}?x=1#y`], {
			homeDir: home.home,
			keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(result.code).toBe(0);
		expect(items.get("ws1:url-origin")).toBe(
			`http://127.0.0.1:${new URL(server.base).port}`,
		);
		expect(JSON.parse(home.read() ?? "").env.HARNESSFORCE_URL).toBe(
			server.base,
		);
		expect(home.read()).not.toContain("pass");
	});

	it("re-pins both origins on a later harnessforce login with another --url", async () => {
		const server = await startCredentialsServer({ basePath: "/hf" });
		const { keychain, items } = fakeKeychain({
			items: {
				"ws1:ingest-key": "hf_ik_ws1_old",
				"ws1:ingest-origin": "https://old-ingest.example.test",
				"ws1:url-origin": "https://old.example.test",
			},
		});
		await runLogin(["--url", server.base], {
			homeDir: makeHome().home,
			defaultUrl: "https://default.example.test",
			keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(Object.fromEntries(items)).toEqual({
			"ws1:ingest-key": "hf_ik_ws1_new",
			"ws1:api-token": expect.stringContaining(issued.refresh_token),
			"ws1:ingest-origin": "https://ingest.example.test",
			// pathの`/hf`を含めない。
			"ws1:url-origin": `http://127.0.0.1:${new URL(server.base).port}`,
		});
	});

	// 途中で失敗しても、前の接続先のoriginと新しいkeyの組を残さない。
	it("deletes both pinned origins before saving the new key and token", async () => {
		const server = await startCredentialsServer();
		const { keychain, writes } = fakeKeychain();
		await runLogin([], {
			homeDir: makeHome().home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(writes).toEqual([
			"delete ws1:ingest-origin",
			"delete ws1:url-origin",
			"ws1:ingest-key",
			"ws1:api-token",
			"ws1:ingest-origin",
			"ws1:url-origin",
			// 手順5: もう一方の保存先にある同じWorkspaceの項目を消す。
			"delete elsewhere ws1",
		]);
	});

	it("reads the previous workspace from the user settings when opening the keychain", async () => {
		const server = await startCredentialsServer();
		const { keychain, loginOpens } = fakeKeychain();
		await runLogin([], {
			homeDir: makeHome(
				JSON.stringify({ env: { HARNESSFORCE_WORKSPACE_ID: "ws0" } }),
			).home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(loginOpens).toEqual(["ws0"]);
	});

	it("tells the user when the key is saved to the kernel keyring", async () => {
		const server = await startCredentialsServer();
		const home = makeHome();
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain({ kernelKeyring: true }).keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(result).toEqual({
			code: 0,
			out: `${M.contentNotStored}\n${M.success}\n${M.kernelKeyring}\n${M.pluginAutoUpdateOn}\n${codexNotes(home.home)}\n${M.next}\n`,
			err: "",
		});
	});

	it("tells the user it is waiting for the Secret Service to be unlocked", async () => {
		const server = await startCredentialsServer();
		const { keychain } = fakeKeychain();
		const open = keychain.openForLogin;
		keychain.openForLogin = (options) => {
			options.onWaiting({ isKWallet: false, walletLabel: "Login" });
			return open(options);
		};
		const result = await runLogin([], {
			homeDir: makeHome().home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(result.code).toBe(0);
		expect(result.err).toBe(`${M.waiting}\n`);
	});

	it("tells the user where KWallet asks for the password while waiting", async () => {
		const server = await startCredentialsServer();
		const { keychain } = fakeKeychain();
		const open = keychain.openForLogin;
		keychain.openForLogin = (options) => {
			options.onWaiting({ isKWallet: true, walletLabel: "kdewallet" });
			return open(options);
		};
		const result = await runLogin([], {
			homeDir: makeHome().home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
		});
		expect(result.code).toBe(0);
		expect(result.err).toBe(
			`${M.waiting}\nKWallet asks for the password of the wallet "kdewallet" in a "KDE Wallet Service" window. If no window appears, an earlier request may be waiting behind other windows: answer that window, or log out and back in, then run \`harnessforce login\` again\n`,
		);
	});

	it("honors CLAUDE_CONFIG_DIR for the user settings file", async () => {
		const server = await startCredentialsServer();
		const home = makeHome();
		const configDir = makeHome().home;
		await runLogin([], {
			env: { CLAUDE_CONFIG_DIR: configDir },
			homeDir: home.home,
			defaultUrl: server.base,
			openBrowser: fakeBrowser().open,
		});
		expect(home.read()).toBeUndefined();
		expect(
			JSON.parse(readFileSync(join(configDir, "settings.json"), "utf8"))
				.otelHeadersHelper,
		).toBe("harnessforce otel-headers");
	});

	it("prints what it waits for, where, how long, and how to cancel, before opening the browser", async () => {
		const server = await startCredentialsServer();
		const browser = fakeBrowser();
		const result = await runLoginWithWaiting([], {
			homeDir: makeHome().home,
			defaultUrl: server.base,
			openBrowser: browser.open,
		});
		expect(result.code).toBe(0);
		expect(result.err).toBe(waitingLines(browser.opened[0]?.href));
	});

	it("says the browser did not open after the URL and keeps waiting", async () => {
		const server = await startCredentialsServer();
		const browser = fakeBrowser({ opens: false, favicon: true });
		const result = await runLoginWithWaiting([], {
			homeDir: makeHome().home,
			defaultUrl: server.base,
			openBrowser: browser.open,
		});
		expect(result.code).toBe(0);
		expect(result.err).toBe(
			`${waitingLines(browser.opened[0]?.href)}Could not open a browser. Open the URL above to log in.\n`,
		);
	});

	describe("before login", () => {
		it.each(["http://app.example.test", "ftp://app.example.test", "not a url"])(
			"rejects --url %s without touching anything",
			async (url) =>
				expect(
					await runLogin(["--url", url], {
						homeDir: makeHome().home,
						keychain: untouchableKeychain,
					}),
				).toEqual(failed(M.invalidUrl)),
		);

		it.each([
			[["--url"]],
			[["--bogus"]],
			[["--url", "https://a", "x"]],
			[["--port"]],
			[["--port", "0"]],
			[["--port", "65536"]],
			[["--port", "abc"]],
			[["--port", "1.5"]],
			[["--send-content"]],
		])("rejects the arguments %j with usage", async (argv) => {
			const result = await runLogin(argv, { homeDir: makeHome().home });
			expect(result.code).toBe(2);
			expect(result.err).toContain("Usage: harnessforce login");
		});

		it.each([
			["the keychain is unavailable", { available: false }],
			["the keychain items cannot be read", { failRead: true }],
		])("stops when %s", async (_, options) => {
			const server = await startCredentialsServer();
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					keychain: fakeKeychain(options).keychain,
				}),
			).toEqual(failed(M.keychain));
			expect(server.metadataRequests()).toEqual([]);
		});

		it("adds the Linux guidance only when neither store can be used", async () => {
			const server = await startCredentialsServer();
			const hint = "linux hint";
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					keychain: fakeKeychain({ available: false, unavailableHint: hint })
						.keychain,
				}),
			).toEqual(failed(`${M.keychain}. ${hint}`));
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					keychain: fakeKeychain({ failRead: true, unavailableHint: hint })
						.keychain,
				}),
			).toEqual(failed(M.keychain));
		});

		it("stops when the keychain holds more than 100 ingest keys", async () => {
			const server = await startCredentialsServer();
			const items = Object.fromEntries(
				Array.from({ length: 101 }, (_, i) => [
					`ws${i}:ingest-key`,
					`hf_ik_ws${i}_k`,
				]),
			);
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					keychain: fakeKeychain({ items }).keychain,
				}),
			).toEqual(failed(M.tooManyKeys));
			expect(server.metadataRequests()).toEqual([]);
		});

		it("stops when the keychain holds more than 100 ApiTokens", async () => {
			const server = await startCredentialsServer();
			const items = Object.fromEntries(
				Array.from({ length: 101 }, (_, i) => [
					`ws${i}:api-token`,
					storedToken(`ws${i}`, "t", TOKEN_EXPIRY),
				]),
			);
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					keychain: fakeKeychain({ items }).keychain,
				}),
			).toEqual(failed(M.tooManyCredentials));
			expect(server.metadataRequests()).toEqual([]);
		});

		it("does not send a hash for an ApiToken item it cannot read", async () => {
			const server = await startCredentialsServer();
			const { keychain } = fakeKeychain({
				items: {
					"ws1:api-token": "hf_at_from_an_older_hf_init",
					"ws2:api-token": storedToken("ws2", "other", TOKEN_EXPIRY),
				},
			});
			const result = await runLogin([], {
				homeDir: makeHome().home,
				defaultUrl: server.base,
				keychain,
				openBrowser: fakeBrowser().open,
			});
			expect(result.code).toBe(0);
			expect(server.credentialRequests[0]?.body).toMatchObject({
				revoke_api_token_hashes: [sha256("hf_rt_ws2_other")],
			});
		});

		it.each([
			"{",
			"[]",
			'{"env":[]}',
			'{"enabledPlugins":"x"}',
			'{"extraKnownMarketplaces":"x"}',
			'{"additionalMarketplaces":{"harnessforce-agent":true}}',
		])("stops when the user settings are %s", async (content) => {
			const server = await startCredentialsServer();
			const home = makeHome(content);
			expect(
				await runLogin([], { homeDir: home.home, defaultUrl: server.base }),
			).toEqual(failed(M.settings));
			expect(server.metadataRequests()).toEqual([]);
			expect(home.read()).toBe(content);
		});
	});

	describe("authorization server metadata", () => {
		it.each([
			["a 500", () => ({ status: 500 }), serverError(500)],
			["a 404", () => ({ status: 404 }), rejected(404)],
			[
				"a redirect",
				(base: string) => ({
					status: 302,
					headers: { location: `${base}/elsewhere` },
				}),
				UNUSABLE,
			],
			["a non-object body", () => ({ status: 200, body: [] }), UNUSABLE],
			[
				"a different issuer",
				(base: string) => ({
					status: 200,
					body: {
						issuer: "https://evil.example.test",
						authorization_endpoint: `${base}/oauth/authorize`,
					},
				}),
				UNUSABLE,
			],
			[
				"a plain-http remote authorization endpoint",
				(base: string) => ({
					status: 200,
					body: {
						issuer: base,
						authorization_endpoint: "http://auth.example.test/authorize",
					},
				}),
				UNUSABLE,
			],
			[
				"no authorization endpoint",
				(base: string) => ({ status: 200, body: { issuer: `${base}/` } }),
				UNUSABLE,
			],
		])(
			"fails on %s without opening the browser",
			async (_, metadata, message) => {
				const server = await startCredentialsServer({ metadata });
				const browser = fakeBrowser();
				expect(
					await runLogin([], {
						homeDir: makeHome().home,
						defaultUrl: server.base,
						openBrowser: browser.open,
					}),
				).toEqual(failed(message));
				expect(browser.opened).toEqual([]);
			},
		);

		it("names this machine's connection when Harnessforce cannot be reached", async () => {
			const browser = fakeBrowser();
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: "https://app.example.test",
					openBrowser: browser.open,
					fetch: async () => {
						throw new TypeError("fetch failed");
					},
				}),
			).toEqual(failed(UNREACHABLE));
			expect(browser.opened).toEqual([]);
		});

		it("accepts an issuer that differs only by a trailing slash", async () => {
			const server = await startCredentialsServer({
				metadata: (base) => ({
					status: 200,
					body: {
						issuer: `${base}/`,
						authorization_endpoint: `${base}/oauth/authorize`,
					},
				}),
			});
			const result = await runLogin([], {
				homeDir: makeHome().home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			expect(result.code).toBe(0);
		});
	});

	describe("callback", () => {
		it.each([
			["access_denied", { error: "access_denied" }, M.denied, "denied"],
			[
				"no_workspace",
				{ error: "no_workspace" },
				M.noWorkspace,
				"no_workspace",
			],
			["another error", { error: "server_error" }, M.loginFailed, "failed"],
			["no code", {}, M.loginFailed, "failed"],
		])(
			"ends on %s without sending the code",
			async (_, params, message, status) => {
				const server = await startCredentialsServer();
				const browser = fakeBrowser({
					query: (authorization) => ({
						state: authorization.searchParams.get("state") ?? "",
						...params,
					}),
				});
				const { keychain, items } = fakeKeychain({ items: EXISTING });
				const home = makeHome();
				expect(
					await runLogin([], {
						homeDir: home.home,
						defaultUrl: server.base,
						keychain,
						openBrowser: browser.open,
					}),
				).toEqual(failed(message));
				expect(await browser.pages[0]).toMatchObject({
					status: 303,
					location: `${server.base}/cli/connected?status=${status}`,
				});
				expect(server.credentialRequests).toEqual([]);
				expect(Object.fromEntries(items)).toEqual(EXISTING);
				expect(home.read()).toBeUndefined();
			},
		);

		// 期待したstateを持たないcallbackは他のprocessやWebページからでも送れるため、ログインを終わらせない。
		it("ignores callbacks with a wrong or missing state and logs in with the real one", async () => {
			const server = await startCredentialsServer();
			const browser = fakeBrowser();
			const forged: { status: number; location: string | null }[] = [];
			const openBrowser = async (url: string) => {
				const redirectUri = new URL(url).searchParams.get("redirect_uri") ?? "";
				for (const query of [
					"error=access_denied&state=forged",
					"error=no_workspace",
				]) {
					const response = await fetch(`${redirectUri}?${query}`, {
						redirect: "manual",
					});
					forged.push({
						status: response.status,
						location: response.headers.get("location"),
					});
				}
				return browser.open(url);
			};
			const home = makeHome();
			expect(
				await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					openBrowser,
				}),
			).toEqual({ code: 0, out: finished(home.home), err: "" });
			expect(forged).toEqual([
				{ status: 303, location: `${server.base}/cli/connected?status=failed` },
				{ status: 303, location: `${server.base}/cli/connected?status=failed` },
			]);
			expect(server.credentialRequests).toEqual([
				expect.objectContaining({
					body: expect.objectContaining({ code: "code-1" }),
				}),
			]);
		});

		it("times out when no callback arrives", async () => {
			const server = await startCredentialsServer();
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					openBrowser: fakeBrowser({ callback: false }).open,
					callbackTimeoutMs: 50,
				}),
			).toEqual(failed(M.timeout));
		});

		it("ends when the loopback cannot listen, naming port 8080", async () => {
			const server = await startCredentialsServer();
			const browser = fakeBrowser();
			let askedPort: number | undefined;
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					openBrowser: browser.open,
					startLoopback: async (options) => {
						askedPort = options.port;
						throw new Error("EADDRINUSE");
					},
				}),
			).toEqual(failed(listenFailed(8080)));
			// 既定は8080で、portを確保できないときは他のportへ落ちない。
			expect(askedPort).toBe(8080);
			expect(browser.opened).toEqual([]);
		});

		it("starts the loopback on the --port value and names it on failure", async () => {
			const server = await startCredentialsServer();
			let askedPort: number | undefined;
			expect(
				await runLogin(["--port", "1234"], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					openBrowser: fakeBrowser().open,
					startLoopback: async (options) => {
						askedPort = options.port;
						throw new Error("EADDRINUSE");
					},
				}),
			).toEqual(failed(listenFailed(1234)));
			expect(askedPort).toBe(1234);
		});

		it("reads --port after --url", async () => {
			const server = await startCredentialsServer();
			let askedPort: number | undefined;
			expect(
				await runLogin(["--url", server.base, "--port", "1234"], {
					homeDir: makeHome().home,
					defaultUrl: "https://default.example.test",
					openBrowser: fakeBrowser().open,
					startLoopback: async (options) => {
						askedPort = options.port;
						throw new Error("EADDRINUSE");
					},
				}),
			).toEqual(failed(listenFailed(1234)));
			expect(askedPort).toBe(1234);
			// --portの後ろでも--urlが読まれている（metadata要求がdefaultUrlではなくserverへ届く）。
			expect(server.metadataRequests()).toHaveLength(1);
		});
	});

	describe("credentials response", () => {
		it.each([
			[400, { code: "invalid_grant" }, M.loginFailed],
			[403, { code: "viewer_cannot_issue_ingest_key" }, M.viewer],
			[409, { code: "ingest_key_limit", role: "owner" }, M.limitAdmin],
			[409, { code: "ingest_key_limit", role: "admin" }, M.limitAdmin],
			[409, { code: "ingest_key_limit", role: "member" }, M.limitMember],
			[409, { code: "ingest_key_limit", role: "viewer" }, rejected(409)],
			[409, { code: "conflict" }, rejected(409)],
			[503, { code: "gate_unavailable" }, M.gate],
			[503, { code: "ingest_unavailable" }, serverError(503)],
			[503, { code: "maintenance" }, serverError(503)],
			[400, { code: "invalid_request" }, rejected(400)],
			[403, { code: "forbidden" }, rejected(403)],
			[401, undefined, rejected(401)],
			[
				429,
				undefined,
				"Harnessforce refused the login because of too many requests (HTTP 429). Wait a minute, then run `harnessforce login` again",
			],
			[500, undefined, serverError(500)],
			[201, { ...issued, ingest_key: "hf_ik_ws2_new" }, UNUSABLE],
			[
				201,
				{ ...issued, workspace_id: "ws_1", ingest_key: "hf_ik_ws_1_k" },
				UNUSABLE,
			],
			[201, { ...issued, access_token: "hf_at_ws1_has space" }, UNUSABLE],
			[201, { ...issued, access_token: "hf_at_ws2_other" }, UNUSABLE],
			[201, { ...issued, refresh_token: "hf_at_ws1_new" }, UNUSABLE],
			[
				201,
				{ ...issued, access_token_expires_at: "2026-09-28T01:00:00" },
				UNUSABLE,
			],
			[
				201,
				{ ...issued, refresh_token_expires_at: "not an instant" },
				UNUSABLE,
			],
			[201, { ...issued, refresh_token_expires_at: undefined }, UNUSABLE],
			[
				201,
				{ ...issued, ingest_endpoint: "http://ingest.example.test" },
				UNUSABLE,
			],
			[201, { ...issued, content: undefined }, UNUSABLE],
			[
				201,
				{ ...issued, content: content({ prompts: "true" as never }) },
				UNUSABLE,
			],
			[
				201,
				{ ...issued, content: content({ model_and_tools: undefined }) },
				UNUSABLE,
			],
			[
				201,
				{ ...issued, content: content({ visibility: "everyone" }) },
				UNUSABLE,
			],
			[201, { ...issued, content: content({ retention_days: 60 }) }, UNUSABLE],
			[201, "not an object", UNUSABLE],
		])(
			"maps %i %j to its terminal and changes nothing",
			async (status, body, message) => {
				const server = await startCredentialsServer({
					credentials: { status, body },
				});
				const { keychain, items } = fakeKeychain({ items: EXISTING });
				const home = makeHome('{"model":"opus"}');
				const browser = fakeBrowser();
				expect(
					await runLogin([], {
						homeDir: home.home,
						defaultUrl: server.base,
						keychain,
						openBrowser: browser.open,
					}),
				).toEqual(failed(message));
				// 発行できなかった結果は、viewerだけを区別し、それ以外は失敗の画面へ移す。
				expect((await browser.pages[0])?.location).toBe(
					`${server.base}/cli/connected?status=${message === M.viewer ? "viewer" : "failed"}`,
				);
				expect(Object.fromEntries(items)).toEqual(EXISTING);
				expect(home.read()).toBe('{"model":"opus"}');
			},
		);

		it("fails when Harnessforce cannot be reached for the credentials", async () => {
			const server = await startCredentialsServer();
			const result = await runLogin([], {
				homeDir: makeHome().home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
				fetch: async (input, init) => {
					if (init?.method === "POST") throw new TypeError("fetch failed");
					return fetch(input, init);
				},
			});
			expect(result).toEqual(failed(UNREACHABLE));
		});
	});

	// correlation.md「端末の本文の送信の設定」: loginは端末の設定を読むだけで変えない。
	describe("the send-content setting of this machine", () => {
		const ON = '{"send_content":true}';
		const send = async (
			device: string | undefined,
			overrides: Parameters<typeof content>[0],
			seed?: string,
			managedEnv?: Record<string, string>,
		) => {
			const server = await startCredentialsServer({
				credentials: {
					status: 201,
					body: { ...issued, content: content(overrides) },
				},
			});
			const home = makeHome(seed);
			const devicePath = join(home.home, ".harnessforce", "config.json");
			if (device !== undefined) {
				mkdirSync(join(home.home, ".harnessforce"));
				writeFileSync(devicePath, device);
			}
			const managedDir = tempDir("hf-managed-");
			if (managedEnv)
				writeFileSync(
					join(managedDir, "managed-settings.json"),
					JSON.stringify({ env: managedEnv }),
				);
			const result = await runLogin([], {
				homeDir: home.home,
				managedDir,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			return {
				result,
				home,
				env: JSON.parse(home.read() ?? "{}").env,
				// loginは宛先の鍵と形の版を足し、他の鍵を変えない。
				device: existsSync(devicePath)
					? readFileSync(devicePath, "utf8")
					: undefined,
			};
		};

		it("turns all four variables on for a workspace that stores both categories", async () => {
			const { result, home, env } = await send(ON, {
				prompts: true,
				model_and_tools: true,
			});
			expect(result).toEqual({
				code: 0,
				out: `${contentEnabled("the prompts you type, model responses and tool input and output", "Everyone in the workspace can read it")}\n${afterContentNotice(home.home)}`,
				err: "",
			});
			expect(env).toMatchObject({
				OTEL_LOG_USER_PROMPTS: "1",
				OTEL_LOG_ASSISTANT_RESPONSES: "1",
				OTEL_LOG_TOOL_DETAILS: "1",
				OTEL_LOG_TOOL_CONTENT: "1",
			});
			expect(env).not.toHaveProperty("OTEL_LOG_RAW_API_BODIES");
		});

		it("turns only the prompt on for a workspace that stores prompts only", async () => {
			const { result, home, env } = await send(ON, {
				prompts: true,
				visibility: "sender_only",
				retention_days: 7,
			});
			expect(result.out).toBe(
				`${contentEnabled("the prompts you type", "Within the workspace, only you can read it", 7)}\n${afterContentNotice(home.home)}`,
			);
			expect(env).toMatchObject({
				...NO_CONTENT_ENV,
				OTEL_LOG_USER_PROMPTS: "1",
			});
		});

		it("names owners and admins as readers when the visibility says so", async () => {
			const { result } = await send(ON, {
				model_and_tools: true,
				visibility: "owners_admins_and_sender",
			});
			expect(result.out).toContain(
				"model responses and tool input and output is now enabled.",
			);
			expect(result.out).toContain("Owners, admins and you can read it. ");
		});

		// 発行と保存は済んでいるため失敗としない。既存の値が`1`でも`0`で書き直す。
		it("writes 0 and explains why when the workspace stores no content", async () => {
			const { result, home, env } = await send(
				ON,
				{},
				'{"env":{"OTEL_LOG_USER_PROMPTS":"1"}}',
			);
			expect(result).toEqual({
				code: 0,
				out: `${M.contentNotStored}\n${afterContentNotice(home.home)}`,
				err: "",
			});
			expect(env).toMatchObject(NO_CONTENT_ENV);
		});

		it("keeps the setting on when logging in again", async () => {
			const { device, env } = await send(ON, {
				prompts: true,
				model_and_tools: true,
			});
			expect(JSON.parse(device ?? "")).toMatchObject({ send_content: true });
			expect(env).toMatchObject({ OTEL_LOG_USER_PROMPTS: "1" });
		});

		// 送信を決める鍵と宛先を書けない端末では、keyを発行する前に止め、何も変えない。
		it.each([
			["text that is not JSON", "{not json"],
			["an array", "[]"],
		])(
			"stops before logging in when the device settings are %s",
			async (_name, text) => {
				const { result, home, device } = await send(text, {
					prompts: true,
					model_and_tools: true,
				});
				expect(result).toEqual(failed(M.deviceSettingsUnwritable));
				expect(home.read()).toBeUndefined();
				expect(device).toBe(text);
			},
		);

		// 本文の送信をまだ選んでいない端末では、選んだ構成（team）の値で本文を有効にする。他の鍵は変えない。
		it.each([
			["no device settings file", undefined],
			["no send_content key", '{"insights":{"send_report":false}}'],
		])("turns content on with %s", async (_name, seed) => {
			const { result, home, env, device } = await send(
				seed,
				{ prompts: true, model_and_tools: true },
				'{"env":{"OTEL_LOG_USER_PROMPTS":"0"}}',
			);
			expect(result).toEqual({
				code: 0,
				out: `${contentEnabled("the prompts you type, model responses and tool input and output", "Everyone in the workspace can read it")}\n${afterContentNotice(home.home)}`,
				err: "",
			});
			expect(env).toMatchObject({
				OTEL_LOG_USER_PROMPTS: "1",
				OTEL_LOG_ASSISTANT_RESPONSES: "1",
				OTEL_LOG_TOOL_DETAILS: "1",
				OTEL_LOG_TOOL_CONTENT: "1",
			});
			expect(JSON.parse(device ?? "")).toMatchObject(JSON.parse(seed ?? "{}"));
			expect(JSON.parse(device ?? "")).toMatchObject({
				format_version: 1,
				workspace_id: issued.workspace_id,
				ingest_endpoint: issued.ingest_endpoint,
			});
		});

		it("writes 0 for every variable when the setting is off", async () => {
			const { result, home, env, device } = await send(
				'{"send_content":false}',
				{ prompts: true, model_and_tools: true },
				'{"env":{"OTEL_LOG_USER_PROMPTS":"1"}}',
			);
			expect(result).toEqual({
				code: 0,
				out: `${M.contentNotSent}\n${afterContentNotice(home.home)}`,
				err: "",
			});
			expect(env).toMatchObject(NO_CONTENT_ENV);
			expect(JSON.parse(device ?? "")).toMatchObject({ send_content: false });
		});

		it.each([["a send_content that is a string", '{"send_content":"off"}']])(
			"writes 0 for every variable with %s",
			async (_name, text) => {
				const { result, env } = await send(
					text,
					{ prompts: true, model_and_tools: true },
					'{"env":{"OTEL_LOG_USER_PROMPTS":"1"}}',
				);
				// 構成を選んだ端末で真偽値でない値は、送らない側で読む（client-collection-control.md「端末の選択」）。
				expect(result.code).toBe(0);
				expect(env).toMatchObject({ OTEL_LOG_USER_PROMPTS: "0" });
			},
		);

		it("stops before logging in when it has no permission to read the setting", async () => {
			// WindowsはPOSIXのpermission bitを持たず、rootはmodeによらず読める。
			if (process.platform === "win32" || process.getuid?.() === 0) return;
			const server = await startCredentialsServer({
				credentials: {
					status: 201,
					body: {
						...issued,
						content: content({ prompts: true, model_and_tools: true }),
					},
				},
			});
			const home = makeHome();
			const devicePath = join(home.home, ".harnessforce", "config.json");
			mkdirSync(join(home.home, ".harnessforce"));
			writeFileSync(devicePath, ON);
			chmodSync(devicePath, 0o000);
			const result = await runLogin([], {
				homeDir: home.home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			expect(result).toEqual(failed(M.deviceSettingsUnwritable));
			expect(home.read()).toBeUndefined();
		});

		// managed settingsは本人が上書きできないため、止め方の文だけでは止まらないことを示す。
		it("names managed settings that also set content after turning content on", async () => {
			const { result, home } = await send(
				undefined,
				{ prompts: true, model_and_tools: true },
				undefined,
				{ OTEL_LOG_TOOL_CONTENT: "1" },
			);
			expect(result.out).toBe(
				`${contentEnabled("the prompts you type, model responses and tool input and output", "Everyone in the workspace can read it")}\n${M.managed}\n${afterContentNotice(home.home)}`,
			);
		});

		it("does not name managed settings when content was not turned on", async () => {
			const { result, home } = await send(
				'{"send_content":false}',
				{ prompts: true, model_and_tools: true },
				undefined,
				{ OTEL_LOG_TOOL_CONTENT: "1" },
			);
			expect(result.out).toBe(
				`${M.contentNotSent}\n${afterContentNotice(home.home)}`,
			);
		});
	});

	describe("saving", () => {
		it("fails when the keychain cannot be written, leaving settings alone", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			expect(
				await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					keychain: fakeKeychain({ failWrite: true }).keychain,
					openBrowser: fakeBrowser().open,
				}),
			).toEqual(failed(M.saveFailed));
			expect(home.read()).toBeUndefined();
		});

		// 途中で失敗しても、前の接続先のoriginと新しいkeyやtokenの組を残さない。
		it("leaves no pinned origin when saving fails after the key", async () => {
			const server = await startCredentialsServer();
			const { keychain, items } = fakeKeychain({
				items: {
					"ws1:ingest-key": "hf_ik_ws1_old",
					"ws1:api-token": storedToken("ws1", "old", TOKEN_EXPIRY),
					"ws1:ingest-origin": "https://old-ingest.example.test",
					"ws1:url-origin": "https://old.example.test",
				},
				failWriteOn: "ws1:api-token",
			});
			expect(
				await runLogin([], {
					homeDir: makeHome().home,
					defaultUrl: server.base,
					keychain,
					openBrowser: fakeBrowser().open,
				}),
			).toEqual(failed(M.saveFailed));
			expect(items.get("ws1:ingest-key")).toBe("hf_ik_ws1_new");
			expect(items.has("ws1:ingest-origin")).toBe(false);
			expect(items.has("ws1:url-origin")).toBe(false);
		});

		it("fails when the user settings became unreadable during login", async () => {
			const server = await startCredentialsServer();
			const home = makeHome("{}");
			const { keychain, items } = fakeKeychain();
			const browser = fakeBrowser({
				beforeCallback: () => writeFileSync(home.path, "{"),
			});
			expect(
				await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					keychain,
					openBrowser: browser.open,
				}),
			).toEqual(failed(M.saveFailed));
			expect(home.read()).toBe("{");
			// 書くfileを先に求めるため、読めないuser settingsでは、keyも保存しない。
			expect(items.has("ws1:ingest-key")).toBe(false);
		});
	});

	describe("Codex config.toml", () => {
		const codexPath = (home: string) => join(home, ".codex", "config.toml");

		it("writes the exporters, the headers helper, the hooks and the MCP server without the key", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			await runLogin([], {
				homeDir: home.home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			const config = parse(readFileSync(codexPath(home.home), "utf8"));
			expect(config).toEqual({
				otel: {
					exporter: {
						"otlp-http": {
							endpoint: "https://127.0.0.1:14318/v1/logs",
							protocol: "binary",
							tls: {
								"ca-certificate": join(
									home.home,
									".harnessforce",
									"forward",
									"ca.pem",
								),
							},
						},
					},
					trace_exporter: {
						"otlp-http": {
							endpoint: "https://127.0.0.1:14318/v1/traces",
							protocol: "binary",
							tls: {
								"ca-certificate": join(
									home.home,
									".harnessforce",
									"forward",
									"ca.pem",
								),
							},
						},
					},
					metrics_exporter: {
						"otlp-http": {
							endpoint: "https://127.0.0.1:14318/v1/metrics",
							protocol: "binary",
							tls: {
								"ca-certificate": join(
									home.home,
									".harnessforce",
									"forward",
									"ca.pem",
								),
							},
						},
					},
					headers_helper: "harnessforce otel-headers --local",
					headers_helper_refresh_interval_ms: 60000,
					log_user_prompt: false,
					log_agent_responses: false,
				},
				hooks: {
					SessionStart: [
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook session-start",
									commandWindows: "harnessforce.cmd hook session-start",
									timeout: 10,
								},
							],
						},
					],
					UserPromptSubmit: [
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook user-prompt-submit",
									commandWindows: "harnessforce.cmd hook user-prompt-submit",
									timeout: 10,
									async: true,
								},
							],
						},
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook session-wait",
									commandWindows: "harnessforce.cmd hook session-wait",
									timeout: 10,
									async: true,
								},
							],
						},
					],
					SubagentStart: [
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook subagent-start",
									commandWindows: "harnessforce.cmd hook subagent-start",
									timeout: 10,
									async: true,
								},
							],
						},
					],
					PreToolUse: [
						{
							matcher: "^Bash$",
							hooks: [
								{
									type: "command",
									command: "harnessforce hook pre-tool-use",
									commandWindows: "harnessforce.cmd hook pre-tool-use",
									timeout: 10,
								},
							],
						},
					],
					PostToolUse: [
						{
							matcher: "^(apply_patch|Bash)$",
							hooks: [
								{
									type: "command",
									command: "harnessforce hook post-tool-use",
									commandWindows: "harnessforce.cmd hook post-tool-use",
									timeout: 10,
									async: true,
								},
							],
						},
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook session-wait",
									commandWindows: "harnessforce.cmd hook session-wait",
									timeout: 10,
									async: true,
								},
							],
						},
					],
					Stop: [
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook stop",
									commandWindows: "harnessforce.cmd hook stop",
									timeout: 10,
									async: true,
								},
							],
						},
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook session-wait",
									commandWindows: "harnessforce.cmd hook session-wait",
									timeout: 10,
									async: true,
								},
							],
						},
					],
					PermissionRequest: [
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook session-wait",
									commandWindows: "harnessforce.cmd hook session-wait",
									timeout: 10,
									async: true,
								},
							],
						},
					],
					SessionEnd: [
						{
							hooks: [
								{
									type: "command",
									command: "harnessforce hook session-wait",
									commandWindows: "harnessforce.cmd hook session-wait",
									timeout: 3,
								},
							],
						},
					],
				},
				mcp_servers: { harnessforce: { url: `${server.base}/mcp` } },
			});
			expect(readFileSync(codexPath(home.home), "utf8")).not.toContain(
				issued.ingest_key,
			);
			if (process.platform !== "win32")
				expect(statSync(codexPath(home.home)).mode & 0o777).toBe(0o600);
		});

		// correlation.md「Codex」: Codexはhelperを`cmd.exe`で起動するため、Windowsでは`commandWindows`と同じ先頭を書く。
		it("writes the Windows form of the headers helper on Windows", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			await runLogin([], {
				homeDir: home.home,
				platform: "win32",
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			expect(readFileSync(codexPath(home.home), "utf8")).toContain(
				'headers_helper = "harnessforce.cmd otel-headers --local"',
			);
		});

		// correlation.md「Codexのheaders helper」: headers_helperを持たない版のCodexはテレメトリを送れない。
		describe("a Codex version without the headers helper", () => {
			const CODEX_TOO_OLD =
				"Codex 0.169.0 cannot send telemetry to Harnessforce. Update Codex to 0.170.0 or later";
			const loginWith = async (codex: string | undefined) => {
				const server = await startCredentialsServer();
				const home = makeHome();
				const asked: string[] = [];
				const result = await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					openBrowser: fakeBrowser().open,
					agentVersion: async (agent) => {
						asked.push(agent);
						return agent === "codex" ? codex : undefined;
					},
				});
				return { result, asked };
			};

			it("tells the user before the last line and still succeeds", async () => {
				const { result, asked } = await loginWith("codex-cli 0.169.0\n");
				expect(result.code).toBe(0);
				expect(result.out.split("\n").slice(-3)).toEqual([
					CODEX_TOO_OLD,
					M.next,
					"",
				]);
				expect(asked).toEqual(["codex"]);
			});

			it.each([
				["0.170.0", "codex-cli 0.170.0"],
				["a version it cannot read", "codex-cli"],
				["no codex", undefined],
			])("says nothing for %s", async (_, codex) => {
				const { result } = await loginWith(codex);
				expect(result.code).toBe(0);
				expect(result.out).not.toContain("cannot send telemetry");
			});
		});

		it("keeps the other settings and does not add the ApiToken", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			mkdirSync(join(home.home, ".codex"));
			writeFileSync(
				codexPath(home.home),
				'model = "gpt-5" # mine\n\n[otel]\nenvironment = "prod"\n',
				{ mode: 0o644 },
			);
			await runLogin([], {
				homeDir: home.home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			const text = readFileSync(codexPath(home.home), "utf8");
			expect(text).toContain('model = "gpt-5" # mine');
			expect(text).toContain('environment = "prod"');
			expect(text).not.toContain(issued.access_token);
			expect(text).not.toContain(issued.refresh_token);
			if (process.platform !== "win32")
				expect(statSync(codexPath(home.home)).mode & 0o777).toBe(0o600);
		});

		it("uses CODEX_HOME when it is an absolute path", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			const codexHome = join(home.home, "elsewhere");
			await runLogin([], {
				homeDir: home.home,
				env: { CODEX_HOME: codexHome },
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			expect(readFileSync(join(codexHome, "config.toml"), "utf8")).toContain(
				"harnessforce hook session-start",
			);
		});

		// correlation.md「CLIの固定の場所」: 起動用のscriptが今のCLIを指していれば、Node.jsの版に依らない絶対pathで書く。
		it.skipIf(process.platform === "win32")(
			"writes the launcher path into otelHeadersHelper and the Codex hooks when the fixed location points at a CLI",
			async () => {
				const server = await startCredentialsServer();
				const home = makeHome();
				const context = {
					platform: "linux" as const,
					env: {},
					homeDir: home.home,
				};
				const entry = join(home.home, "node-22.23.5", "bin.js");
				mkdirSync(dirname(entry));
				writeFileSync(entry, "");
				await pointFixedCliAt(entry, context);
				const launcher = launcherPath(context);

				await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					openBrowser: fakeBrowser().open,
				});

				expect(JSON.parse(home.read() ?? "{}").otelHeadersHelper).toBe(
					`${launcher} otel-headers`,
				);
				const text = readFileSync(codexPath(home.home), "utf8");
				expect(text).toContain(`command = "${launcher} hook session-start"`);
				expect(text).toContain(
					`headers_helper = "${launcher} otel-headers --local"`,
				);
				expect(text).toContain(
					'commandWindows = "harnessforce.cmd hook session-start"',
				);
			},
		);

		it("writes the names when the fixed location does not point at a CLI", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();

			await runLogin([], {
				homeDir: home.home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});

			expect(JSON.parse(home.read() ?? "{}").otelHeadersHelper).toBe(
				"harnessforce otel-headers",
			);
			const text = readFileSync(codexPath(home.home), "utf8");
			expect(text).toContain('command = "harnessforce hook session-start"');
			expect(text).toContain(
				'headers_helper = "harnessforce otel-headers --local"',
			);
		});

		it("replaces only its own items when run again", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			const run = () =>
				runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					openBrowser: fakeBrowser().open,
				});
			await run();
			const first = readFileSync(codexPath(home.home), "utf8");
			await run();
			expect(readFileSync(codexPath(home.home), "utf8")).toBe(first);
		});

		it("writes log_user_prompt and log_agent_responses per category, true only when send-content is on", async () => {
			const read = async (
				sendContent: boolean,
				overrides: Parameters<typeof content>[0],
			) => {
				const server = await startCredentialsServer({
					credentials: {
						status: 201,
						body: { ...issued, content: content(overrides) },
					},
				});
				const home = makeHome();
				if (!sendContent) {
					mkdirSync(join(home.home, ".harnessforce"));
					writeFileSync(
						join(home.home, ".harnessforce", "config.json"),
						'{"send_content":false}',
					);
				}
				await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					openBrowser: fakeBrowser().open,
				});
				return (
					parse(readFileSync(codexPath(home.home), "utf8")) as {
						otel: Record<string, unknown>;
					}
				).otel;
			};
			const both = { prompts: true, model_and_tools: true };
			expect(await read(true, both)).toMatchObject({
				log_user_prompt: true,
				log_agent_responses: true,
			});
			expect(await read(true, { prompts: true })).toMatchObject({
				log_user_prompt: true,
				log_agent_responses: false,
			});
			expect(await read(false, both)).toMatchObject({
				log_user_prompt: false,
				log_agent_responses: false,
			});
			expect(await read(true, {})).toMatchObject({
				log_user_prompt: false,
				log_agent_responses: false,
			});
		});

		it("fails with the Codex message and leaves config.toml alone when it cannot be updated", async () => {
			const server = await startCredentialsServer();
			const home = makeHome();
			mkdirSync(join(home.home, ".codex"));
			writeFileSync(codexPath(home.home), "[otel");
			const { keychain, items } = fakeKeychain();
			expect(
				await runLogin([], {
					homeDir: home.home,
					defaultUrl: server.base,
					keychain,
					openBrowser: fakeBrowser().open,
				}),
			).toEqual(failed(codexSaveFailed));
			expect(readFileSync(codexPath(home.home), "utf8")).toBe("[otel");
			// 1つでも書けないfileがあれば、どれも書かず、keyも保存しない。
			expect(items.has("ws1:ingest-key")).toBe(false);
			expect(home.read()).toBeUndefined();
			// 発行された値によらず書けないfileは、前のkeyを失効させる要求の前に見つける。
			expect(server.credentialRequests).toEqual([]);
			expect(server.metadataRequests()).toEqual([]);
		});

		it("fails with the Codex message when the directory cannot be written", async () => {
			if (process.platform === "win32" || process.getuid?.() === 0) return;
			const server = await startCredentialsServer();
			const home = makeHome();
			mkdirSync(join(home.home, ".codex"));
			chmodSync(join(home.home, ".codex"), 0o500);
			const result = await runLogin([], {
				homeDir: home.home,
				defaultUrl: server.base,
				openBrowser: fakeBrowser().open,
			});
			chmodSync(join(home.home, ".codex"), 0o700);
			expect(result).toEqual(failed(codexSaveFailed));
		});
	});
});

// client-updates.md「Claude Codeのplugin」: login が書く marketplace の自動更新。
describe("harnessforce login and plugin auto-update", () => {
	const SOURCE = { source: "github", repo: "lambda-script/harnessforce-agent" };
	async function loginWith(settings: object, args: string[] = []) {
		const server = await startCredentialsServer();
		const home = makeHome(JSON.stringify(settings));
		const result = await runLogin(args, {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain({ items: EXISTING }).keychain,
			openBrowser: fakeBrowser().open,
		});
		return { result, settings: JSON.parse(home.read() ?? "{}") };
	}

	it("writes autoUpdate false and says nothing with --no-plugin-auto-update", async () => {
		const { result, settings } = await loginWith({}, [
			"--no-plugin-auto-update",
		]);
		expect(result.code).toBe(0);
		expect(result.out).not.toContain(M.pluginAutoUpdateOn);
		// `harnessforce config set plugin-auto-update off`と同じく、導入済みの版のtagのcommitへ固定する。
		expect(settings.extraKnownMarketplaces).toEqual({
			"harnessforce-agent": {
				source: { ...SOURCE, ref: PINNED_SHA },
				autoUpdate: false,
			},
		});
	});

	it("keeps a value the user chose and the source already there", async () => {
		const own = { source: "directory", path: "/opt/market" };
		const { result, settings } = await loginWith({
			extraKnownMarketplaces: {
				other: { source: SOURCE },
				"harnessforce-agent": { source: own, autoUpdate: false },
			},
		});
		expect(result.out).not.toContain(M.pluginAutoUpdateOn);
		expect(settings.extraKnownMarketplaces).toEqual({
			other: { source: SOURCE },
			"harnessforce-agent": { source: own, autoUpdate: false },
		});
	});

	it("writes into additionalMarketplaces when only the alias exists", async () => {
		const { result, settings } = await loginWith({
			additionalMarketplaces: { other: { source: SOURCE } },
		});
		expect(result.out).toContain(M.pluginAutoUpdateOn);
		expect(settings.extraKnownMarketplaces).toBeUndefined();
		expect(settings.additionalMarketplaces).toEqual({
			other: { source: SOURCE },
			"harnessforce-agent": { source: SOURCE, autoUpdate: true },
		});
	});
});

// correlation.md「CLI」の手順6: 退役した利用枠のstatusLineの修復。
describe("harnessforce login and the retired usage-limits status line", () => {
	const RETIRED = {
		type: "command",
		command: "harnessforce usage-limits statusline",
	};
	const HUD = { type: "command", command: "node ~/hud.js", padding: 0 };
	const NOW = new Date("2026-11-02T03:04:05.678Z");
	const BACKUP_NAME = "settings.json.harnessforce-backup-20261102T030405Z";
	const restored = (backup: string) =>
		`Restored the Claude Code status line that the retired \`harnessforce usage-limits\` command had replaced. The previous settings are backed up at ${backup}`;
	const removed = (backup: string) =>
		`Removed the Claude Code status line of the retired \`harnessforce usage-limits\` command because the status line it replaced was not recorded. The previous settings are backed up at ${backup}`;
	const backupFailed =
		"Could not back up the Claude Code user settings, so the status line left by the retired `harnessforce usage-limits` command was not changed. Run `harnessforce login` again to retry";

	function homeWith(settings: object, mark?: object) {
		const home = makeHome(JSON.stringify(settings));
		const dir = join(home.home, ".harnessforce");
		const markPath = join(dir, "usage-limits.json");
		const statePath = join(dir, "usage-limits-state.json");
		if (mark !== undefined) {
			mkdirSync(dir);
			writeFileSync(markPath, JSON.stringify(mark));
			writeFileSync(statePath, JSON.stringify({ sent_at: 1, resets_at: {} }));
		}
		return {
			...home,
			backupPath: join(home.home, ".claude", BACKUP_NAME),
			markPath,
			statePath,
		};
	}

	async function loginIn(home: { home: string }) {
		const server = await startCredentialsServer();
		return runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain: fakeKeychain({ items: EXISTING }).keychain,
			openBrowser: fakeBrowser().open,
			now: () => NOW,
		});
	}

	it("restores the recorded status line, backs up the settings and removes the retired files", async () => {
		const before = { model: "opus", statusLine: RETIRED };
		const home = homeWith(before, {
			consented: true,
			text_version: 1,
			original: HUD,
		});
		const result = await loginIn(home);
		expect(result.code).toBe(0);
		expect(result.out).toBe(
			`${restored(home.backupPath)}\n${finished(home.home)}`,
		);
		const settings = JSON.parse(home.read() ?? "{}");
		// 戻した元のstatusLineを、そのまま消費率を読むcommandで包む。
		expect(settings.statusLine).toEqual({ ...HUD, ...WRAPPED });
		expect(wrappedOriginal(home.home)).toEqual(HUD);
		expect(settings.model).toBe("opus");
		expect(JSON.parse(readFileSync(home.backupPath, "utf8"))).toEqual(before);
		if (process.platform !== "win32")
			expect(statSync(home.backupPath).mode & 0o777).toBe(0o600);
		expect(existsSync(home.markPath)).toBe(false);
		expect(existsSync(home.statePath)).toBe(false);
	});

	it.each([
		["the record is missing", undefined],
		[
			"the recorded status line is null",
			'{"consented":true,"text_version":1,"original":null}',
		],
		["the record cannot be read", "{"],
	])("removes the status line when %s", async (_case, mark) => {
		const home = homeWith({ statusLine: RETIRED });
		if (mark !== undefined) {
			mkdirSync(join(home.home, ".harnessforce"));
			writeFileSync(home.markPath, mark);
			writeFileSync(home.statePath, "{}");
		}
		const result = await loginIn(home);
		expect(result.out).toBe(
			`${removed(home.backupPath)}\n${finished(home.home)}`,
		);
		expect(JSON.parse(home.read() ?? "{}").statusLine).toEqual(WRAPPED);
		expect(wrappedOriginal(home.home)).toBeUndefined();
		expect(existsSync(home.backupPath)).toBe(true);
		expect(existsSync(home.markPath)).toBe(false);
		expect(existsSync(home.statePath)).toBe(false);
	});

	it("leaves another status line alone and still removes the retired files", async () => {
		const home = homeWith(
			{ statusLine: HUD },
			{ consented: false, text_version: 1, original: null },
		);
		const result = await loginIn(home);
		expect(result.out).toBe(finished(home.home));
		expect(JSON.parse(home.read() ?? "{}").statusLine).toEqual({
			...HUD,
			...WRAPPED,
		});
		expect(wrappedOriginal(home.home)).toEqual(HUD);
		expect(existsSync(home.backupPath)).toBe(false);
		expect(existsSync(home.markPath)).toBe(false);
		expect(existsSync(home.statePath)).toBe(false);
	});

	it("keeps the status line and the record when the settings cannot be backed up", async () => {
		const home = homeWith(
			{ statusLine: RETIRED },
			{ consented: true, text_version: 1, original: HUD },
		);
		// 同じ名前のdirectoryがあると、backupのfileを作れない。
		mkdirSync(home.backupPath);
		const result = await loginIn(home);
		expect(result.code).toBe(0);
		expect(result.out).toBe(`${backupFailed}\n${finished(home.home)}`);
		const settings = JSON.parse(home.read() ?? "{}");
		// 退役したcommandは元の表示を持たないため、包んでも表示は変わらない。
		expect(settings.statusLine).toEqual(WRAPPED);
		expect(wrappedOriginal(home.home)).toEqual(RETIRED);
		expect(settings.otelHeadersHelper).toBe("harnessforce otel-headers");
		expect(existsSync(home.markPath)).toBe(true);
	});

	it("writes nothing and keeps the retired status line when the Codex configuration cannot be written", async () => {
		if (process.platform === "win32" || process.getuid?.() === 0) return;
		const home = homeWith(
			{ statusLine: RETIRED },
			{ consented: true, text_version: 1, original: HUD },
		);
		mkdirSync(join(home.home, ".codex"));
		chmodSync(join(home.home, ".codex"), 0o500);
		const result = await loginIn(home);
		chmodSync(join(home.home, ".codex"), 0o700);
		expect(result).toEqual({
			code: 1,
			out: "",
			err: `${codexSaveFailed}\n`,
		});
		// 1つでも書けないfileがあれば、どれも書かない。statusLineも記録も残り、次のloginで戻せる。
		expect(JSON.parse(home.read() ?? "{}").statusLine).toEqual(RETIRED);
		expect(existsSync(home.markPath)).toBe(true);
	});
});

// correlation.md「CLI」の手順8: 最後の行は、接続済みのrepositoryの一覧が空かで、次に打つ操作を変える。
describe("harnessforce login and the next step", () => {
	const ASSIGN_URL =
		"https://app.example.test/en/w/acme/projects/P1/settings/repositories";
	const assignNext = (url: string) =>
		`Next: once repositories are assigned to a project at ${url}, run \`harnessforce import\` to send your past sessions`;
	const assignNextWithoutUrl =
		"Next: once repositories are assigned to a project in Harnessforce, run `harnessforce import` to send your past sessions";
	const page = (repositories: string[], nextCursor: string | null = null) => ({
		status: 200,
		body: {
			items: repositories.map((repository) => ({ repository })),
			next_cursor: nextCursor,
		},
	});
	const onboarding = (overrides: Record<string, unknown> = {}) => ({
		status: 200,
		body: {
			workspace_name: "Acme",
			role: "owner",
			has_seat: true,
			steps: [
				{ step: 2, status: "done", url: "https://app.example.test/c" },
				{ step: 3, status: "todo", url: ASSIGN_URL },
			],
			...overrides,
		},
	});
	// 最後の行だけを入れ替えた、成功の出力。
	const finishedWith = (home: string, next: string) =>
		finished(home).replace(`${M.next}\n`, `${next}\n`);

	const login = async (
		server: Awaited<ReturnType<typeof startCredentialsServer>>,
		browser = fakeBrowser(),
	) => {
		const home = makeHome();
		const result = await runLogin([], {
			homeDir: home.home,
			defaultUrl: server.base,
			openBrowser: browser.open,
		});
		return { home: home.home, result };
	};

	it("tells the user to import when a repository is assigned to a project", async () => {
		const server = await startCredentialsServer({
			repositories: [page(["github.com/acme/api"])],
		});
		const { home, result } = await login(server);
		expect(result).toEqual({ code: 0, out: finished(home), err: "" });
		// 発行したaccess tokenで、importと同じ一覧を読む。onboardingは読まない。
		expect(server.readRequests).toEqual([
			{
				url: "/api/v1/repositories",
				authorization: `Bearer ${issued.access_token}`,
			},
		]);
	});

	it("reads every page of the repository list before deciding", async () => {
		const server = await startCredentialsServer({
			repositories: [page([], "1"), page(["github.com/acme/api"])],
		});
		const { home, result } = await login(server);
		expect(result).toEqual({ code: 0, out: finished(home), err: "" });
		expect(server.readRequests.map((request) => request.url)).toEqual([
			"/api/v1/repositories",
			"/api/v1/repositories?cursor=1",
		]);
	});

	it("points at the URL of step 3 when no repository is assigned", async () => {
		const server = await startCredentialsServer({
			repositories: [page([])],
			onboarding: onboarding(),
		});
		const { home, result } = await login(server);
		expect(result).toEqual({
			code: 0,
			out: finishedWith(home, assignNext(ASSIGN_URL)),
			err: "",
		});
		expect(server.readRequests).toEqual([
			{
				url: "/api/v1/repositories",
				authorization: `Bearer ${issued.access_token}`,
			},
			{
				url: "/api/v1/onboarding",
				authorization: `Bearer ${issued.access_token}`,
			},
		]);
	});

	it("gives a member the same line with the URL from admin_steps", async () => {
		const server = await startCredentialsServer({
			repositories: [page([])],
			onboarding: onboarding({
				role: "member",
				steps: [{ step: 4, status: "done", url: "https://app.example.test/c" }],
				admin_steps: [{ step: 3, status: "todo", url: ASSIGN_URL }],
			}),
		});
		const { home, result } = await login(server);
		expect(result).toEqual({
			code: 0,
			out: finishedWith(home, assignNext(ASSIGN_URL)),
			err: "",
		});
	});

	it("points at the GitHub App step first while it is not done", async () => {
		const connectUrl =
			"https://app.example.test/en/w/acme/settings/connections";
		const server = await startCredentialsServer({
			repositories: [page([])],
			onboarding: onboarding({
				steps: [
					{ step: 3, status: "todo", url: ASSIGN_URL },
					{ step: 2, status: "todo", url: connectUrl },
				],
			}),
		});
		const { home, result } = await login(server);
		expect(result.out).toBe(finishedWith(home, assignNext(connectUrl)));
	});

	it("drops control characters from the URL before printing it", async () => {
		const server = await startCredentialsServer({
			repositories: [page([])],
			onboarding: onboarding({
				steps: [{ step: 3, status: "todo", url: `${ASSIGN_URL}\u001b[2J` }],
			}),
		});
		const { home, result } = await login(server);
		expect(result.out).toBe(finishedWith(home, assignNext(`${ASSIGN_URL}[2J`)));
	});

	it.each([
		["onboarding cannot be read", { status: 500 }],
		["onboarding has no step 3", onboarding({ steps: [] })],
		[
			"step 3 is already done",
			onboarding({
				steps: [{ step: 3, status: "done", url: ASSIGN_URL }],
			}),
		],
		["onboarding is not the documented shape", { status: 200, body: {} }],
	])("names no URL when %s", async (_case, reply) => {
		const server = await startCredentialsServer({
			repositories: [page([])],
			onboarding: reply,
		});
		const { home, result } = await login(server);
		expect(result).toEqual({
			code: 0,
			out: finishedWith(home, assignNextWithoutUrl),
			err: "",
		});
	});

	it.each([
		["returns 500", [{ status: 500 }]],
		["returns 401", [{ status: 401 }]],
		["is not the documented shape", [{ status: 200, body: { items: "x" } }]],
		["fails on a later page", [page([], "1"), { status: 500 }]],
		["repeats a cursor", [page([], "1"), page([], "1")]],
		["returns 429", [{ status: 429 }]],
		["returns 503", [{ status: 503 }]],
	])(
		"keeps the import line and succeeds when the repository list %s",
		async (_case, repositories) => {
			const server = await startCredentialsServer({
				repositories,
				onboarding: onboarding(),
			});
			const { home, result } = await login(server);
			expect(result).toEqual({ code: 0, out: finished(home), err: "" });
			// 一覧を読めなければonboardingを読まず、429と503も再送しない。
			expect(server.readRequests).toHaveLength(repositories.length);
			for (const request of server.readRequests)
				expect(request.url).toMatch(/^\/api\/v1\/repositories/);
		},
	);

	it("returns the browser's completion page before reading the lists", async () => {
		const browser = fakeBrowser();
		const server = await startCredentialsServer({
			repositories: [page(["github.com/acme/api"])],
			// 完了の画面が返るまで応答しない。loopbackの応答を保留したまま読むと、ここで止まる。
			beforeRead: () => browser.pages[0] ?? Promise.resolve(),
		});
		const { home, result } = await login(server, browser);
		expect(result).toEqual({ code: 0, out: finished(home), err: "" });
		expect(await browser.pages[0]).toMatchObject({ status: 303 });
	});
});

// client-collection-control.md「設定のfileの形」「端末の選択」: loginは、対象のagentによらず宛先を`config.json`に保存し、
// 選ばれたagentの設定だけを書く。完了時に許可の写しを取得する（「写しの鮮度」）。
describe("harnessforce login and the device settings", () => {
	const deviceOf = (home: string) =>
		JSON.parse(
			readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
		) as Record<string, unknown>;
	const copyPath = (home: string) =>
		join(home, ".harnessforce", "allow", "copies", "ws1.json");

	async function login(
		agents: string[] | undefined,
		repositories?: Parameters<typeof startCredentialsServer>[0],
		device: Record<string, unknown> = {},
	) {
		const server = await startCredentialsServer(repositories);
		const { keychain, items } = fakeKeychain();
		const home = makeHome();
		if (agents) mergeDeviceConfig(home.home, { preset: "team", agents });
		mergeDeviceConfig(home.home, device);
		const result = await runLogin(["--preset", "team"], {
			homeDir: home.home,
			defaultUrl: server.base,
			keychain,
			openBrowser: fakeBrowser().open,
			selectsAgents: false,
		});
		return { server, home, items, result };
	}

	it("saves the three destination keys and the format version whatever agents are selected", async () => {
		for (const agents of [undefined, [], ["codex"], ["claude_code"]]) {
			const { server, home, result } = await login(agents);
			expect(result.code).toBe(0);
			expect(deviceOf(home.home)).toMatchObject({
				format_version: 1,
				url: server.base,
				ingest_endpoint: issued.ingest_endpoint,
				workspace_id: issued.workspace_id,
				logged_in_workspaces: [issued.workspace_id],
			});
		}
	});

	// client-collection-control.md「Workspaceと端末」: login済みのWorkspaceを数え落とすと、2つのWorkspaceが割り当てたrepositoryが
	// 片方へ送られる。loginは、これまでにloginしたWorkspaceを残して足す。
	it("adds the workspace to the workspaces this machine logged in to before", async () => {
		const added = await login(undefined, undefined, {
			logged_in_workspaces: ["ws0", "ws2"],
		});
		expect(deviceOf(added.home.home).logged_in_workspaces).toEqual([
			"ws0",
			issued.workspace_id,
			"ws2",
		]);
		// 一覧を書く前のloginのWorkspaceは、`workspace_id`を上書きする前に一覧へ移す。
		const moved = await login(undefined, undefined, { workspace_id: "ws0" });
		expect(deviceOf(moved.home.home).logged_in_workspaces).toEqual([
			"ws0",
			issued.workspace_id,
		]);
	});

	// 新しく導入した端末は、構成を選ぶまで（A3、A4）agentの設定を持たず、何も送らない。
	it("writes no agent settings on a machine that selected no agent, and still stores the key", async () => {
		const { home, items, result } = await login(undefined);
		expect(result.code).toBe(0);
		expect(items.get("ws1:ingest-key")).toBe(issued.ingest_key);
		expect(home.read()).toBeUndefined();
		expect(existsSync(join(home.home, ".codex", "config.toml"))).toBe(false);
	});

	it("writes the Claude Code user settings only when Claude Code is selected", async () => {
		const codexOnly = await login(["codex"]);
		expect(codexOnly.home.read()).toBeUndefined();
		expect(
			readFileSync(join(codexOnly.home.home, ".codex", "config.toml"), "utf8"),
		).toContain("[otel]");

		const claudeOnly = await login(["claude_code"]);
		expect(JSON.parse(claudeOnly.home.read() ?? "").env).toMatchObject({
			HARNESSFORCE_URL: claudeOnly.server.base,
			HARNESSFORCE_ENDPOINT: issued.ingest_endpoint,
		});
		expect(
			existsSync(join(claudeOnly.home.home, ".codex", "config.toml")),
		).toBe(false);
	});

	it("writes the list of assigned repositories as the copy when it finishes", async () => {
		const { home } = await login(["claude_code"], {
			repositories: [
				{
					status: 200,
					body: {
						items: [
							{
								repository: "github.com/acme/web",
								project_id: "p1",
								project_key: "ENG",
							},
						],
						next_cursor: null,
					},
				},
			],
		});
		expect(JSON.parse(readFileSync(copyPath(home.home), "utf8"))).toMatchObject(
			{
				format_version: 1,
				workspace_id: "ws1",
				repositories: [
					{
						repository: "github.com/acme/web",
						project_id: "p1",
						project_key: "ENG",
					},
				],
			},
		);
	});

	// 一覧を読めなければ、Projectが無いと示さず、構成もagentの設定も書かない。keyは保存し、次のloginが認証をやり直さない。
	it("writes no copy, no preset and no agent settings when the list cannot be read, and keeps the key", async () => {
		const { home, items, result } = await login(["claude_code"], {
			repositories: [{ status: 503 }],
		});
		expect(result).toMatchObject({
			code: 1,
			out: "Could not read the Projects of the Workspace, so no preset or Projects were chosen and no agent settings were written. Run `harnessforce login` again\n",
		});
		expect(existsSync(copyPath(home.home))).toBe(false);
		expect(deviceOf(home.home)).not.toHaveProperty("include_projects");
		expect(existsSync(join(home.home, ".claude", "settings.json"))).toBe(false);
		expect(items.size).toBeGreaterThan(0);
	});
});
