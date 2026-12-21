import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (p: string) =>
	JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));

describe("plugin skeleton", () => {
	const marketplace = read(".claude-plugin/marketplace.json");
	const plugin = read("plugins/harnessforce/.claude-plugin/plugin.json");

	it("matches the install command in onboarding (harnessforce@harnessforce-agent)", () => {
		expect(marketplace.name).toBe("harnessforce-agent");
		expect(marketplace.plugins).toEqual([
			expect.objectContaining({
				name: "harnessforce",
				source: "./distribution/harnessforce",
			}),
			// client-collection-control.md「MCP serverの切り替え」: MCP serverだけを持つplugin。
			expect.objectContaining({
				name: "harnessforce-mcp",
				source: "./distribution/harnessforce-mcp",
			}),
		]);
		expect(plugin.name).toBe("harnessforce");
		expect(
			read("plugins/harnessforce-mcp/.claude-plugin/plugin.json").name,
		).toBe("harnessforce-mcp");
	});

	// Claude Codeは、build の出力をcommitしたGitHubのfolder（scripts/write-distribution.mjs）から導入する。
	// 公式の一覧と組織の配布（Sync from GitHub）がnpmのsourceを受け付けないためである。claude.aiの同期は
	// `git-subdir`と版のtagの`ref`のsourceを検証で落としたため、marketplaceと同じrepositoryの相対pathで指す
	// （docs/specs/claude-code-marketplace.md）。相対pathはmarketplaceと同じcommitを読むので、tagのmarketplaceはその版を配る。
	it("installs each plugin for Claude Code from its folder in the same commit as the marketplace", () => {
		for (const entry of marketplace.plugins) {
			expect(entry.source).toBe(`./distribution/${entry.name}`);
			expect(entry).not.toHaveProperty("version");
		}
	});

	// 版を持たないnpmのsourceは置かない。Codexは引き続きnpmから導入する。
	it("installs each plugin for Codex from npm at the version of its package", () => {
		for (const entry of read(".agents/plugins/marketplace.json").plugins) {
			const pkg = read(`plugins/${entry.name}/package.json`);
			expect(entry.source).toEqual({
				source: "npm",
				package: pkg.name,
				version: pkg.version,
			});
			expect(entry).not.toHaveProperty("version");
		}
	});

	// hookのscriptはbuildの出力（plugins/harnessforce/dist/marketplace）にだけある。repositoryから直接導入しても存在しないscriptを起動しない。
	it("wires no hooks in the repository copy of the plugin", () =>
		expect(read("plugins/harnessforce/hooks/hooks.json")).toEqual({
			hooks: {},
		}));

	// MCP serverのURLはbuildの入力から作るため、buildの出力にだけ宣言する（correlation.md「接続先」）。
	it("declares no MCP server in the repository copy of the plugin", () =>
		expect(
			existsSync(new URL("../plugins/harnessforce/.mcp.json", import.meta.url)),
		).toBe(false));

	// `network`は情報の欄で、hostを許可も遮断もしない。宣言が無いと申請の審査が「宣言の無い送り先」と読む。
	// hookが送る先と、READMEが「leaves your machine」に書く先は、必ずここに載せる。
	it("declares the hosts the hooks, the CLI and the diagram skill reach in network.hosts", () => {
		const hosts: string[] = plugin.network.hosts;
		expect(hosts).toEqual(
			expect.arrayContaining(["ingest.harnessforce.dev", "harnessforce.dev"]),
		);
		expect(new Set(hosts).size).toBe(hosts.length);
		for (const host of hosts) expect(host).toMatch(/^(\*\.)?[a-z0-9.-]+$/);
		const readme = readFileSync(
			new URL("../plugins/harnessforce/README.md", import.meta.url),
			"utf8",
		);
		for (const host of hosts) expect(readme).toContain(host);
	});

	// buildがpackage.jsonの版を書く。sourceに版を置くと、sourceを直接読む開発とevalに古い版が見える。
	it("leaves the version to the build", () =>
		expect(plugin).not.toHaveProperty("version"));

	it("declares the public license and repository", () => {
		expect(plugin.license).toBe("Apache-2.0");
		expect(plugin.repository).toBe(
			"https://github.com/lambda-script/harnessforce-agent",
		);
	});

	// Claude Codeはmarketplaceの説明を一覧と`/plugin`の画面に出す。`claude plugin validate --strict`も要求する。
	it("describes the marketplace, not only the plugin in it", () =>
		expect(marketplace.description).toEqual(expect.any(String)));

	// correlation.md「Codexのplugin」: CodexはrepositoryのmarketplaceとしてこのfileをClaude Code向けのfileより先に読む。
	// 2つのagentが同じmarketplaceの名前とpluginを読むよう、sourceと説明の他は同じ値に保つ。
	it("gives Codex the same marketplace in .agents/plugins/marketplace.json", () => {
		const names = (value: {
			plugins: { name: string; description: string }[];
		}) => value.plugins.map(({ name, description }) => ({ name, description }));
		const codex = read(".agents/plugins/marketplace.json");
		expect(codex.name).toBe(marketplace.name);
		expect(codex.owner).toEqual(marketplace.owner);
		expect(names(codex)).toEqual(names(marketplace));
	});

	// 同じpluginを2つのagentへ配る。
	it("describes the marketplace and the plugin for both Claude Code and Codex", () => {
		for (const description of [
			marketplace.description,
			marketplace.plugins[0].description,
			plugin.description,
			read("plugins/harnessforce/package.json").description,
		]) {
			expect(description).toContain("Claude Code");
			expect(description).toContain("Codex");
		}
	});
});

