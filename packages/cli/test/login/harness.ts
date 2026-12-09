import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { TokenExpiry } from "@harnessforce/test-support/api-token";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { onTestFinished } from "vitest";
import { startLoopback } from "../../src/login/loopback.js";
import type { CliDeps } from "../../src/main.js";
import { mergeDeviceConfig, selectAgents } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

export const sha256 = (value: string) =>
	createHash("sha256").update(value).digest("hex");

type Reply = {
	status: number;
	body?: unknown;
	headers?: Record<string, string>;
};

export const issued = {
	workspace_id: "ws1",
	ingest_key: "hf_ik_ws1_new",
	ingest_endpoint: "https://ingest.example.test/base",
	content: {
		prompts: false,
		model_and_tools: false,
		visibility: "all_members",
		retention_days: 30,
	},
	access_token: "hf_at_ws1_new",
	access_token_expires_at: "2026-09-28T01:00:00.000Z",
	refresh_token: "hf_rt_ws1_new",
	refresh_token_expires_at: "2026-12-27T09:00:00+09:00",
};

// keychainに既にある`<workspace_id>:api-token`の期限。
export const TOKEN_EXPIRY: TokenExpiry = {
	accessToken: "2026-09-28T01:00:00Z",
	refreshToken: "2026-12-27T00:00:00Z",
};

// 既定の許可の一覧: 1つのProjectに1つのrepository。構成を選ぶloginは、一覧を読めないと書かずに止まる。
const ONE_PROJECT: Reply = {
	status: 200,
	body: {
		items: [
			{
				repository: "github.com/acme/web",
				project_id: "p-web",
				project_key: "WEB",
			},
		],
		next_cursor: null,
	},
};

