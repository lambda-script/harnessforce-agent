import { storedToken } from "@harnessforce/test-support/api-token";
import { describe, expect, it } from "vitest";
import type { CliDeps } from "../../src/main.js";
import type { Launch } from "../../src/run/launch.js";
import { makeHome } from "../login/harness.js";
import { allowRepositories, fakeGit } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import {
	issueBody,
	type Reply,
	startReadApi,
	TOKEN_EXPIRY,
} from "./read-api.js";

const INGEST = "https://ingest.example.test/base";
// Read APIはtestごとに空いているportで待ち受けるため、url-originはそのoriginを受け取って作る。
const pinnedKeychain =
	(extra: Record<string, string | undefined> = {}) =>
	(apiOrigin: string) =>
		fakeKeychain({
			items: Object.fromEntries(
				Object.entries({
					"ws1:ingest-key": "hf_ik_ws1_key",
					"ws1:api-token": storedToken("ws1", "token", TOKEN_EXPIRY),
					"ws1:ingest-origin": "https://ingest.example.test",
					"ws1:url-origin": apiOrigin,
					...extra,
				}).filter((entry): entry is [string, string] => entry[1] !== undefined),
			),
		}).keychain;

type Setup = {
	issue?: (identifier: string) => Reply;
	list?: (query: string | null) => Reply;
	refresh?: Reply;
	env?: Record<string, string>;
	settings?: string;
	keychain?: (apiOrigin: string) => CliDeps["keychain"];
	exitCode?: number;
	restoredEnv?: Record<string, string>;
	// falseなら、login済みのWorkspaceも許可の写しも無い端末。
	allows?: boolean;
	git?: ReturnType<typeof fakeGit>;
};

const REMOTE = "git@github.com:Acme/Web.git";

async function runHf(argv: string[], setup: Setup = {}) {
	const api = await startReadApi({
		issue:
			setup.issue ??
			((id) => ({ status: 200, body: issueBody(id) }) satisfies Reply),
		list: setup.list,
		refresh: setup.refresh,
	});
	const home = makeHome(setup.settings);
	if (setup.allows ?? true)
		allowRepositories(home.home, "ws1", [
			{ repository: "github.com/acme/web", project_key: "ENG" },
		]);
	const launches: Launch[] = [];
	// Read APIとingestのどちらにも送っていないことを確かめるため、すべての要求を記録する。
	const fetched: string[] = [];
	const result = await runCli(["run", ...argv], {
		env: {
			HARNESSFORCE_URL: api.base,
			HARNESSFORCE_ENDPOINT: INGEST,
			HARNESSFORCE_WORKSPACE_ID: "ws1",
			...setup.env,
		},
		homeDir: home.home,
		keychain: (setup.keychain ?? pinnedKeychain())(new URL(api.base).origin),
		fetch: (url, init) => {
			fetched.push(String(url));
			return fetch(url, init);
		},
		// `ws1`が割り当てたrepositoryの中で、構成は無い。
		cwd: home.home,
		git: (setup.git ?? fakeGit({ [home.home]: REMOTE })) as never,
		now: () => new Date(0),
		restoredEnv: setup.restoredEnv ?? {},
		launch: async (launch) => {
			launches.push(launch);
			return { kind: "exited", code: setup.exitCode ?? 0 };
		},
	});
	return { ...result, launches, api, fetched };
}

const ISSUE_ARGS = ["--issue", "ENG-42", "--", "claude", "-p", "hi"];

