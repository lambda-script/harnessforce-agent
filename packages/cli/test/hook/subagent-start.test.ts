import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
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
	options: { env?: Record<string, string>; status?: number } = {},
) {
	const sent: { url: string; body: unknown }[] = [];
	const { keychain } = fakeKeychain({
		items: {
			[ingestKeyAccount(WORKSPACE)]: KEY,
			[ingestOriginAccount(WORKSPACE)]: "https://ingest.example.test",
		},
	});
	const result = runCli(["hook", "subagent-start"], {
		homeDir: tempDir("hf-codex-home-"),
		env: {
			HARNESSFORCE_WORKSPACE_ID: WORKSPACE,
			HARNESSFORCE_ENDPOINT: ENDPOINT,
			...options.env,
		},
		keychain,
		now: () => NOW,
		hookGit: git as never,
		hookTmpDir: tempDir("hf-codex-tmp-"),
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
	});
	return { result, sent };
}

const registration = (extra: Record<string, unknown> = {}) => ({
	agent: "codex",
	agent_session_id: CHILD,
	repository: "github.com/acme/web",
	branch: "eng-42-login",
	commit: "a".repeat(40),
	source: "hook",
	started_at: NOW.toISOString(),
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

	// stdoutの平文はsubagentのcontextに加えられるため、送れなくても何も出さない。
	it("prints nothing to stdout when the key is revoked", async () => {
		const { result } = subagentStart({ agent_id: CHILD }, { status: 401 });

		const { code, out } = await result;
		expect({ code, out }).toEqual({ code: 0, out: "" });
	});

	it.each([
		["without an agent_id", {}],
		["with an agent_id holding whitespace", { agent_id: "a b" }],
		["outside a repository", { agent_id: CHILD, cwd: "/elsewhere" }],
	])("sends nothing %s", async (_name, input) => {
		const { result, sent } = subagentStart(input);

		expect((await result).code).toBe(0);
		expect(sent).toEqual([]);
	});
});