// correlation.md「Codexのplugin」: Codexだけが読むmanifestを、Claude Codeのmanifestと並べてsourceに置く。
describe("plugin manifest for Codex", () => {
	const manifest = read("plugins/harnessforce/.codex-plugin/plugin.json");
	const skillsDir = new URL("../plugins/harnessforce/skills/", import.meta.url);
	const codexSkillsDir = new URL(
		"../plugins/harnessforce/codex/skills/",
		import.meta.url,
	);
	const skillDirs = (dir: URL) =>
		readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();

	it("names the same plugin as the Claude Code manifest", () =>
		expect(manifest.name).toBe(
			read("plugins/harnessforce/.claude-plugin/plugin.json").name,
		));

	// buildがpackage.jsonの版を書く。Claude Codeのmanifestと同じく、sourceに版を置かない。
	it("leaves the version to the build", () =>
		expect(manifest).not.toHaveProperty("version"));

	// improvement-loop.md「Codexからの入口」: propose-improvementsもCodexへ配り、`$harnessforce:propose-improvements`の入口とする。
	// skillを足したら、Codexへ配るかをここで決める。
	// correlation.md「Codexのplugin」: `codex/skills/`の4つは、Claude Codeのcommandに当たるCodexだけの入口である。
	it("lists every skill and every Codex-only skill", () =>
		expect(manifest.skills).toEqual([
			...skillDirs(skillsDir).map((skill) => `./skills/${skill}`),
			...skillDirs(codexSkillsDir).map((skill) => `./codex/skills/${skill}`),
		]));

	it("has setup, status, import and help as Codex-only skills", () =>
		expect(skillDirs(codexSkillsDir)).toEqual([
			"help",
			"import",
			"setup",
			"status",
		]));

	// 同: `status`、`import`、`help`はClaude Codeのcommandの`disable-model-invocation`と同じく明示の入口とし、`setup`は外さない。
	it("keeps status, import and help out of the skills the model picks by itself, but not setup", () => {
		for (const skill of ["status", "import", "help"])
			expect(
				readFileSync(
					new URL(`${skill}/agents/openai.yaml`, codexSkillsDir),
					"utf8",
				),
			).toBe("policy:\n  allow_implicit_invocation: false\n");
		expect(
			existsSync(new URL("setup/agents/openai.yaml", codexSkillsDir)),
		).toBe(false);
	});

	it("names each Codex-only skill after its directory", () => {
		for (const skill of skillDirs(codexSkillsDir))
			expect(
				splitFrontmatter(
					readFileSync(new URL(`${skill}/SKILL.md`, codexSkillsDir), "utf8"),
				).frontmatter.name,
			).toBe(skill);
	});

	// 同: `.claude-plugin/plugin.json`は`codex/skills/`を指さず、Claude Codeへはcommandと同じ名前のskillを示さない。
	it("does not show the Codex-only skills to Claude Code", () =>
		expect(
			JSON.stringify(read("plugins/harnessforce/.claude-plugin/plugin.json")),
		).not.toContain("codex/skills"));

	// 同: `harnessforce insights`を起動して送るskillを、modelが自分で選ぶ一覧に載せない。明示の呼び出しは働く。
	it("keeps propose-improvements out of the skills the model picks by itself", () =>
		expect(
			readFileSync(
				new URL("propose-improvements/agents/openai.yaml", skillsDir),
				"utf8",
			),
		).toBe("policy:\n  allow_implicit_invocation: false\n"));

	it("points Codex at a hook file without hooks, an MCP file without servers, and no commands", () => {
		expect(manifest.hooks).toBe("./codex/hooks.json");
		expect(read("plugins/harnessforce/codex/hooks.json")).toEqual({
			hooks: {},
		});
		expect(manifest.mcpServers).toBe("./codex/mcp.json");
		expect(read("plugins/harnessforce/codex/mcp.json")).toEqual({
			mcpServers: {},
		});
		expect(manifest.commands).toEqual([]);
	});
});

const readText = (p: string) =>
	readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

function splitFrontmatter(markdown: string) {
	const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(markdown);
	if (!match) throw new Error("no frontmatter");
	return { frontmatter: parse(match[1] as string), body: match[2] as string };
}

const indexesOf = (text: string, words: string[]) =>
	words.map((word) => text.indexOf(word));

