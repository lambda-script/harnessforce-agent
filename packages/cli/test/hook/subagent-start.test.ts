import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { writeTree } from "@harnessforce/test-support/write-tree";
import { describe, expect, it } from "vitest";
import { writeSessionDecision } from "../../src/allow/records.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import { allowRepositories } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";

// correlation.md「Codexのhook」の`harnessforce hook subagent-start`。subagentのthreadを、作業directoryのrepository、branch、
// commitで別のsessionとして登録する。
const WORKSPACE = "019f0000-0000-7000-8000-000000000001";
const ENDPOINT = "https://ingest.example.test/base";
const KEY = "hf_ik_secretkeyvalue";
const NOW = new Date("2026-11-30T12:00:00Z");
const PARENT = "019f0000-0000-7000-8000-0000000000aa";
const CHILD = "019f0000-0000-7000-8000-0000000000bb";

const git = async (cwd: string, args: readonly string[]) => {
	if (cwd !== "/work/web") return undefined;
	const key = args.join(" ");
	if (key === "rev-parse --is-inside-work-tree") return "true";
	if (key === "remote") return "origin";
	if (key === "remote get-url origin") return "git@github.com:Acme/Web.git";
	if (key === "symbolic-ref --quiet --short HEAD") return "eng-42-login";
	if (key === "rev-parse --verify --quiet HEAD") return "a".repeat(40);
	return undefined;
};

