import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { MAX_RECORDING_GZIP_BYTES } from "@harnessforce/recorder/format";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import type { CliDeps } from "../../src/main.js";
import {
	allowRepositories,
	fakeGit,
	mergeDeviceConfig,
} from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

const WORKSPACE = "ws-1";
const CWD = "/repo";
const INGEST = "https://ingest.example.test";
const KEY = "hf_ik_recordings";
// `scopes`の鍵は`login --config-dir`が`resolve`して書くため、Windowsではdrive letterの付いた形になる。
const CONFIG_DIR = resolve("/nonexistent/claude");

type Sent = {
	url: string;
	redirect: RequestInit["redirect"];
	headers: Headers;
	body: Buffer;
};

function device(config: Record<string, unknown> = { send_recordings: true }) {
	const home = tempDir("hf-recordings-");
	mergeDeviceConfig(home, {
		ingest_endpoint: INGEST,
		workspace_id: WORKSPACE,
		...config,
	});
	allowRepositories(home, WORKSPACE, ["github.com/acme/app"]);
	return home;
}

function recording(
	options: { gzip?: Buffer; metadata?: string; name?: string } = {},
) {
	const directory = tempDir("hf-recordings-files-");
	const name = options.name ?? "sign-in";
	const path = join(directory, `${name}.rrweb.ndjson.gz`);
	writeFileSync(path, options.gzip ?? gzipSync('{"type":4}\n'));
	writeFileSync(
		join(directory, `${name}.rrweb.json`),
		options.metadata ??
			JSON.stringify({
				eventCount: 1,
				startedAt: "2026-12-21T00:00:00.000Z",
				endedAt: "2026-12-21T00:00:05.000Z",
				notRecorded: ["canvas"],
			}),
	);
	return path;
}

async function upload(
	home: string,
	path: string,
	options: {
		reply?: () => Response;
		args?: string[];
		deps?: Partial<CliDeps>;
	} = {},
) {
	const sent: Sent[] = [];
	const result = await runCli(
		[
			"recordings",
			"upload",
			path,
			...(options.args ?? [
				"--agent",
				"claude_code",
				"--agent-session-id",
				"session-1",
				"--result",
				"passed",
			]),
		],
		{
			homeDir: home,
			cwd: CWD,
			git: fakeGit({ [CWD]: "git@github.com:acme/app.git" }),
			hookGit: fakeGit({ [CWD]: "git@github.com:acme/app.git" }),
			keychain: fakeKeychain({
				items: {
					[ingestKeyAccount(WORKSPACE)]: KEY,
					[ingestOriginAccount(WORKSPACE)]: INGEST,
				},
			}).keychain,
			fetch: async (url, init) => {
				if (url.pathname !== "/v1/recordings") return Response.json({});
				sent.push({
					url: url.href,
					redirect: init?.redirect,
					headers: new Headers(init?.headers),
					body: Buffer.from(init?.body as Uint8Array),
				});
				return options.reply?.() ?? Response.json({ stored: true });
			},
			...options.deps,
		},
	);
	return { ...result, sent };
}

const metadataOf = (request: Sent | undefined) =>
	JSON.parse(
		Buffer.from(
			request?.headers.get("harnessforce-recording") ?? "",
			"base64url",
		).toString("utf8"),
	);