// correlation.md「MCP」: pluginに同梱し、agentへMCPのtoolの手順を示す。Agent Skillsの形式で書く。
describe("session recording skill", () => {
	const { frontmatter, body } = splitFrontmatter(
		readText("plugins/harnessforce/skills/record-session/SKILL.md"),
	);

	it("follows the Agent Skills frontmatter rules", () => {
		expect(frontmatter.name).toBe("record-session");
		expect(frontmatter.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
		expect(typeof frontmatter.description).toBe("string");
		expect(frontmatter.description.length).toBeGreaterThan(0);
		expect(frontmatter.description.length).toBeLessThanOrEqual(1024);
	});

	// client-collection-control.md「CLIで記録する」「CLIとMCPの順」: CLIを先に使い、MCPのtoolは`organization_managed`の端末だけで使う。
	it("walks the agent through the harnessforce session commands in the order of the spec", () => {
		const positions = indexesOf(body, [
			"`harnessforce session start --issue <identifier> --agent <agent> --agent-session-id <agent_session_id> --json`",
			"`harnessforce session candidates --agent-session-id <agent_session_id> <word>... --json`",
			"`harnessforce session complete --session-id <session_id> --json`",
		]);
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});

	it("uses the MCP tools only on a machine that answers organization_managed", () => {
		const section =
			/## When the machine is managed by your organization\n([\s\S]*?)\n## /.exec(
				body,
			)?.[1];
		for (const tool of [
			"`start_session`",
			"`get_issue`",
			"`list_issues`",
			"`complete_session`",
		]) {
			expect(section).toContain(tool);
			expect(body.split(tool)).toHaveLength(2);
		}
		expect(body).toMatch(
			/Use the Harnessforce MCP tools only when a command answers `organization_managed`/,
		);
	});

	it("passes the agent for Claude Code and Codex", () =>
		expect(body).toContain(
			"Pass `--agent claude_code` in Claude Code and `--agent codex` in Codex.",
		));

	// correlation.md「Codexの仕組みが強いる差」: networkと`~/.harnessforce`を使うため、sandboxの外での実行の承認を経る。
	it("says Codex runs the commands outside the sandbox", () =>
		expect(body).toMatch(
			/in Codex[^\n]*approve running it outside the sandbox/,
		));

	// correlation.md「session context」: SessionStartのhookがadditionalContextへ書く文言と同じ形を読む。
	it("reads the session id from the line the SessionStart hook adds", () =>
		expect(body).toContain(
			"`harnessforce agent_session_id: <agent_session_id>`",
		));

	it("uses the last session id in the context", () =>
		expect(body).toMatch(/several[^\n]*last/));

	it("starts again when the latest session id changes", () =>
		expect(body).toMatch(
			/differs[^\n]*run `harnessforce session start` once more[^\n]*`harnessforce session complete`/,
		));

	it("tells the user once to install the CLI when it is missing", () =>
		expect(body).toContain(
			'"The Harnessforce CLI is not installed, so the Session cannot be recorded. In Claude Code, run `/harnessforce:setup`. In Codex, run `$harnessforce:setup`"',
		));

	it("tells the user once how to log in when an organization-managed machine has no MCP tools either", () =>
		expect(body).toContain(
			'"This machine is managed by your organization, and the Harnessforce MCP server is not connected, so the Session cannot be recorded. In Claude Code, run `/mcp` and sign in to harnessforce. In Codex, run `codex mcp login harnessforce`, then start a new session"',
		));

	// correlation.md「skill」: hookが動いていない端末への直し方は、Claude CodeとCodexのどちらもsetupである。
	it("tells the user once to run setup when the hook is not running", () =>
		expect(body).toContain(
			'"The Harnessforce hook is not running, so the Session cannot be recorded. In Claude Code, run `/harnessforce:setup`. In Codex, run `$harnessforce:setup`"',
		));

	it("does not guess a session id missing from the context", () =>
		expect(body).toMatch(
			/do not guess[^\n]*do not run `harnessforce session start` or `harnessforce session complete`/,
		));

	// correlation.md「skill」: 同じsessionをhookが登録し、空の項目を埋めるため、repository等を渡さない。
	it("does not pass the repository, branch or commit", () =>
		expect(body).toMatch(
			/Do not pass the repository, branch, or commit[^\n]*hook/,
		));

	// correlation.md「MCP」: forbiddenとconflictは同じtokenとsessionでは変わらず、推測したIDは別のsessionに結び付く。
	it("tells the user and stops recording after forbidden or conflict", () => {
		expect(body).toContain("## When the Session cannot be linked");
		expect(body).toMatch(
			/`harnessforce session start` answers `forbidden`[^\n]*or `conflict`[^\n]*tell the user the reason as it is and continue the work/,
		);
		expect(body).toMatch(
			/even if the user names another Issue later, do not run `harnessforce session start` again[^\n]*do not run `harnessforce session complete`[^\n]*do not guess another session ID/,
		);
		expect(body).toMatch(
			/`harnessforce session complete` answers `forbidden` or `conflict`[^\n]*do not run it again/,
		);
	});

	// correlation.md「Issueを指定しない作業」: 既存のIssueから選ぶかを1回だけ尋ねる。
	it("asks once to pick an existing Issue for committing work without one", () => {
		expect(body).toContain("## When no Issue is specified");
		expect(body).toMatch(/Show the `candidates` it returns \(at most 5\)/);
		expect(body).toContain(
			"Ask only once per `harnessforce agent_session_id:` value. When `candidates` answers `already_asked`",
		);
		expect(body).toContain("`-status:resolved,not_planned <word>`");
	});

	it("never passes content to the commands", () =>
		expect(body).toContain(
			"Never pass prompts, code, or secrets to these commands.",
		));

	it("records no Plan, Decision or Definition of Done and creates no Issue", () => {
		for (const gone of [
			"record_plan",
			"record_action",
			"record_decision",
			"record_definition_of_done_items",
			"add_definition_of_done_item",
			"create_issue",
			"update_issue",
		])
			expect(body).not.toContain(gone);
		expect(body).toMatch(
			/does not record a Plan, a Decision, or a Definition of Done/,
		);
	});
});

const OTHER_HOOK_ERRORS =
	"Errors that other plugins' hooks show do not affect setup, so do not stop because of them, and do not hide them. Show the user each such error as it appeared, name the plugin and the hook that raised it when the error shows which one, and say in one sentence that it is not a failure of Harnessforce setup.";