function subagentStart(
	input: Record<string, unknown>,
	options: {
		env?: Record<string, string>;
		status?: number;
		managedDir?: string;
		codexConfig?: string;
		git?: typeof git;
		// 親のsessionの、開始時の判定の記録。falseなら記録が無い。
		isParentAllowed?: boolean;
		// 親のsessionが送るrepository。
		parentRepository?: string;
	} = {},
) {
	const homeDir = tempDir("hf-codex-home-");
	allowRepositories(homeDir, WORKSPACE, [
		{ repository: "github.com/acme/web", project_id: "p-web" },
		{ repository: "github.com/acme/api", project_id: "p-api" },
	]);
	const recorded =
		options.isParentAllowed === false
			? Promise.resolve()
			: writeSessionDecision(
					homeDir,
					"codex",
					PARENT,
					{
						result: "send",
						workspaceId: WORKSPACE,
						project: {
							id:
								options.parentRepository === "github.com/acme/api"
									? "p-api"
									: "p-web",
						},
						repository: options.parentRepository ?? "github.com/acme/web",
					},
					NOW.getTime(),
				);
	// hookを動かさずに終わるtestでは、homeが消えた後に記録の書き込みが失敗する。失敗は`run`の`await`でだけ受ける。
	recorded.catch(() => {});
	if (options.codexConfig !== undefined)
		writeTree(homeDir, { ".codex/config.toml": options.codexConfig });
	const sent: { url: string; body: unknown }[] = [];
	const { keychain } = fakeKeychain({
		items: {
			[ingestKeyAccount(WORKSPACE)]: KEY,
			[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
		},
	});
	const result = recorded.then(() =>
		runCli(["hook", "subagent-start"], {
			homeDir,
			env: {
				HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
				HARNESSFORCE_ENDPOINT: ENDPOINT,
				...options.env,
			},
			keychain,
			now: () => NOW,
			hookGit: (options.git ?? git) as never,
			hookTmpDir: tempDir("hf-codex-tmp-"),
			...(options.managedDir ? { managedDir: options.managedDir } : {}),
			readStdin: async () =>
				Buffer.from(
					JSON.stringify({
						session_id: PARENT,
						cwd: "/work/web",
						hook_event_name: "SubagentStart",
						turn_id: "turn-1",
						agent_type: "default",
						...input,
					}),
				),
			fetch: async (url, init) => {
				sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
				return new Response(null, { status: options.status ?? 202 });
			},
		}),
	);
	return { result, sent };
}

// client-collection-control.md「metadataだけの構成」: 利用者用のkeyで送る端末が名乗る送信の構成。
const SENDS_ALL = {
	otlp: { logs: true, traces: true, metrics: true },
	content: { prompts: true, model_and_tools: true },
	config_and_usage: true,
};
const registration = (extra: Record<string, unknown> = {}) => ({
	agent: "codex",
	agent_session_id: CHILD,
	repository: "github.com/acme/web",
	branch: "eng-42-login",
	commit: "a".repeat(40),
	source: "hook",
	started_at: NOW.toISOString(),
	send_configuration: SENDS_ALL,
	...extra,
});

describe("harnessforce hook subagent-start", () => {
	it("registers the subagent's thread with the repository of the working directory", async () => {
		const { result, sent } = subagentStart({ agent_id: CHILD });

		expect(await result).toEqual({ code: 0, out: "", err: "" });
		expect(sent).toEqual([
			{ url: `${ENDPOINT}/v1/sessions`, body: [registration()] },
		]);
	});

	it("names the Issue of HARNESSFORCE_ISSUE like the parent's registration", async () => {
		const { result, sent } = subagentStart(
			{ agent_id: CHILD },
			{ env: { HARNESSFORCE_ISSUE: "ENG-42" } },
		);

		await result;
		expect(sent[0]?.body).toEqual([
			registration({ source: "cli", issue_identifier: "ENG-42" }),
		]);
	});

	// Workspace用のkeyではsource=cliを名乗らない（`hook session-start`と同じ）。
	it("does not name the Issue when it sends with the Workspace key", async () => {
		const { result, sent } = subagentStart(
			{ agent_id: CHILD },
			{
				env: { HARNESSFORCE_ISSUE: "ENG-42" },
				managedDir: managedDir({
					env: {
						HARNESSFORCE_INGEST_KEY: "hf_ik_ws_workspace",
						HARNESSFORCE_ENDPOINT: ENDPOINT,
					},
				}),
			},
		);

		await result;
		// Workspace用のkeyの端末は端末の選択の対象外で、送信の構成を名乗らない。
		const { send_configuration: _, ...withoutSendConfiguration } =
			registration();
		expect(sent[0]?.body).toEqual([withoutSendConfiguration]);
	});

	// stdoutの平文はsubagentのcontextに加えられるため、送れなくても何も出さない。
	it.each([401, 500])(
		"prints nothing to stdout and one line to stderr when the send gets %i",
		async (status) => {
			const { result } = subagentStart({ agent_id: CHILD }, { status });

			const { code, out, err } = await result;
			expect({ code, out }).toEqual({ code: 0, out: "" });
			expect(err).toMatch(/^harnessforce: session registration \S.*\n$/);
		},
	);

	it.each([
		["without an agent_id", {}],
		["with an agent_id holding whitespace", { agent_id: "a b" }],
		["outside a repository", { agent_id: CHILD, cwd: "/elsewhere" }],
	])("sends nothing %s", async (_name, input) => {
		const { result, sent } = subagentStart(input);

		expect((await result).code).toBe(0);
		expect(sent).toEqual([]);
	});

	// correlation.md「Codexのhook」: subagentのSessionも構成を受け取る。
	it("sends the codex config snapshot under the subagent's thread, but not outside a repository", async () => {
		const snapshot = {
			url: `${ENDPOINT}/v1/config-snapshots`,
			body: [
				{
					agent: "codex",
					agent_session_id: CHILD,
					components: [
						expect.objectContaining({ kind: "model", id: "gpt-5.5" }),
					],
				},
			],
		};
		const inside = subagentStart(
			{ agent_id: CHILD },
			{ codexConfig: 'model = "gpt-5.5"\n' },
		);
		expect(await inside.result).toEqual({ code: 0, out: "", err: "" });
		expect(inside.sent).toContainEqual(snapshot);
		expect(inside.sent).toHaveLength(2);

		const outside = subagentStart(
			{ agent_id: CHILD },
			{ codexConfig: 'model = "gpt-5.5"\n', git: async () => undefined },
		);
		// 利用者用のkeyでは、gitのrepositoryの外でconfig snapshotも送らない。
		await outside.result;
		expect(outside.sent).toEqual([]);
	});

	// correlation.md「Codexのhook」: 親のsessionの判定が`send`で、subagentの`cwd`の判定が親と同じWorkspaceとProjectの場合だけ送る。
	it.each([
		["the parent session has no recorded decision", { isParentAllowed: false }],
		[
			"the subagent works in a repository of another project",
			{ parentRepository: "github.com/acme/api" },
		],
	])("sends nothing when %s", async (_name, options) => {
		const { result, sent } = subagentStart(
			{ agent_id: CHILD },
			{ codexConfig: 'model = "gpt-5.5"\n', ...options },
		);
		expect(await result).toEqual({ code: 0, out: "", err: "" });
		expect(sent).toEqual([]);
	});

	it("writes a failed snapshot to stderr only", async () => {
		const { result } = subagentStart(
			{ agent_id: CHILD },
			{ codexConfig: 'model = "gpt-5.5"\n', status: 500 },
		);
		const { out, err } = await result;
		expect(out).toBe("");
		expect(err).toContain("harnessforce: config snapshot failed (");
	});
});
