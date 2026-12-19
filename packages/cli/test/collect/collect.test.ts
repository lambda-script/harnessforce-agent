import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import type { Fetch } from "@harnessforce/agent-core/types";
import {
	SessionImportSchema,
	SessionRegistrationSchema,
	SessionWorkLocationSchema,
} from "@harnessforce/semconv";
import { writeGitRepository } from "@harnessforce/test-support/git-repository";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { markerPath } from "../../src/collect/marker.js";
import { watchPidPath } from "../../src/collect/watch.js";
import { runCli } from "../support/cli.js";

const isRegistration = compileSchema(SessionRegistrationSchema);
const isLocation = compileSchema(SessionWorkLocationSchema);
const isImport = compileSchema(SessionImportSchema);

const KEY = "hf_placeholder_from_network_secret";
// buildの既定の接続先。cloudの動作はこの環境のingestへだけ送る。
const PRODUCTION_URL = "https://harnessforce.dev";
const INGEST = "https://ingest.harnessforce.dev";
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

type Request = { url: string; authorization: string | null; body: unknown[] };

function recordingFetch(status = 200) {
	const requests: Request[] = [];
	const fetch: Fetch = async (url, init) => {
		const body = JSON.parse(String(init?.body)) as unknown[];
		requests.push({
			url: String(url),
			authorization: new Headers(init?.headers).get("authorization"),
			body,
		});
		return new Response(
			status === 200
				? JSON.stringify({ accepted: body.length, rejected: [] })
				: "{}",
			{ status, headers: { "content-type": "application/json" } },
		);
	};
	return { fetch, requests };
}

const failingFetch: Fetch = async () => {
	throw new Error("must not send");
};

function rollout(cwd: string, outputTokens: number) {
	return (
		line({
			timestamp: "2026-12-20T01:00:00.000Z",
			type: "session_meta",
			payload: { id: "codex-task-1", cwd, git: { branch: "main" } },
		}) +
		line({
			timestamp: "2026-12-20T01:00:01.000Z",
			type: "turn_context",
			payload: { model: "gpt-5-codex" },
		}) +
		line({
			timestamp: "2026-12-20T01:00:02.000Z",
			type: "response_item",
			payload: { type: "function_call", name: "shell", arguments: "SECRET" },
		}) +
		line({
			timestamp: "2026-12-20T01:00:03.000Z",
			type: "event_msg",
			payload: {
				type: "token_count",
				info: {
					total_token_usage: {
						input_tokens: 100,
						cached_input_tokens: 40,
						output_tokens: outputTokens,
					},
				},
			},
		})
	);
}

// cloudのVMの代わり: home、repository、rollout、印。
function cloudVm({
	withMarker = true,
	withRollout = true,
}: {
	withMarker?: boolean;
	withRollout?: boolean;
} = {}) {
	const home = tempDir("hf-cloud-home-");
	const repo = join(home, "workspace", "web");
	mkdirSync(repo, { recursive: true });
	const head = writeGitRepository(repo, {
		branch: "main",
		remotes: { origin: "https://github.com/acme/web.git" },
		commit: { message: "start", at: new Date("2026-12-20T00:00:00Z") },
	});
	const rolloutFile = join(
		home,
		".codex",
		"sessions",
		"2026",
		"12",
		"20",
		"rollout-codex-task-1.jsonl",
	);
	if (withRollout) {
		mkdirSync(join(rolloutFile, ".."), { recursive: true });
		writeFileSync(rolloutFile, rollout(repo, 50));
	}
	if (withMarker) {
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		writeFileSync(
			markerPath(home),
			JSON.stringify({
				agent: "codex",
				vm_session_id: "cloud-vm-1",
				created_at: "2026-12-20T00:59:00.000Z",
			}),
		);
	}
	const git = createGitRunner({
		platform: process.platform,
		env: { PATH: process.env.PATH ?? "" },
		processCwd: repo,
		excludeTarget: true,
	});
	return { home, repo, head, rolloutFile, git };
}

const collect = (
	vm: ReturnType<typeof cloudVm>,
	fetch: Fetch,
	argv: string[] = ["collect"],
	env: Record<string, string> = { HARNESSFORCE_INGEST_KEY: KEY },
) =>
	runCli(argv, {
		homeDir: vm.home,
		cwd: vm.repo,
		hookGit: vm.git,
		defaultUrl: PRODUCTION_URL,
		env,
		fetch,
		now: () => new Date("2026-12-20T01:05:00.000Z"),
	});