// onboarding.md「チェックリスト」の手順4「自分の端末で設定する」。
describe("setup command", () => {
	const { frontmatter, body } = splitFrontmatter(
		readText("plugins/harnessforce/commands/setup.md"),
	);
	const NODE_REQUIRED =
		"Harnessforce hooks require Node.js 18 or later. Install Node.js, restart Claude Code, then run `/harnessforce:setup` again.";

	it("describes itself for the command list", () =>
		expect(frontmatter.description).toEqual(expect.any(String)));

	// onboarding.md「setupの手順」の手順8: Codexの端末には、pluginの2つのcommandとMCP serverへのログインも案内する。
	it("points Codex users to the plugin and the MCP login before restarting", () => {
		expect(body).toContain(
			"`codex plugin marketplace add lambda-script/harnessforce-agent`",
		);
		expect(body).toContain(
			"`codex plugin add harnessforce@harnessforce-agent`",
		);
		expect(body).toContain("`codex mcp login harnessforce`");
	});

	it("checks Node.js 18 first and stops with the onboarding message", () => {
		expect(body).toContain("`node --version`");
		expect(body).toContain("below 18");
		expect(body).toContain(NODE_REQUIRED);
		expect(body.indexOf("`node --version`")).toBeLessThan(
			body.indexOf("npm install -g"),
		);
	});

	// publicの経路: 公開したCLIをnpmから導入する（environments.md「接続先」）。
	it("installs the published CLI from npm in the repository copy", () =>
		expect(body).toContain("npm install -g @harnessforce/cli"));

	it("runs harnessforce login and harnessforce import, then asks for a restart before confirming the first event", () => {
		// `harnessforce login`は手順2にも現れるため、語の位置だけでは手順を特定できない。見出しの順序に、本文が実行する`harnessforce import`の位置を加えて確かめる。
		const positions = indexesOf(body, [
			"Check Node.js",
			"Check whether this run is after the restart",
			"Install the CLI",
			"Connect to Harnessforce",
			"Choose a preset",
			"Import past sessions",
			"`harnessforce import`",
			"Ask for a restart",
			"Confirm the first event",
		]);
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});

	// spec「setupが聞くこと」: 接続してから構成の画面をそのまま示し、構成を1回だけ聞く。Projectが2つ以上なら2回目にProjectを聞く。
	it("connects first, shows the preset screen as printed, and asks once for the preset", () => {
		const step = body.slice(
			body.indexOf("## 5. Choose a preset"),
			body.indexOf("## 6. Import past sessions"),
		);
		expect(body).toContain("`harnessforce login --connect-only`");
		expect(step).toContain(
			"Show the whole screen to the user as it is printed",
		);
		expect(step).toContain("This is the only question about what is sent");
		expect(step).toContain(
			"`harnessforce login --preset <metadata|team> --projects <key,...>`",
		);
		expect(body).toContain(
			'- No preset was chosen (step 5): "No preset was chosen, so this machine sends nothing. Run `/harnessforce:setup` again to choose one."',
		);
		expect(step).toContain(
			"tell the user to choose the same Workspace as in step 4",
		);
		expect(body.indexOf("`harnessforce login --connect-only`")).toBeLessThan(
			body.indexOf("`harnessforce login --preset <metadata|team>`"),
		);
		expect(body).not.toContain("send-content");
	});

	// 手順9: importするかを、先に実行した`harnessforce status --json`の構成で決める。
	it("reads the status before deciding whether to import after the restart", () => {
		const step = body.slice(body.indexOf("## 9. Confirm the first event"));
		const positions = indexesOf(step, [
			"First run `harnessforce status --json`",
			"`collection.preset.name` is `team`",
			"run `harnessforce import` again",
		]);
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});

	it("imports past sessions only with the team preset and keeps the line about this repository", () => {
		const step = body.slice(
			body.indexOf("## 6. Import past sessions"),
			body.indexOf("## 7. Show the remaining steps"),
		);
		expect(step).toContain(
			"Only when the user chose the team preset in step 5, run `harnessforce import`",
		);
		expect(step).toContain("`collection.decision.result` is not `send`");
	});

	// 他のpluginのhookのerrorは、止まらずに、Harnessforceのhookでないことを利用者へ伝える。
	it("goes on past other plugins' hook errors and tells the user they are not from Harnessforce", () => {
		expect(body).toContain(OTHER_HOOK_ERRORS);
		expect(body).not.toContain("do not mention them");
	});

	// onboarding.md「呼び出し」: agentがskillとして呼び出しても動くよう、agentからの呼び出しを禁じない。
	it("can be invoked by the agent as well as by the user", () =>
		expect("disable-model-invocation" in frontmatter).toBe(false));

	// onboarding.md「終わり方」: 終端2から5でだけ終わり、最後の1行に定めた文言を示す。
	it("ends only at the defined endings with their exact last lines", () => {
		for (const line of [
			NODE_REQUIRED,
			"Harnessforce setup stopped at step {n} ({name}). Fix the cause shown above, then run `/harnessforce:setup` again. Steps already done are safe to repeat.",
			"Harnessforce setup, part 1 of 2, is done. Restart Claude Code, then run `/harnessforce:setup` again in the new session. Part 2 checks that the first event arrived.",
			"Harnessforce setup is complete.",
		])
			expect(body).toContain(line);
	});

	// onboarding.md「setupの手順」の手順6、7、9と「`harnessforce status`」。
	it("reads the remaining steps with harnessforce status --json after importing and after the restart", () => {
		expect(body).toContain("`harnessforce status --json`");
		expect(body).toContain(
			"This repository is not assigned to a project, so its sessions were not imported. After connecting it to the GitHub App and assigning it to a project in Harnessforce, restart Claude Code and run `/harnessforce:setup` to import them.",
		);
		expect(body).toContain("Send this URL to the person responsible.");
		expect(body).toContain("Your workspace is ready.");
		expect(body).toContain("Your first session arrived.");
		const positions = indexesOf(body, [
			"Import past sessions",
			"Show the remaining steps",
			"Ask for a restart",
			"Confirm the first event",
		]);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});

	// onboarding.md「setupの手順」の手順5: loginが退役した利用枠のstatusLineを直した1行を、そのまま利用者へ伝える。
	it("passes on the line about the retired usage-limits status line in the connect step", () => {
		const connectStep = body.slice(
			body.indexOf("## 5. Choose a preset"),
			body.indexOf("## 6. Import past sessions"),
		);
		expect(connectStep).toContain(
			"If `harnessforce login` prints a line about the status line of the retired `harnessforce usage-limits` command, tell the user that line as it is.",
		);
	});

	// onboarding.md「やり直しと失敗からの復旧」の表。
	it("keeps going after a failed import and stops with a hint when npm cannot write", () => {
		expect(body).toContain(
			"Importing past sessions failed. Run `harnessforce import` later.",
		);
		expect(body).toContain(
			"npm cannot write to its global install location. Use a Node.js installed with a version manager such as nvm, or change npm's prefix to your own directory, then try again.",
		);
		expect(body).toContain("npm install -g @harnessforce/cli@latest");
	});

	// onboarding.md「setupの手順」の手順8: Codexを使う端末には再起動と`/hooks`のtrustを案内する。
	it("asks Codex users to restart Codex and trust the five hooks in /hooks", () =>
		expect(body).toMatch(
			/restart Codex[^\n]*`\/hooks`[^\n]*`SessionStart`, `UserPromptSubmit`, `SubagentStart`, `PostToolUse`, and `Stop`/,
		));

	it("relays what harnessforce login prints when the workspace stores no content", () => {
		expect(body).toMatch(
			/`harnessforce login` writes the content variables as `0` even with the team preset/,
		);
		expect(body).toContain("Collection & retention in the Workspace settings");
		expect(body).toMatch(/exits with code 0/);
	});
});

