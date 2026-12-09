import { readFileSync } from "node:fs";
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

	// openai/codex rust-v0.174.0のcodex-rs/otel/src/tool_result.rsとcodex-rs/protocol/src/config_types.rs（max_bytesの既定2048）: Codexは引数を全量、出力を既定2 KiBまで送り、send-contentでは止まらない。
	it("says what Codex sends whatever the user chose, and that Harnessforce does not store it after off", () => {
		expect(usingHarnessforceBody).toContain(
			"Codex telemetry carries tool arguments in full and tool output up to 2 KiB (Codex's default limit) whatever the user chose; after `harnessforce config set send-content off`, Harnessforce does not store them.",
		);
		expect(usingHarnessforceBody).not.toContain("results up to 2 KiB");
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