describe("harnessforce run", () => {
	// correlation.md「Node.jsの実行時の変数」: agentには起動し直す前に取り除いた値を戻す。
	it("gives the agent the Node runtime variables removed before the relaunch", async () => {
		const r = await runHf(ISSUE_ARGS, {
			restoredEnv: {
				HTTPS_PROXY: "http://corp:8080",
				NODE_EXTRA_CA_CERTS: "/etc/corp.pem",
			},
		});
		expect(r.code).toBe(0);
		expect(r.launches[0]?.env).toMatchObject({
			HTTPS_PROXY: "http://corp:8080",
			NODE_EXTRA_CA_CERTS: "/etc/corp.pem",
		});
		expect(r.launches[0]?.settingsEnv).not.toHaveProperty("HTTPS_PROXY");
	});

	it("launches the agent with the issue attribute and returns its exit code", async () => {
		const r = await runHf(ISSUE_ARGS, { exitCode: 3 });
		expect(r.code).toBe(3);
		expect(r.err).toBe("");
		expect(r.launches).toHaveLength(1);
		const [launch] = r.launches;
		expect(launch?.command).toBe("claude");
		expect(launch?.args).toEqual(["-p", "hi"]);
		expect(launch?.env).toMatchObject({
			HARNESSFORCE_ISSUE: "ENG-42",
			HARNESSFORCE_WORKSPACE_ID: "ws1",
			HARNESSFORCE_ENDPOINT: INGEST,
			OTEL_EXPORTER_OTLP_ENDPOINT: INGEST,
			OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
			OTEL_RESOURCE_ATTRIBUTES: expect.stringContaining(
				"hf.issue.identifier=ENG-42",
			),
		});
		expect(launch?.settingsEnv).toMatchObject({
			HARNESSFORCE_ISSUE: "ENG-42",
			HARNESSFORCE_WORKSPACE_ID: "ws1",
		});
		expect(r.api.requests[0]?.headers.authorization).toBe(
			"Bearer hf_at_ws1_token",
		);
	});

	// keyはotelHeadersHelperを通してだけClaude Codeへ届く。
	it("puts neither the user key nor the ApiToken in the environment, args or settings", async () => {
		const r = await runHf(ISSUE_ARGS, {
			env: { OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer other" },
		});
		expect(r.code).toBe(0);
		const launch = JSON.stringify(r.launches);
		expect(launch).not.toContain("hf_ik_ws1_key");
		expect(launch).not.toContain("hf_at_ws1_token");
		expect(launch).not.toContain("hf_rt_ws1_token");
		expect(launch).not.toContain("Bearer");
		expect(r.launches[0]?.env).not.toHaveProperty("OTEL_EXPORTER_OTLP_HEADERS");
	});

	it("uses the user settings when the shell has no destinations", async () => {
		const api = await startReadApi({
			issue: () => ({ status: 200, body: issueBody("ENG-42") }),
		});
		const r = await runHf(ISSUE_ARGS, {
			keychain: () => pinnedKeychain()(new URL(api.base).origin),
			env: {
				HARNESSFORCE_URL: "",
				HARNESSFORCE_ENDPOINT: "",
				HARNESSFORCE_WORKSPACE_ID: "",
			},
			settings: JSON.stringify({
				env: {
					HARNESSFORCE_URL: api.base,
					HARNESSFORCE_ENDPOINT: "https://ingest.example.test/other",
					HARNESSFORCE_WORKSPACE_ID: "ws1",
				},
			}),
		});
		expect(r.code).toBe(0);
		expect(api.requests).toHaveLength(1);
		expect(r.launches[0]?.env.HARNESSFORCE_ENDPOINT).toBe(
			"https://ingest.example.test/other",
		);
	});

	// client-collection-control.md「Workspaceと端末」: `HARNESSFORCE_WORKSPACE_ID`は送るWorkspaceを決めない。
	it("uses the workspace that assigned the repository and prefers the shell endpoint over user settings", async () => {
		const r = await runHf(ISSUE_ARGS, {
			keychain: (apiOrigin) =>
				pinnedKeychain({
					"ws2:ingest-key": "hf_ik_ws2_key",
					"ws2:api-token": storedToken("ws2", "token", TOKEN_EXPIRY),
					"ws2:ingest-origin": "https://ingest.ws2.test",
					"ws2:url-origin": apiOrigin,
				})(apiOrigin),
			env: {
				HARNESSFORCE_WORKSPACE_ID: "ws2",
				HARNESSFORCE_ENDPOINT: `${INGEST}/shell`,
			},
			settings: JSON.stringify({
				env: {
					HARNESSFORCE_ENDPOINT: INGEST,
				},
			}),
		});
		expect(r.code).toBe(0);
		expect(r.launches[0]?.settingsEnv).toMatchObject({
			HARNESSFORCE_WORKSPACE_ID: "ws1",
			HARNESSFORCE_ENDPOINT: `${INGEST}/shell`,
		});
		expect(r.api.requests[0]?.headers.authorization).toBe(
			"Bearer hf_at_ws1_token",
		);
	});

	it.each([
		[[]],
		[["--issue", "ENG-1"]],
		[["--issue", "ENG-1", "--"]],
		[["--issue", "ENG-1", "claude"]],
		[["ENG-1", "--", "claude"]],
	])("rejects %j with usage", async (argv) => {
		const r = await runHf(argv);
		expect(r.code).toBe(2);
		expect(r.err).toContain("Usage: harnessforce run");
		expect(r.launches).toEqual([]);
	});

	// correlation.md「CLI」の確かめる順1〜8。どれもRead APIとingestへ何も送らない。
	describe("checks before the Issue is resolved", () => {
		const LOGIN =
			"You are not logged in to Harnessforce. Run `harnessforce login`";
		const MISMATCH =
			"The Harnessforce destination differs from the one saved by `harnessforce login`. Run `harnessforce login` again";
		const KEYCHAIN =
			"The OS keychain is unavailable, so the ingest key cannot be saved";
		const INVALID_URL = "The connection URL is invalid";
		const NO_TOKEN =
			"Could not resolve the Issue because you are not logged in to Harnessforce. Run `harnessforce login`";
		const cases: [string, Setup, string, string[]?][] = [
			[
				"1: keychain unavailable",
				{ keychain: () => fakeKeychain({ available: false }).keychain },
				KEYCHAIN,
			],
			[
				"1: keychain availability check failure",
				{ keychain: () => fakeKeychain({ failAvailability: true }).keychain },
				KEYCHAIN,
			],
			[
				"1: keychain read failure",
				{ keychain: () => fakeKeychain({ failRead: true }).keychain },
				KEYCHAIN,
			],
			[
				"2: no logged-in workspace, before an invalid Read API URL",
				{
					allows: false,
					env: {
						HARNESSFORCE_WORKSPACE_ID: "",
						HARNESSFORCE_URL: "http://app.example.test",
					},
				},
				LOGIN,
			],
			[
				"3: no user ingest key, before a missing ingest endpoint",
				{
					keychain: pinnedKeychain({ "ws1:ingest-key": undefined }),
					env: { HARNESSFORCE_ENDPOINT: "" },
				},
				LOGIN,
			],
			["4: no ingest endpoint", { env: { HARNESSFORCE_ENDPOINT: "" } }, LOGIN],
			[
				"4: an ingest endpoint over plain http",
				{ env: { HARNESSFORCE_ENDPOINT: "http://ingest.example.test" } },
				INVALID_URL,
			],
			[
				"5: no pinned ingest origin",
				{ keychain: pinnedKeychain({ "ws1:ingest-origin": undefined }) },
				MISMATCH,
			],
			[
				"5: an ingest endpoint outside the pinned origin, before a missing ApiToken",
				{
					env: { HARNESSFORCE_ENDPOINT: "https://attacker.example.test" },
					keychain: pinnedKeychain({ "ws1:api-token": undefined }),
				},
				MISMATCH,
			],
			[
				"6: no ApiToken, before an invalid Read API URL",
				{
					keychain: pinnedKeychain({ "ws1:api-token": undefined }),
					env: { HARNESSFORCE_URL: "http://app.example.test" },
				},
				NO_TOKEN,
			],
			[
				"7: a Read API URL over plain http",
				{ env: { HARNESSFORCE_URL: "http://app.example.test" } },
				INVALID_URL,
			],
			[
				"8: no pinned Read API origin",
				{ keychain: pinnedKeychain({ "ws1:url-origin": undefined }) },
				MISMATCH,
			],
			[
				"8: a Read API URL outside the pinned origin",
				{ env: { HARNESSFORCE_URL: "https://attacker.example.test" } },
				MISMATCH,
			],
			[
				"8: before an invalid identifier",
				{ keychain: pinnedKeychain({ "ws1:url-origin": undefined }) },
				MISMATCH,
				["--issue", "ENG 42", "--", "claude"],
			],
			[
				"an invalid identifier",
				{},
				"The Issue identifier is invalid",
				["--issue", "ENG 42", "--", "claude"],
			],
		];

		it.each(cases)("stops on %s", async (_, setup, message, argv) => {
			const r = await runHf(argv ?? ISSUE_ARGS, setup);
			expect(r.code).not.toBe(0);
			expect(r.err).toBe(`${message}\n`);
			expect(r.out).toBe("");
			expect(r.fetched).toEqual([]);
			expect(r.launches).toEqual([]);
		});
	});

	// correlation.md「ApiTokenの失効」。
	it("refreshes an expired access token, resolves the Issue with the new token and launches", async () => {
		const r = await runHf(ISSUE_ARGS, {
			issue: () => ({ status: 200, body: issueBody("ENG-42") }),
			keychain: (apiOrigin) =>
				pinnedKeychain({
					"ws1:api-token": storedToken("ws1", "token", {
						...TOKEN_EXPIRY,
						accessToken: "1970-01-01T00:00:00Z",
					}),
				})(apiOrigin),
		});
		expect(r.code).toBe(0);
		expect(r.api.requests.map((q) => q.headers.authorization)).toEqual([
			undefined,
			undefined,
			"Bearer hf_at_ws1_refreshed",
		]);
		expect(r.launches).toHaveLength(1);
	});

	describe("terminals of the Issue resolution", () => {
		const cases: [string, Setup, string][] = [
			[
				"a 401 on resolution that persists after the refresh",
				{ issue: () => ({ status: 401 }) },
				"Your login has expired. Run `harnessforce login`",
			],
			[
				"a 401 on candidates that persists after the refresh",
				{ issue: () => ({ status: 404 }), list: () => ({ status: 401 }) },
				"Your login has expired. Run `harnessforce login`",
			],
			[
				"a rejected refresh after a 401",
				{
					issue: () => ({ status: 401 }),
					refresh: { status: 400, body: { error: "invalid_grant" } },
				},
				"Your login has expired. Run `harnessforce login`",
			],
			[
				"a 500 on resolution",
				{ issue: () => ({ status: 500 }) },
				"Could not resolve the Issue or fetch candidates",
			],
			[
				"a 500 on candidates",
				{ issue: () => ({ status: 404 }), list: () => ({ status: 500 }) },
				"Could not resolve the Issue or fetch candidates",
			],
			[
				"no candidates",
				{ issue: () => ({ status: 404 }) },
				"No matching Issue",
			],
		];

		it.each(cases)("stops on %s", async (_, setup, message) => {
			const r = await runHf(ISSUE_ARGS, setup);
			expect(r.code).not.toBe(0);
			expect(r.err).toBe(`${message}\n`);
			expect(r.out).toBe("");
			expect(r.launches).toEqual([]);
		});
	});

	// correlation.md「CLI」: 識別子は空白を含まない1〜300文字。
	it("resolves a 300-character identifier", async () => {
		const identifier = "x".repeat(300);
		const r = await runHf(["--issue", identifier, "--", "claude"]);
		expect(r.code).toBe(0);
		expect(r.launches[0]?.env).toMatchObject({
			HARNESSFORCE_ISSUE: identifier,
		});
	});

	it("does not call the Read API with a 301-character identifier", async () => {
		const r = await runHf(["--issue", "x".repeat(301), "--", "claude"]);
		expect(r.err).toBe("The Issue identifier is invalid\n");
		expect(r.api.requests).toEqual([]);
	});

	it("does not call the Read API with an invalid identifier", async () => {
		const r = await runHf(["--issue", "", "--", "claude"]);
		expect(r.err).toBe("The Issue identifier is invalid\n");
		expect(r.api.requests).toEqual([]);
	});

	it("lists candidates when the issue does not resolve", async () => {
		const r = await runHf(ISSUE_ARGS, {
			issue: () => ({ status: 404 }),
			list: () => ({
				status: 200,
				body: {
					items: [issueBody("ENG-420", "Login"), issueBody("ENG-421", "")],
					next_cursor: null,
				},
			}),
		});
		expect(r.code).toBe(1);
		expect(r.err).toBe(
			"Could not resolve the Issue. Candidates:\nENG-420  Login\nENG-421  \n",
		);
		expect(r.launches).toEqual([]);
	});

	it("does not print terminal control characters or direction characters from candidate titles", async () => {
		const r = await runHf(ISSUE_ARGS, {
			issue: () => ({ status: 404 }),
			list: () => ({
				status: 200,
				body: {
					items: [
						issueBody(
							"ENG-\u001b[2J1",
							"Log\u001b]0;x\u0007in\n\t\u009bbad\u202e",
						),
					],
					next_cursor: null,
				},
			}),
		});
		expect(r.err).toBe(
			"Could not resolve the Issue. Candidates:\nENG-[2J1  Log]0;xinbad\n",
		);
	});

	it("reports a launch failure", async () => {
		const home = makeHome();
		allowRepositories(home.home, "ws1", ["github.com/acme/web"]);
		const api = await startReadApi({
			issue: () => ({ status: 200, body: issueBody("ENG-42") }),
		});
		const r = await runCli(["run", ...ISSUE_ARGS], {
			env: {
				HARNESSFORCE_URL: api.base,
				HARNESSFORCE_ENDPOINT: INGEST,
				HARNESSFORCE_WORKSPACE_ID: "ws1",
			},
			homeDir: home.home,
			keychain: pinnedKeychain()(new URL(api.base).origin),
			cwd: home.home,
			git: fakeGit({ [home.home]: REMOTE }) as never,
			now: () => new Date(0),
			launch: async () => ({ kind: "failed" }),
		});
		expect(r.code).toBe(1);
		expect(r.err).toBe("Could not start claude\n");
	});

	// client-collection-control.md「Issueを指した送信」: Issueの指定は許可を広げない。
	describe("a repository this machine does not send", () => {
		it("does not start the agent in a repository that is not assigned", async () => {
			const r = await runHf(ISSUE_ARGS, {
				git: fakeGit({}),
			});
			expect(r.code).toBe(1);
			expect(r.launches).toEqual([]);
			expect(r.err).toContain("The agent was not started: ");
			// Issueも解決しない。
			expect(r.api.requests).toEqual([]);
		});

		it("does not start the agent when the Issue belongs to another project", async () => {
			const r = await runHf(ISSUE_ARGS, {
				issue: (id) => ({
					status: 200,
					body: { ...issueBody(id), project: { key: "OPS", name: "Ops" } },
				}),
			});
			expect(r.code).toBe(1);
			expect(r.launches).toEqual([]);
			expect(r.err).toBe(
				"The agent was not started: the Issue belongs to Project OPS, but this repository is assigned to Project ENG; choose an Issue of Project ENG\n",
			);
		});

		it("starts the agent when the Issue belongs to the project of the repository", async () => {
			const r = await runHf(ISSUE_ARGS, {
				issue: (id) => ({
					status: 200,
					body: { ...issueBody(id), project: { key: "ENG", name: "Eng" } },
				}),
			});
			expect(r.code).toBe(0);
			expect(r.launches).toHaveLength(1);
		});
	});
});