describe("harnessforce recordings upload", () => {
	it("posts the gzip body as it is, with the description in the header", async () => {
		const path = recording();
		const { code, out, sent } = await upload(device(), path);
		expect(out).toBe('Uploaded the recording of "sign-in"\n');
		expect(code).toBe(0);
		expect(sent).toHaveLength(1);
		const [request] = sent;
		expect(request?.url).toBe(`${INGEST}/v1/recordings`);
		// keyと録画を、応答が指す別の宛先へ送らない。
		expect(request?.redirect).toBe("manual");
		expect(request?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
		expect(request?.headers.get("content-type")).toBe("application/x-ndjson");
		expect(request?.headers.get("content-encoding")).toBe("gzip");
		expect(request?.body).toEqual(gzipSync('{"type":4}\n'));
		expect(metadataOf(request)).toEqual({
			agentSessionId: "session-1",
			repository: "github.com/acme/app",
			commitSha: "a".repeat(40),
			journey: "sign-in",
			result: "passed",
			startedAt: "2026-12-21T00:00:00.000Z",
			endedAt: "2026-12-21T00:00:05.000Z",
			eventCount: 1,
			notRecorded: ["canvas"],
		});
	});

	it.each([
		["a device that chose off", { send_recordings: false }],
		["a device that never chose", {}],
		["a value that is not a boolean", { send_recordings: "on" }],
		[
			"a config directory narrowed to off",
			{
				send_recordings: true,
				scopes: { [CONFIG_DIR]: { send_recordings: false } },
			},
		],
	])("sends nothing and says why on %s", async (_, config) => {
		const { code, out, sent } = await upload(device(config), recording(), {
			deps: { env: { CLAUDE_CONFIG_DIR: CONFIG_DIR } },
		});
		expect(out).toBe(
			"Recording not uploaded: send-recordings is off on this machine. Turn it on with `harnessforce config set send-recordings on`\n",
		);
		expect(code).toBe(0);
		expect(sent).toEqual([]);
	});

	it("does not send a recording larger than 10 MiB", async () => {
		const gzip = Buffer.concat([
			Buffer.from([0x1f, 0x8b]),
			randomBytes(MAX_RECORDING_GZIP_BYTES - 1),
		]);
		const { code, out, sent } = await upload(device(), recording({ gzip }));
		expect(out).toBe(
			`Recording too large to upload: "sign-in" is ${MAX_RECORDING_GZIP_BYTES + 1} bytes gzipped, over the 10 MiB limit\n`,
		);
		expect(code).toBe(0);
		expect(sent).toEqual([]);
	});

	it("sends a recording of exactly 10 MiB", async () => {
		const gzip = Buffer.concat([
			Buffer.from([0x1f, 0x8b]),
			randomBytes(MAX_RECORDING_GZIP_BYTES - 2),
		]);
		const { sent } = await upload(device(), recording({ gzip }));
		expect(sent).toHaveLength(1);
	});

	it("sends nothing from a repository this machine does not send", async () => {
		const git = fakeGit({ [CWD]: "git@github.com:other/repo.git" });
		const { code, err, sent } = await upload(device(), recording(), {
			deps: { git, hookGit: git },
		});
		expect(err).toMatch(/^Recording not uploaded: /);
		expect(code).toBe(6);
		expect(sent).toEqual([]);
	});

	// 割り当てがありWorkspaceが決まっていても、端末の条件で送らないrepositoryがある。
	it("sends nothing from an assigned repository that requires a link", async () => {
		const home = device({ send_recordings: true, require_link: true });
		const { code, err, sent } = await upload(home, recording());
		expect(err).toMatch(/^Recording not uploaded: /);
		expect(code).toBe(6);
		expect(sent).toEqual([]);
	});

	it("says the Workspace discarded the recording when it does not store content", async () => {
		const { code, out } = await upload(device(), recording(), {
			reply: () => Response.json({ stored: false }),
		});
		expect(out).toBe(
			"The Workspace does not store model and tool content, so it discarded the recording\n",
		);
		expect(code).toBe(0);
	});

	it.each([
		[
			401,
			"Harnessforce rejected the key of this machine. Run `harnessforce login`",
		],
		[
			503,
			"Harnessforce did not accept the recording (HTTP 503). Run the command again",
		],
	])("fails on HTTP %i", async (status, message) => {
		const { code, err } = await upload(device(), recording(), {
			reply: () => new Response("", { status }),
		});
		expect(err).toBe(`${message}\n`);
		expect(code).toBe(1);
	});

	it("fails when the answer does not say whether it was stored", async () => {
		const { code, err } = await upload(device(), recording(), {
			reply: () => Response.json({}),
		});
		expect(err).toContain("did not accept the recording");
		expect(code).toBe(1);
	});

	it("fails when Harnessforce cannot be reached", async () => {
		const { code, err } = await upload(device(), recording(), {
			reply: () => {
				throw new Error("offline");
			},
		});
		expect(err).toBe(
			"Could not reach Harnessforce, so the recording was not uploaded. Run the command again\n",
		);
		expect(code).toBe(1);
	});

	it.each([
		["is missing", () => join(tempDir("hf-none-"), "x.rrweb.ndjson.gz")],
		["is not gzip", () => recording({ gzip: Buffer.from("plain") })],
		["has metadata that is not JSON", () => recording({ metadata: "{" })],
		[
			"has metadata without times",
			() => recording({ metadata: '{"eventCount":1}' }),
		],
	])("fails without sending when the recording %s", async (_, path) => {
		const { code, err, sent } = await upload(device(), path());
		expect(err).toContain("Could not read the recording");
		expect(code).toBe(1);
		expect(sent).toEqual([]);
	});

	it("does not send without a key for the Workspace", async () => {
		const { code, err, sent } = await upload(device(), recording(), {
			deps: { keychain: fakeKeychain().keychain },
		});
		expect(err).toBe(
			"Recording not uploaded: no ingest key. Run `harnessforce login`\n",
		);
		expect(code).toBe(1);
		expect(sent).toEqual([]);
	});

	it.each([
		[[]],
		[["--agent", "claude_code", "--agent-session-id", "s"]],
		[["--agent", "other", "--agent-session-id", "s", "--result", "passed"]],
		[["--agent", "codex", "--agent-session-id", "s", "--result", "ok"]],
		[["--agent", "codex", "--agent-session-id", "a b", "--result", "passed"]],
	])("rejects the arguments %j", async (args) => {
		const { code, sent } = await upload(device(), recording(), { args });
		expect(code).toBe(2);
		expect(sent).toEqual([]);
	});

	it("rejects a file that is not a recording", async () => {
		const directory = tempDir("hf-other-");
		mkdirSync(directory, { recursive: true });
		const path = join(directory, "notes.txt");
		writeFileSync(path, "x");
		const { code, sent } = await upload(device(), path);
		expect(code).toBe(2);
		expect(sent).toEqual([]);
	});
});