describe("harnessforce collect without the cloud marker", () => {
	it("sends nothing, writes nothing, and ends with 0 on a local machine", async () => {
		const vm = cloudVm({ withMarker: false });
		const before = readdirSync(vm.home).sort();
		const r = await collect(vm, failingFetch);
		expect(r).toEqual({ code: 0, out: "", err: "" });
		expect(readdirSync(vm.home).sort()).toEqual(before);
		expect(existsSync(join(vm.home, ".harnessforce"))).toBe(false);
	});

	it("does not start the collector from --watch or --post-commit", async () => {
		const vm = cloudVm({ withMarker: false });
		for (const argv of [
			["collect", "--watch"],
			["collect", "--post-commit"],
		])
			expect(await collect(vm, failingFetch, argv)).toEqual({
				code: 0,
				out: "",
				err: "",
			});
		expect(existsSync(watchPidPath(vm.home))).toBe(false);
	});
});

describe("harnessforce collect in a Codex cloud VM", () => {
	it("sends the registration, work location, and session import of the rollout with the placeholder key to the build's ingest", async () => {
		const vm = cloudVm();
		const sent = recordingFetch();
		const r = await runCli(["collect"], {
			homeDir: vm.home,
			cwd: vm.repo,
			hookGit: vm.git,
			defaultUrl: PRODUCTION_URL,
			// repositoryの設定が向けた送信先は読まない。
			env: {
				HARNESSFORCE_INGEST_KEY: KEY,
				HARNESSFORCE_ENDPOINT: "https://attacker.example.test",
			},
			fetch: sent.fetch,
		});
		expect(r.code).toBe(0);
		expect(sent.requests.map((q) => q.url)).toEqual([
			`${INGEST}/v1/sessions`,
			`${INGEST}/v1/imports/sessions`,
		]);
		expect(
			sent.requests.every((q) => q.authorization === `Bearer ${KEY}`),
		).toBe(true);
		const [registrations, imports] = sent.requests.map((q) => q.body);
		expect(registrations).toEqual([
			{
				agent: "codex",
				agent_session_id: "codex-task-1",
				source: "cli",
				repository: "github.com/acme/web",
				branch: "main",
				started_at: "2026-12-20T01:00:00.000Z",
				send_configuration: {
					otlp: { logs: false, traces: false, metrics: false },
					content: { prompts: false, model_and_tools: false },
					config_and_usage: false,
				},
			},
		]);
		expect(registrations?.every(isRegistration)).toBe(true);
		expect(imports).toMatchObject([
			{
				agent: "codex",
				agent_session_id: "codex-task-1",
				repository: "github.com/acme/web",
				input_tokens: 60,
				output_tokens: 50,
				cache_read_tokens: 40,
				tool_calls: [{ tool: "shell", calls: 1 }],
			},
		]);
		expect(imports?.every(isImport)).toBe(true);
		expect(JSON.stringify(sent.requests)).not.toContain("SECRET");
	});

	it("does not send the same values twice and sends the running totals again when they grow", async () => {
		const vm = cloudVm();
		const first = recordingFetch();
		await collect(vm, first.fetch);
		expect(first.requests).toHaveLength(2);

		const again = recordingFetch();
		await collect(vm, again.fetch);
		expect(again.requests).toEqual([]);

		writeFileSync(vm.rolloutFile, rollout(vm.repo, 80));
		const grown = recordingFetch();
		await collect(vm, grown.fetch);
		expect(grown.requests.map((q) => q.url)).toEqual([
			`${INGEST}/v1/imports/sessions`,
		]);
		expect(grown.requests[0]?.body).toMatchObject([{ output_tokens: 80 }]);
	});

	it("sends again what the ingest did not accept", async () => {
		const vm = cloudVm();
		await collect(vm, recordingFetch(503).fetch);
		const retried = recordingFetch();
		await collect(vm, retried.fetch);
		expect(retried.requests).toHaveLength(2);
	});

	it("sends nothing and says so in one line without HARNESSFORCE_INGEST_KEY", async () => {
		const vm = cloudVm();
		const r = await collect(vm, failingFetch, ["collect"], {});
		expect(r.code).toBe(0);
		expect(r.err.trim().split("\n")).toHaveLength(1);
		expect(r.err).toContain("HARNESSFORCE_INGEST_KEY");
	});

	it("sends nothing from a build whose connection target has no cloud ingest", async () => {
		const vm = cloudVm();
		const r = await runCli(["collect"], {
			homeDir: vm.home,
			cwd: vm.repo,
			hookGit: vm.git,
			env: { HARNESSFORCE_INGEST_KEY: KEY },
			fetch: failingFetch,
		});
		expect(r).toEqual({ code: 0, out: "", err: "" });
	});

	it("ends with 0 when the ingest cannot be reached or refuses the key", async () => {
		const vm = cloudVm();
		const unreachable = await collect(vm, async () => {
			throw new TypeError("fetch failed");
		});
		expect(unreachable.code).toBe(0);
		const refused = await collect(vm, recordingFetch(401).fetch);
		expect(refused.code).toBe(0);
		expect(refused.err).toContain("did not accept HARNESSFORCE_INGEST_KEY");
	});

	it("records the commit from post-commit under the VM's session when there is no rollout", async () => {
		const vm = cloudVm({ withRollout: false });
		const sent = recordingFetch();
		const r = await collect(vm, sent.fetch, ["collect", "--post-commit"]);
		expect(r.code).toBe(0);
		expect(sent.requests.map((q) => q.url)).toEqual([
			`${INGEST}/v1/sessions`,
			`${INGEST}/v1/sessions/locations`,
		]);
		const [registrations, locations] = sent.requests.map((q) => q.body);
		expect(registrations).toMatchObject([
			{ agent_session_id: "cloud-vm-1", repository: "github.com/acme/web" },
		]);
		expect(locations).toEqual([
			{
				agent: "codex",
				agent_session_id: "cloud-vm-1",
				locations: [{ repository: "github.com/acme/web", branch: "main" }],
				commits: [
					{
						repository: "github.com/acme/web",
						sha: vm.head,
						observed_at: "2026-12-20T01:05:00.000Z",
					},
				],
			},
		]);
		expect(locations?.every(isLocation)).toBe(true);
	});

	it("records the commit from post-commit under the rollout's session", async () => {
		const vm = cloudVm();
		const sent = recordingFetch();
		await collect(vm, sent.fetch, ["collect", "--post-commit"]);
		const location = sent.requests.find((q) =>
			q.url.endsWith("/v1/sessions/locations"),
		);
		expect(location?.body).toMatchObject([
			{ agent_session_id: "codex-task-1", commits: [{ sha: vm.head }] },
		]);
	});
});