// onboarding.md「Codexの`$harnessforce:setup`」: `/harnessforce:setup`と同じ手順と文言で、Codexの差だけを変える。
describe("Codex setup skill", () => {
	const { frontmatter, body } = splitFrontmatter(
		readText("plugins/harnessforce/codex/skills/setup/SKILL.md"),
	);
	const claudeCode = splitFrontmatter(
		readText("plugins/harnessforce/commands/setup.md"),
	).body;
	const section = (text: string, heading: string) => {
		const start = text.indexOf(heading);
		return text.slice(start, text.indexOf("\n## ", start + heading.length));
	};
	const quotes = (text: string) =>
		text.split("\n").filter((line) => line.startsWith("> "));

	it("is called setup and is invoked by $harnessforce:setup", () => {
		expect(frontmatter.name).toBe("setup");
		expect(frontmatter.description).toMatch(/\$harnessforce:setup/);
	});

	it("ends only at the endings for Codex", () => {
		for (const line of [
			"Harnessforce hooks require Node.js 18 or later. Install Node.js, restart Codex, then run `$harnessforce:setup` again.",
			"Harnessforce setup stopped at step {n} ({name}). Fix the cause shown above, then run `$harnessforce:setup` again. Steps already done are safe to repeat.",
			"Harnessforce setup, part 1 of 2, is done. Restart Codex, trust the Harnessforce hooks when Codex asks (or in `/hooks`), then run `$harnessforce:setup` again in the new session. Part 2 checks that the first event arrived.",
			"Harnessforce setup is complete.",
		])
			expect(body).toContain(line);
		expect(body).not.toContain("/harnessforce:setup` again");
		expect(body).not.toContain("Restart Claude Code");
	});

	// 「文言の中の`/harnessforce:setup`は`$harnessforce:setup`に、Claude CodeはCodexに読み替える」。それ以外の示す文は同じ。
	it("shows the same lines as /harnessforce:setup, read for Codex", () => {
		const forCodex = (line: string) =>
			line
				.replaceAll("/harnessforce:setup", "$harnessforce:setup")
				.replaceAll("Claude Code", "Codex");
		const own = new Set(quotes(body));
		for (const line of quotes(claudeCode).filter(
			(line) => !line.startsWith("> Harnessforce setup, part 1 of 2"),
		))
			expect(own).toContain(forCodex(line));
	});

	it("asks for the preset in the same step as /harnessforce:setup", () =>
		expect(section(body, "## 5. Choose a preset")).toContain(
			"This is the only question about what is sent",
		));

	it("goes on past other plugins' hook errors and tells the user they are not from Harnessforce", () => {
		expect(body).toContain(OTHER_HOOK_ERRORS);
		expect(body).not.toContain("do not mention them");
	});

	it("asks to run the CLI outside the sandbox with a reason, and keeps the version checks inside", () => {
		const rule = section(body, "## Running outside the sandbox");
		for (const command of [
			"`npm install -g`",
			"`harnessforce login --connect-only`",
			"`harnessforce login --preset`",
			"`harnessforce import`",
			"`harnessforce status --json`",
		])
			expect(rule).toContain(command);
		expect(rule).toMatch(/Before asking, tell the user in one sentence/);
		expect(rule).toMatch(
			/Run `node --version` and `harnessforce --version` in the sandbox/,
		);
	});

	// 手順2: Codexのsessionに`HARNESSFORCE_WORKSPACE_ID`は無く、hookが加える行で再起動の後かを決める。
	it("decides the run after the restart from the session id line the hook adds", () => {
		const step = section(
			body,
			"## 2. Check whether this run is after the restart",
		);
		expect(step).toContain("`harnessforce agent_session_id:`");
		expect(step).not.toContain("HARNESSFORCE_WORKSPACE_ID");
		expect(step).toMatch(
			/has a `harnessforce agent_session_id:` line[^\n]*go to step 9/,
		);
		expect(step).toMatch(
			/no such line[^\n]*Skip steps 3 to 7 and go to step 8/,
		);
		expect(step).toMatch(
			/Otherwise go on to step 3[^\n]*every reason `harnessforce status --json` fails/,
		);
		// 手順4で接続しただけの端末（構成を選んでいない）は、やり直すと構成を聞く手順へ戻る。
		expect(step).toMatch(
			/`collection.preset` in the output is not `null`[^\n]*go to step 8/,
		);
	});

	// Codexはログインの後に始めたsessionでMCPのtoolを示す。再起動を1回で済ませるため、ログインを先にする。
	it("tells the MCP login, the restart and the hook trust in this order, without the plugin commands", () => {
		const step = section(body, "## 8. Ask for a restart");
		const positions = indexesOf(step, [
			"`codex mcp login harnessforce`",
			"restart Codex",
			"`SessionStart`, `UserPromptSubmit`, `SubagentStart`, `PostToolUse`, and `Stop`",
		]);
		expect(step).toContain("only when the MCP server is on");
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
		expect(body).not.toContain("codex plugin marketplace add");
		expect(body).not.toContain("codex plugin add");
		expect(section(body, "## 5. Choose a preset")).toMatch(
			/two commands that install the Harnessforce plugin for Codex and how to pin it\. Do not tell the user those lines/,
		);
	});

	it("asks for a Codex restart when the repository is not assigned", () =>
		expect(body).toContain(
			"> This repository is not assigned to a project, so its sessions were not imported. After connecting it to the GitHub App and assigning it to a project in Harnessforce, restart Codex and run `$harnessforce:setup` to import them.",
		));

	// Codexのsessionには`HARNESSFORCE_URL`が無い。HomeのURLは手順5の画面のURLを示す。
	it("takes the Home URL from the step URLs instead of HARNESSFORCE_URL", () => {
		expect(section(body, "## The Harnessforce Home")).toMatch(
			/`url` of step 5 in `steps` of the last `harnessforce status --json` that succeeded in this run[^\n]*has no step 5, leave the URL out/,
		);
		for (const step of [
			"## 7. Show the remaining steps",
			"## 9. Confirm the first event",
		])
			expect(section(body, step)).not.toContain("HARNESSFORCE_URL");
	});

	it("installs the published CLI from npm in the repository copy", () =>
		expect(body).toContain("npm install -g @harnessforce/cli\n"));
});