// Harnessforce（apps/web）の代わり。authorization server metadata、発行のendpoint、
// 成功の後に最後の行を決めるRead APIの2つ（repositoriesの既定は1つのProject、onboardingの既定は404）を持つ。
export async function startCredentialsServer(
	options: {
		metadata?: (base: string) => Reply;
		credentials?: Reply;
		basePath?: string;
		// `GET /api/v1/repositories`のページ。2ページ目以降はcursorで要求される。
		repositories?: Reply[];
		onboarding?: Reply;
		// Read APIへ応答する前に待つ。loopbackの応答の前に読んでいないかを確かめる。
		beforeRead?: () => Promise<unknown>;
	} = {},
) {
	const readRequests: { url: string; authorization: string | undefined }[] = [];
	const credentialRequests: { headers: IncomingHttpHeaders; body: unknown }[] =
		[];
	let metadataRequests: string[] = [];
	const basePath = options.basePath ?? "";
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const reply = (r: Reply) =>
			res
				.writeHead(r.status, {
					"content-type": "application/json",
					...r.headers,
				})
				.end(r.body === undefined ? undefined : JSON.stringify(r.body));
		if (req.method === "GET" && req.url?.startsWith("/.well-known/")) {
			metadataRequests = [...metadataRequests, req.url];
			return reply(
				options.metadata?.(base) ?? {
					status: 200,
					body: {
						issuer: base,
						authorization_endpoint: `${base}/oauth/authorize`,
					},
				},
			);
		}
		if (
			req.method === "POST" &&
			req.url === `${basePath}/api/v1/cli/credentials`
		) {
			credentialRequests.push({
				headers: req.headers,
				body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
			});
			return reply(options.credentials ?? { status: 201, body: issued });
		}
		const readPath = req.url?.split("?")[0];
		if (
			req.method === "GET" &&
			(readPath === `${basePath}/api/v1/repositories` ||
				readPath === `${basePath}/api/v1/onboarding`)
		) {
			readRequests.push({
				url: req.url ?? "",
				authorization: req.headers.authorization,
			});
			await options.beforeRead?.();
			if (readPath === `${basePath}/api/v1/onboarding`)
				return reply(options.onboarding ?? { status: 404 });
			const cursor = new URL(req.url ?? "", "http://x").searchParams.get(
				"cursor",
			);
			const page = cursor === null ? 0 : Number(cursor);
			return reply(options.repositories?.[page] ?? ONE_PROJECT);
		}
		reply({ status: 404 });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}`;
	return {
		base,
		credentialRequests,
		readRequests,
		metadataRequests: () => metadataRequests,
	};
}

type BrowserOptions = {
	// callbackのqueryを決める。stateは既定でauthorization requestの値を返す。
	// 値がundefinedの鍵はqueryに含めない。
	query?: (authorization: URL) => Record<string, string | undefined>;
	opens?: boolean;
	favicon?: boolean;
	beforeCallback?: () => void;
	callback?: false;
};

// ブラウザとログインの画面の代わり。authorization requestのredirect_uriへcallbackを送る。
export function fakeBrowser(options: BrowserOptions = {}) {
	const opened: URL[] = [];
	const pages: Promise<{
		status: number;
		location: string | null;
		cacheControl: string | null;
		body: string;
	}>[] = [];
	const open = async (url: string) => {
		const authorization = new URL(url);
		opened.push(authorization);
		if (options.callback !== false) {
			const redirectUri = authorization.searchParams.get("redirect_uri") ?? "";
			const query = options.query?.(authorization) ?? {
				code: "code-1",
				state: authorization.searchParams.get("state") ?? "",
			};
			pages.push(
				(async () => {
					if (options.favicon)
						await fetch(new URL("/favicon.ico", redirectUri));
					options.beforeCallback?.();
					const params = Object.entries(query).filter(
						(entry): entry is [string, string] => entry[1] !== undefined,
					);
					// 完了画面への303を辿らず、応答そのものを返す。
					const response = await fetch(
						`${redirectUri}?${new URLSearchParams(params)}`,
						{ redirect: "manual" },
					);
					return {
						status: response.status,
						location: response.headers.get("location"),
						cacheControl: response.headers.get("cache-control"),
						body: await response.text(),
					};
				})(),
			);
		}
		return options.opens ?? true;
	};
	return { open, opened, pages };
}

export function makeHome(settings?: string) {
	const home = tempDir("hf-home-");
	const path = join(home, ".claude/settings.json");
	if (settings !== undefined) {
		mkdirSync(join(home, ".claude"));
		writeFileSync(path, settings);
	}
	return {
		home,
		path,
		read: () => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
	};
}

// 書く前に示す差分の行（fileの行と、その下の`+`、`~`、`-`の行）。差分を確かめないtestは、stderrからこれを除いて比べる。
const isDiffLine = (line: string) =>
	/^(~[\\/]|\/|[A-Za-z]:\\)\S+$/.test(line) ||
	/^ {2}[+~-] /.test(line) ||
	line === "No settings change";

const withoutDiff = (err: string) =>
	err
		.split("\n")
		.filter((line) => !isDiffLine(line))
		.join("\n");

export async function runLogin(
	argv: string[],
	{
		selectsAgents,
		keepsDiff,
		...deps
	}: Partial<CliDeps> & {
		homeDir: string;
		selectsAgents?: boolean;
		keepsDiff?: boolean;
	},
) {
	// 対象のagentを選んでいない端末は、agentの設定を書かない。既定では両方を選んだ端末にする。
	if (selectsAgents ?? true) selectAgents(deps.homeDir);
	// 構成は、既定では本文を送り、MCP serverを有効にした`team`を選んだ端末にする。testが書いた値は変えない。
	if (selectsAgents ?? true)
		mergeDeviceConfig(deps.homeDir, {
			preset: "team",
			preset_version: 1,
			send_content: true,
			mcp: true,
			plugin_auto_update: true,
		});
	const result = await runCli(["login", ...argv], {
		keychain: fakeKeychain().keychain,
		callbackTimeoutMs: 5000,
		// 既定のport（8080）は、並行して動くほかのtest fileのloginとぶつかる。portを確かめるtestは自分のstartLoopbackを渡す。
		startLoopback: (options) => startLoopback({ ...options, port: 0 }),
		...deps,
	});
	return keepsDiff ? result : { ...result, err: withoutDiff(result.err) };
}
