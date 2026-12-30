import { readFileSync } from "node:fs";
import { MCP_AGENT_TOOLS } from "@harnessforce/semconv";
import { describe, expect, it } from "vitest";
import {
	linkingGuide,
	usingHarnessforceBody,
} from "../src/using-harnessforce.js";

const linking = readFileSync(
	new URL(
		"../../../plugins/harnessforce/skills/using-harnessforce/linking.md",
		import.meta.url,
	),
	"utf8",
)
	.replace(/\r\n/g, "\n")
	.trimEnd();

const skill = readFileSync(
	new URL(
		"../../../plugins/harnessforce/skills/using-harnessforce/SKILL.md",
		import.meta.url,
	),
	"utf8",
).replace(/\r\n/g, "\n");

// correlation.md「using-harnessforce」: 注入する本文はfrontmatterを除いたSKILL.mdの本文で、80行以内。
describe("using-harnessforce body", () => {
	it("is the SKILL.md without its frontmatter", () => {
		expect(skill.startsWith("---\n")).toBe(true);
		expect(skill.endsWith(`${usingHarnessforceBody}\n`)).toBe(true);
		expect(usingHarnessforceBody).not.toContain("description:");
	});

	it("stays within 80 lines", () =>
		expect(usingHarnessforceBody.split("\n").length).toBeLessThanOrEqual(80));

	it.each([
		"## The rule",
		"## Session ID",
		"## What is sent, and when",
		"## What is not collected",
		"## Red Flags",
		"## Priority",
	])("has the section %s in order", (heading) =>
		expect(usingHarnessforceBody).toContain(heading),
	);

	// correlation.md「using-harnessforce」の5: Red Flagsの言い訳は9つ。
	it("lists the nine Red Flags of the spec", () => {
		const section = /## Red Flags\n([\s\S]*?)\n## Priority/.exec(
			usingHarnessforceBody,
		)?.[1];
		const redFlags = section?.match(/^\| (?!Thought \||---).+$/gm);
		expect(redFlags).toHaveLength(9);
		expect(usingHarnessforceBody).toContain(
			"| `harnessforce session start` answered `conflict`, so I will run it again or try another session ID |",
		);
	});

	// correlation.md「using-harnessforce」の1: 過去の作業の問いは、名指したMCPのtoolから答える。契約に無いtoolは名指さない。
	it("names the MCP tools that answer questions about past work, all of them in the contract", () => {
		const row = /^\| The user asks about past work .+$/m.exec(
			usingHarnessforceBody,
		)?.[0];
		const tools = [...(row ?? "").matchAll(/`([a-z]+_[a-z_]+)`/g)].map(
			(match) => match[1] as string,
		);
		expect(tools).toEqual([
			"list_sessions",
			"aggregate_sessions",
			"search_logs",
			"list_evaluations",
			"get_session",
			"search_artifacts",
			"get_metric_catalog",
			"get_metric_series",
		]);
		for (const tool of tools) expect(MCP_AGENT_TOOLS).toHaveProperty([tool]);
	});

	// 同: 本文を読むtoolと、消す、止める、設定を変えるtoolを勧めない。
	it("recommends no tool that reads content, deletes, revokes or changes settings", () =>
		expect(usingHarnessforceBody).not.toMatch(
			/`(get_content|(delete|revoke|update|set|accept|retry|unlink|create)_[a-z_]+)`/,
		));

	it("starts insights only when the user asks, and leaves the Codex entry to the user", () => {
		expect(usingHarnessforceBody).toContain(
			"Claude Code: the `harnessforce:insights` command, started with the Skill tool. Codex: ask the user to run `$harnessforce:propose-improvements`. Do not start either when the user has not asked",
		);
	});

	// correlation.md「using-harnessforce」の1: 公開済みのCLIで、選択の保存と反映が1回で済むcommandを示す。
	it("tells the user once how to turn on the MCP server when its tools are missing", () => {
		expect(usingHarnessforceBody).toContain(
			"say so once per session instead of passing over it",
		);
		expect(usingHarnessforceBody).toContain(
			"Run `harnessforce login --mcp on` in a terminal, then restart the agent.",
		);
		expect(usingHarnessforceBody).not.toContain("claude plugin install");
	});

	// Codexはsend-contentでは引数と出力を止められず、転送口がforward/attributes.tsの規則で送信前に落とす（cli/test/forward/server.test.ts）。
	it("says what Codex emits whatever the user chose, and that the forwarder removes it before sending after off", () => {
		expect(usingHarnessforceBody).toContain(
			"Codex emits tool arguments and output whatever the user chose; the local forwarder removes them before sending after `harnessforce config set send-content off`.",
		);
	});

	// correlation.md「using-harnessforce」: 第三者のpluginの文として、強調で利用者の指示より強く読ませない。
	it("states the rules without emphasis", () =>
		expect(usingHarnessforceBody).not.toMatch(
			/<[A-Z_]+>|\b(MUST|NEVER|ALWAYS|IMPORTANT)\b/,
		));

	it("keeps the sections in the specified order", () => {
		const headings = usingHarnessforceBody.match(/^## .+$/gm);
		expect(headings).toEqual([
			"## The rule",
			"## Session ID",
			"## What is sent, and when",
			"## What is not collected",
			"## Red Flags",
			"## Priority",
		]);
	});
});

// client-collection-control.md「session contextの量」: `minimal`が注入する道案内。全文と同じ入口とcommandを示す。
describe("the linking guide", () => {
	const rule =
		/## The rule\n([\s\S]*?)\n## /.exec(usingHarnessforceBody)?.[1] ?? "";
	const commandsOf = (text: string) =>
		[...new Set(text.match(/harnessforce session [a-z]+/g))].sort();

	it("is linking.md", () => expect(linkingGuide).toBe(linking));

	it("stays within 1 KiB and 5 lines", () => {
		expect(Buffer.byteLength(linking)).toBeLessThanOrEqual(1024);
		expect(linking.split("\n").length).toBeLessThanOrEqual(5);
	});

	it("names the same commands as the rule of the full text", () => {
		expect(commandsOf(linking)).toEqual([
			"harnessforce session candidates",
			"harnessforce session complete",
			"harnessforce session start",
		]);
		expect(commandsOf(rule)).toEqual(commandsOf(linking));
	});

	it.each([
		"`record-session`",
		"`ENG-42`",
		"`HARNESSFORCE_ISSUE`",
		"even mid-session",
		"The work commits changes and no Issue is named",
		"the Issue in the branch name if it resolves",
		"ask the user once per session ID whether to link an existing Issue",
		"`harnessforce session --help`",
	])("shares the entry %s with the rule of the full text", (entry) => {
		expect(linking).toContain(entry);
		expect(rule).toContain(entry);
	});

	// 3つの入口のどれで始めたSessionも完了させる。入口の行だけを読むagentが、branchや候補から始めたSessionを残さないためである。
	it("closes a Session started from any entry, in both texts", () => {
		expect(linking).toContain(
			"Whichever way a Session started, run `harnessforce session complete` with its `session_id` when the work ends.",
		);
		expect(rule).toContain(
			"Whichever row started a Session, run `harnessforce session complete` with its `session_id` when the work ends.",
		);
	});

	it("keeps the subagent and the content rules of the full text", () => {
		expect(linking).toContain(
			"A delegated subagent does not record; its parent does.",
		);
		expect(linking).toContain(
			"Never pass prompts, code, or secrets to these commands.",
		);
	});
});