// onboarding.md「Codexの`$harnessforce:setup`」の最後: `status`、`import`、`help`はClaude Codeの同じ名前のcommandと同じ処理を行う。
describe("Codex status, import and help skills", () => {
	const skill = (name: string) =>
		splitFrontmatter(
			readText(`plugins/harnessforce/codex/skills/${name}/SKILL.md`),
		).body;

	it("runs status and import outside the sandbox after saying why", () => {
		for (const name of ["status", "import"])
			expect(skill(name)).toMatch(
				/outside the sandbox \(ask for escalated permissions\)/,
			);
		expect(skill("status")).toContain("harnessforce status\n");
		expect(skill("status")).toContain("harnessforce top --once --json\n");
		expect(skill("import")).toContain("harnessforce import\n");
	});

	it("points to $harnessforce:setup when the CLI is missing", () => {
		for (const name of ["status", "import", "help"])
			expect(skill(name)).toContain("run `$harnessforce:setup`");
	});

	it("lists the Codex skills in help, not the Claude Code commands", () => {
		const help = skill("help");
		for (const name of [
			"`$harnessforce:setup`",
			"`$harnessforce:status`",
			"`$harnessforce:import`",
			"`$harnessforce:propose-improvements`",
		])
			expect(help).toContain(name);
		expect(help).not.toMatch(/`\/harnessforce:/);
	});
});

// improvement-loop.md「提案の記録」「Fidelity」「適用」: `/harnessforce:insights`の手順。
describe("insights command", () => {
	const { frontmatter, body } = splitFrontmatter(
		readText("plugins/harnessforce/commands/insights.md"),
	);
	const SUMMARIZE = "skills/propose-improvements/scripts/summarize.mjs";
	const DISCLOSURE =
		"To make suggestions, the agent reads part of the session records on this device in this run. What it reads goes to the provider of the model you normally use with this agent, through the same path as a normal session. It is not part of the analysis results sent to Harnessforce. Like any other work in this session, what the agent reads is sent to Harnessforce as tool content when this session sends content (by this device's setting or your organization's settings) and the Workspace stores it.";

	// improvement-loop.md「実行の契機」: 利用者が文で頼んだときもagentが起動でき、頼まれていないときは起動しない。
	it("can be started by the agent, only when the user asks for it", () => {
		expect("disable-model-invocation" in frontmatter).toBe(false);
		expect(frontmatter.description).toContain(
			"Do not use it when the user has not asked",
		);
		expect(body).toContain("Do not run it when the user has not asked.");
	});

	// 「読むもの」: 実行の最初に、記録の内容がmodelのproviderへ渡ることを表示する。
	it("tells that the transcripts go to the model provider before running anything", () => {
		expect(body).toContain(`> ${DISCLOSURE}\n`);
		expect(body).not.toContain("It does not go to Harnessforce");
		expect(body.indexOf(DISCLOSURE)).toBeLessThan(body.indexOf("```sh"));
	});

	it("runs harnessforce insights --json through the shipped summary script with the user's arguments", () => {
		const pluginRoot = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
		// buildがsrc/insights-summary.mjsをこのpathへまとめる。配ったscriptが動くことはplugins/harnessforce/test/bundle.test.tsが確かめる。
		expect(body).toContain(`node "${pluginRoot}/${SUMMARIZE}" $ARGUMENTS`);
		expect(frontmatter["argument-hint"]).toBe("[--all] [--no-send]");
	});

	it("shows harnessforce insights's messages as they are and keeps not measured apart from zero", () => {
		expect(body).toMatch(/stderr[^\n]*Show all of them as they are/);
		expect(body).toMatch(/Do not rephrase "not measured" as 0/);
	});

	it("makes no proposal on exit codes other than 0 and 3 or when data is insufficient", () => {
		expect(body).toMatch(
			/If the exit code is anything other than 0 or 3, finish without making suggestions/,
		);
		expect(body).toMatch(
			/"Not enough data, so no suggestions are made" line[^\n]*finish without making suggestions/,
		);
	});

	it("shows what each insufficient target still needs", () =>
		expect(body).toMatch(
			/"Not enough data"[^\n]*what is still needed[^\n]*make no suggestion/,
		));

	it("hands the eligible targets to the skill, which records before showing", () => {
		expect(body).toContain("the `propose-improvements` skill");
		expect(body).toMatch(
			/record them with `harnessforce insights record`, and then show them/,
		);
		expect(body).toMatch(
			/Do not show a suggestion whose recording did not end with exit code 0/,
		);
	});

	// 「前回の提案の前後」: 新しい提案の前に表示し、前後の差が因果を示さないことを添える。
	it("shows the before and after of earlier proposals before new proposals", () => {
		expect(body).toContain('"Before and after the previous suggestion"');
		expect(body).toContain(
			'"Before/after difference (does not show causation)"',
		);
		expect(
			body.indexOf('"Before and after the previous suggestion"'),
		).toBeLessThan(body.indexOf("## 3. Make suggestions"));
	});

	// 「適用」: `/harnessforce:insights`はファイルを書き換えない（`~/.harnessforce/insights/`を除く）。
	it("writes nothing but harnessforce insights's own files and leaves applying to the user", () => {
		expect(body).toMatch(/repository, or managed settings/);
		expect(body).toContain("write to `~/.harnessforce/insights/`");
		expect(body).toMatch(/applying the suggestions is up to the user/);
	});
});

// improvement-loop.md「作る条件」「形式」: 提案を作る公開のskill。
describe("propose improvements skill", () => {
	const { frontmatter, body } = splitFrontmatter(
		readText("plugins/harnessforce/skills/propose-improvements/SKILL.md"),
	);

	it("follows the Agent Skills frontmatter rules", () => {
		expect(frontmatter.name).toBe("propose-improvements");
		expect(frontmatter.description.length).toBeGreaterThan(0);
		expect(frontmatter.description.length).toBeLessThanOrEqual(1024);
	});

	it("keeps the minimum condition of each target", () => {
		for (const row of [
			"| All | The analyzed range has at least 10 sessions of the agent you are running in (Claude Code or Codex). The other agent's sessions are not used as evidence |",
			"| Human interventions | That `intervention.kind` appears in at least 3 sessions and at least 10 times in total |",
			"| Repeatable loops | That `loop.kind` appears at least 3 times in total |",
			"| MCP servers | At least 10 sessions have `configured` |",
			"| `frequent_compaction` and `low_cache_reuse` of usage | At least 3 sessions match that `usage.kind` |",
			"| `model_choice` of usage | Not made in Codex. In Claude Code, at least 10 sessions have `models`, and in the total of `models` over the analyzed range, one `message.model` value accounts for at least 90% of the total `output_tokens` |",
			"| Tool calls stopped by hooks (`hook_block`) | Not made in Codex. In Claude Code, that `hook` stopped calls in at least 3 sessions and at least 10 times in total |",
			"| Failed tools (`tool_failure`) | That `tool` failed in at least 3 sessions and at least 10 times in total |",
		])
			expect(body).toContain(row);
		expect(body).toMatch(
			/Do not use a value that was not measured \(`not_measured`\) as evidence/,
		);
	});

	// improvement-loop.md「Codexからの入口」「形式」: Codexでは同じ手順を同じ順で行い、Codexの構成への変更だけを作る。
	it("runs the same steps from Codex with --agent codex and maps the change types to Codex's files", () => {
		const codex = body.slice(body.indexOf("## When called from Codex"));
		expect(
			indexesOf(codex, [
				"show the following text as it is",
				"with `--agent codex`",
				"ask for approval to run it outside the sandbox",
				"If the approval is not given, finish without making suggestions",
				"other than 0 or 3",
				"Not enough data, so no suggestions are made",
				"applying the suggestions is up to the user",
			]).every((p, i, all) => p >= 0 && (i === 0 || p > (all[i - 1] ?? 0))),
		).toBe(true);
		// 手順1の表示は`/harnessforce:insights`と同じ文で示す。
		const notice = (text: string) =>
			text
				.split("\n")
				.map((line) => line.trim())
				.find((line) => line.startsWith("> To make suggestions,")) ?? "";
		expect(notice(codex)).not.toBe("");
		expect(notice(codex)).toBe(
			notice(readText("plugins/harnessforce/commands/insights.md")),
		);
		for (const row of [
			"| `skill` | `user`: `~/.agents/skills/<name>/SKILL.md`; `repository`: `<project root>/.agents/skills/<name>/SKILL.md` | `skill`, `<name>` |",
			"| `permissions` | `user`: `~/.codex/config.toml`; `repository`: `<project root>/.codex/config.toml` | `permissions`, `config.toml:permissions` |",
		])
			expect(body).toContain(row);
		expect(body).toContain(
			"In Codex, the scope is `user` or `repository` only (no `local` or `managed` suggestions), `agent`, `command` and `claude_md` changes are not made",
		);
	});

	it("gives each proposal the evidence, an applicable change, the expected effect and how to measure it", () => {
		const positions = indexesOf(body, [
			"| Target category |",
			"| Evidence |",
			"| Change type |",
			"| Apply to |",
			"| Change | A unified diff that can be applied as it is. For the repository scope, a Pull Request draft made of the branch name, the title, the body, and the diff.",
			"| Expected effect |",
			"| How to measure |",
		]);
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});

	it("maps every change type of the fixed vocabulary", () => {
		for (const changeType of [
			"permissions",
			"hook",
			"skill",
			"rule",
			"agent",
			"command",
			"loop_prompt",
			"mcp_config",
			"claude_md",
		])
			expect(body).toMatch(new RegExp(`^\\| \`${changeType}\` \\|`, "m"));
	});

	// 「形式」: 許可は最小の範囲に限り、すべてのコマンドの許可を提案しない。
	it("limits permissions to the smallest scope and never allows every command", () => {
		expect(body).toMatch(/smallest range of tools and commands/);
		expect(body).toContain("Do not suggest a rule that allows all commands");
		for (const broad of [
			"`Bash`",
			"`Bash(*)`",
			"`Bash(:*)`",
			"`*`",
			'`"defaultMode": "bypassPermissions"`',
			"`--dangerously-skip-permissions`",
		])
			expect(body).toContain(broad);
	});

	// 「作る条件」: 使い方の提案の変更の種類は5つに限り、claude_mdは前後に現れない。
	it("limits usage proposals to five change types and says claude_md has no follow-up", () => {
		expect(body).toContain(
			"The change type of a usage suggestion is limited to `claude_md`, `rule`, `skill`, `agent`, and `command`",
		);
		expect(body).toMatch(
			/A change to `claude_md` is not detected when applied, so it does not appear in the before and after of the previous suggestion either/,
		);
	});

	// 「止められた操作と失敗の提案」: 正しい停止を残し、記録の文をそのまま写さない。
	it("keeps correct stops, never removes a hook and rewrites the excerpts of stopped and failed calls", () => {
		for (const rule of [
			"Read the records of at least 3 different evidence sessions",
			"Do not estimate a false positive rate from the ones you did not read",
			"removes only the condition behind the false positives and keeps the correct stops",
			"If the stops were correct, do not change the hook",
			"Do not suggest deleting or disabling a hook, a change that lets every call through, or a way around a hook",
			"Do not rewrite a hook that a plugin distributes or the script of a hook in managed settings",
			"replace arguments, paths, URLs, and values of environment variables with `<...>`",
			"Do not quote what a person said",
			"That of a `tool_failure` suggestion is limited to `claude_md`, `rule`, `skill`, `agent`, and `command` in Claude Code, and to `rule` and `skill` in Codex",
		])
			expect(body).toContain(rule);
	});

	// 「前回の提案の前後」: 良くなった向きへ動いていない提案は、同じ対象の新しい提案の根拠に示し、同じ差分を繰り返さない。
	it("uses earlier proposals that did not improve as evidence and does not repeat their diff", () =>
		expect(body).toMatch(
			/Did not move in the improving direction[^\n]*evidence[^\n]*do not repeat the same diff/,
		));

	it("always gives a loop proposal its stop conditions", () =>
		expect(body).toMatch(
			/must include stopping conditions. The stopping conditions are both the maximum number of repetitions and the points where a person checks/,
		));

	// 「提案の記録」: 表示の前に`harnessforce insights record`で記録し、成功した提案だけを表示する。
	it("records each proposal with harnessforce insights record before showing it", () => {
		expect(body).toMatch(
			/Before showing a suggestion, run `harnessforce insights record` for each suggestion/,
		);
		expect(body).toMatch(
			/Show only the suggestions for which `harnessforce insights record` ended with exit code 0/,
		);
		for (const field of [
			"category",
			"change_type",
			"scope",
			"path",
			"project_root",
			"component",
			"content",
			"value",
			"evidence_agent_session_ids",
			"body",
		])
			expect(body).toMatch(new RegExp(`^\\| \`${field}\` \\|`, "m"));
	});

	it("records the same proposal with the same input so it counts once", () =>
		expect(body).toMatch(/Record the same suggestion with the same input/));

	// 「適用」: ファイルを書き換えない。
	it("never writes the user's files", () => {
		expect(body).toMatch(/repository, or managed settings/);
		for (const writer of [
			"the Edit or Write tools",
			"`git apply`",
			"`gh pr create`",
		])
			expect(body).toContain(writer);
		expect(body).toMatch(/do not write it to a file/);
	});
});