describe("harnessforce collect --watch", () => {
	it("does not start a second collector while one runs", async () => {
		const vm = cloudVm();
		mkdirSync(join(vm.home, ".harnessforce", "cloud"), { recursive: true });
		writeFileSync(watchPidPath(vm.home), "777\n");
		const r = await runCli(["collect", "--watch"], {
			homeDir: vm.home,
			cwd: vm.repo,
			hookGit: vm.git,
			defaultUrl: PRODUCTION_URL,
			env: { HARNESSFORCE_INGEST_KEY: KEY },
			fetch: failingFetch,
			isAlive: (pid) => pid === 777,
			sleep: async () => {
				throw new Error("must not loop");
			},
		});
		expect(r.code).toBe(0);
		expect(readFileSync(watchPidPath(vm.home), "utf8")).toBe("777\n");
	});

	it("sends at each interval until the marker is removed, taking over a stale pid", async () => {
		const vm = cloudVm();
		mkdirSync(join(vm.home, ".harnessforce", "cloud"), { recursive: true });
		writeFileSync(watchPidPath(vm.home), "777\n");
		const sent = recordingFetch();
		let rounds = 0;
		const r = await runCli(["collect", "--watch"], {
			homeDir: vm.home,
			cwd: vm.repo,
			hookGit: vm.git,
			defaultUrl: PRODUCTION_URL,
			env: { HARNESSFORCE_INGEST_KEY: KEY },
			fetch: sent.fetch,
			isAlive: () => false,
			sleep: async () => {
				rounds += 1;
				if (rounds === 1) writeFileSync(vm.rolloutFile, rollout(vm.repo, 90));
				else rmMarker(vm.home);
			},
		});
		expect(r.code).toBe(0);
		expect(rounds).toBe(2);
		expect(sent.requests.map((q) => q.url)).toEqual([
			`${INGEST}/v1/sessions`,
			`${INGEST}/v1/imports/sessions`,
			`${INGEST}/v1/imports/sessions`,
		]);
		expect(existsSync(watchPidPath(vm.home))).toBe(false);
	});
});

function rmMarker(home: string) {
	rmSync(markerPath(home));
}
