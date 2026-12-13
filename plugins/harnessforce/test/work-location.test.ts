import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { RunGit } from "@harnessforce/agent-core/process/git";
import { SessionWorkLocationSchema } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	type Harness,
	type HarnessOptions,
	harness,
	scratchpad,
} from "./support.js";

const isWorkLocation = compileSchema(SessionWorkLocationSchema);

/** repositoryのrootのcheckout（`main`）と、`eng-42-login`のworktree。branchは呼び出しのたびに読む。 */
function checkouts() {
	const root = tempDir("hf-root-");
	const worktree = join(root, ".worktrees", "eng-42-login");
	mkdirSync(join(worktree, "src"), { recursive: true });
	const branches = new Map([
		[root, "main"],
		[worktree, "eng-42-login"],
	]);
	// working treeごとのHEADのreflogの出力（`%H\tHEAD@{<秒>}\t%gs`の行）。
	const reflogs = new Map<string, string>();
	const treeOf = (cwd: string) =>
		cwd.startsWith(worktree) ? worktree : cwd.startsWith(root) ? root : "";
	const git: RunGit = async (cwd, args) => {
		const tree = treeOf(cwd);
		if (!tree) return undefined;
		if (args[0] === "reflog") return reflogs.get(tree);
		const answers: Record<string, string | undefined> = {
			"rev-parse --is-inside-work-tree": "true",
			"rev-parse --show-toplevel": tree,
			remote: "origin",
			"remote get-url origin": "git@github.com:Acme/Web.git",
			"symbolic-ref --quiet --short HEAD": branches.get(tree),
			"rev-parse --verify --quiet HEAD": "a".repeat(40),
		};
		return answers[args.join(" ")];
	};
	return { root, worktree, branches, reflogs, git };
}

function session(options: HarnessOptions = {}) {
	const repo = checkouts();
	const pad = scratchpad();
	const h = harness({ ...options, git: repo.git });
	const run = (event: string, input: Record<string, unknown> = {}) =>
		runHook(
			event,
			JSON.stringify({
				session_id: "s-1",
				cwd: repo.root,
				scratchpad_dir: pad,
				...input,
			}),
			h.deps,
		);
	return { ...repo, h, run };
}

const sent = (h: Harness) => h.bodiesTo("/v1/sessions/locations");
const pair = (branch: string) => ({
	repository: "github.com/acme/web",
	branch,
});

describe("session work locations from Claude Code", () => {
	it("sends the branch of the worktree whose file was edited at the end of the turn", async () => {
		const s = session();
		await s.run("work-location", {
			tool_name: "Edit",
			tool_input: {
				file_path: join(s.worktree, "src/a.ts"),
				old_string: "secret body",
				new_string: "other body",
			},
		});
		expect(sent(s.h)).toEqual([]);

		await s.run("stop");

		const bodies = sent(s.h);
		expect(bodies).toEqual([
			[
				{
					agent: "claude_code",
					agent_session_id: "s-1",
					locations: [pair("eng-42-login"), pair("main")],
				},
			],
		]);
		expect(bodies.flat().every(isWorkLocation)).toBe(true);
		expect(JSON.stringify(bodies)).not.toContain("body");
		expect(JSON.stringify(bodies)).not.toContain(s.root);
		expect(s.h.out()).toBe("");
	});

	it("does not send again in a turn whose pairs did not change", async () => {
		const s = session();
		await s.run("stop");
		await s.run("stop");
		expect(sent(s.h)).toHaveLength(1);
	});

	// session-scope.md「commit」のliveのhook。
	it("sends the commits the session made in a working tree, without the message", async () => {
		const s = session();
		const startSec = Math.floor(Date.parse("2026-09-26T00:00:00Z") / 1000);
		await s.run("session-start", { source: "startup" });
		s.reflogs.set(
			s.worktree,
			[
				`${"c".repeat(40)}\tHEAD@{${startSec + 5}}\tcommit: secret message`,
				`${"b".repeat(40)}\tHEAD@{${startSec + 4}}\tcheckout: moving from main to eng-42-login`,
				`${"d".repeat(40)}\tHEAD@{${startSec - 60}}\tcommit: before the session`,
			].join("\n"),
		);
		// Bashのcommandだけでcommitした作業も、観測したworking treeのreflogを`Stop`で読んで拾う。
		await s.run("cwd-changed", { old_cwd: s.root, new_cwd: s.worktree });
		await s.run("stop", { cwd: s.worktree });
		const bodies = sent(s.h);
		expect(bodies.flat()).toEqual([
			{
				agent: "claude_code",
				agent_session_id: "s-1",
				locations: [pair("main"), pair("eng-42-login")].filter(
					(p) => p.branch === "eng-42-login",
				),
				commits: [
					{
						repository: "github.com/acme/web",
						sha: "c".repeat(40),
						observed_at: "2026-09-26T00:00:00.000Z",
					},
				],
			},
		]);
		expect(bodies.flat().every(isWorkLocation)).toBe(true);
		expect(JSON.stringify(bodies)).not.toContain("secret message");
		expect(JSON.stringify(bodies)).not.toContain(s.worktree);
		await s.run("stop", { cwd: s.worktree });
		expect(sent(s.h)).toHaveLength(1);
	});

	it("sends the new branch after the working directory moves to another checkout", async () => {
		const s = session();
		await s.run("stop");
		await s.run("cwd-changed", { old_cwd: s.root, new_cwd: s.worktree });
		await s.run("stop", { cwd: s.worktree });
		expect(sent(s.h).map((body) => body[0])).toEqual([
			expect.objectContaining({ locations: [pair("main")] }),
			expect.objectContaining({
				locations: [pair("main"), pair("eng-42-login")],
			}),
		]);
		expect(s.h.err()).toBe("");
	});

	it("keeps the branch observed at the time even when another session switches that checkout later", async () => {
		const s = session();
		await s.run("work-location", {
			tool_name: "Write",
			tool_input: { file_path: join(s.worktree, "src/b.ts"), content: "x" },
		});
		s.branches.set(s.worktree, "someone-else");
		await s.run("stop");
		expect(JSON.stringify(sent(s.h))).not.toContain("someone-else");
	});

	// correlation.md「Bashのcommandの先頭のpath」: subagentのBashのcommandも、親のsessionの作業位置になる。
	// Windowsでは作業位置にBashのcommandの先頭のpathを読まない（correlation.md「sessionの作業位置」）。
	it.skipIf(process.platform === "win32")(
		"sends the branch of the worktree a Bash command first moves to, without the rest of the command",
		async () => {
			const s = session();
			await s.run("work-location", {
				agent_id: "agent-1",
				tool_name: "Bash",
				tool_input: {
					command: `cd '${s.worktree}' && python3 - <<'EOF'\nsecret body\nEOF`,
				},
			});
			await s.run("stop");
			const bodies = sent(s.h);
			expect(bodies.map((body) => body[0])).toEqual([
				expect.objectContaining({
					locations: [pair("eng-42-login"), pair("main")],
				}),
			]);
			expect(JSON.stringify(bodies)).not.toContain("secret body");
			expect(JSON.stringify(bodies)).not.toContain(s.worktree);
		},
	);

	// correlation.md「Bashのcommandの先頭のpath」: Claude Codeの失敗したcommandはPostToolUseFailureに分かれ、作業位置にしない。
	it("does not record the worktree of a Bash command that failed", async () => {
		const s = session();
		await s.run("post-tool-use-failure", {
			tool_name: "Bash",
			tool_input: { command: `git -C "${s.worktree}" commit -m x` },
		});
		await s.run("stop");
		expect(sent(s.h).map((body) => body[0])).toEqual([
			expect.objectContaining({ locations: [pair("main")] }),
		]);
	});

	it("writes nothing to stderr when the working directory changes, even if recording fails", async () => {
		const repo = checkouts();
		const h = harness({ git: repo.git });
		await runHook(
			"cwd-changed",
			JSON.stringify({
				session_id: "s-1",
				cwd: repo.root,
				scratchpad_dir: "/nonexistent/hf-scratch",
				new_cwd: repo.worktree,
			}),
			h.deps,
		);
		expect(h.err()).toBe("");
		expect(h.out()).toBe("");
	});

	it("records and sends nothing without a scratchpad", async () => {
		const repo = checkouts();
		const h = harness({ git: repo.git });
		await runHook(
			"stop",
			JSON.stringify({ session_id: "s-1", cwd: repo.root }),
			h.deps,
		);
		expect(sent(h)).toEqual([]);
	});

	it("stops sending for the session after a 401", async () => {
		const repo = checkouts();
		const pad = scratchpad();
		const h = harness({ git: repo.git, status: 401 });
		const stop = (cwd: string) =>
			runHook(
				"stop",
				JSON.stringify({ session_id: "s-1", cwd, scratchpad_dir: pad }),
				h.deps,
			);
		await stop(repo.root);
		await stop(repo.worktree);
		expect(sent(h)).toHaveLength(1);
		expect(h.err()).toContain(
			"harnessforce: session location failed (unauthorized)",
		);
	});

	it("sends again at the next turn after a failure", async () => {
		const repo = checkouts();
		const pad = scratchpad();
		let status = 503;
		const h = harness({ git: repo.git, statusFor: () => status });
		const stop = () =>
			runHook(
				"stop",
				JSON.stringify({
					session_id: "s-1",
					cwd: repo.root,
					scratchpad_dir: pad,
				}),
				h.deps,
			);
		await stop();
		status = 200;
		await stop();
		await stop();
		expect(sent(h)).toHaveLength(2);
	});

	// session-scope.md M21: Workspace用のkeyの送信先が壊れた端末は、利用者用のkeyでrepositoryごとに送らない。
	it("sends nothing when the managed settings give a workspace key without a valid endpoint", async () => {
		const s = session({
			managed: { HARNESSFORCE_ENDPOINT: undefined },
			workDelivered: "sent",
		});
		await s.run("stop");
		expect(s.h.workDeliveries).toEqual([]);
		expect(sent(s.h)).toEqual([]);
	});

	// session-scope.md「作業の証拠」: 利用者用のkeyの端末は、記録のfileをCLIへ渡し、repositoryごとのWorkspaceへ送らせる。
	describe("with a user key", () => {
		const USER = {
			managed: null,
			env: { HARNESSFORCE_ENDPOINT: "https://ingest.example.test" },
		} as const;

		it("hands the locations file to the CLI only in a turn with something new, and never reads a key itself", async () => {
			const s = session({ ...USER, workDelivered: "sent" });
			// gitの外で終わったturnには、送るものが無い。
			await s.run("stop", { cwd: tempDir("hf-plain-") });
			expect(s.h.workDeliveries).toEqual([]);
			await s.run("stop");
			expect(s.h.workDeliveries).toEqual([
				{
					cwd: s.root,
					sessionId: "s-1",
					statePath: expect.stringMatching(/locations-s-1\.json$/),
				},
			]);
			expect(s.h.userKeyReads()).toBe(0);
			expect(s.h.requests).toEqual([]);
		});

		// 401はWorkspaceごとに扱う。CLIが帰属先のWorkspaceの写しを消し、他のWorkspaceのrepositoryの作業は次の`Stop`でも送る。
		it("says so after the CLI received a 401 from where the session is counted, and still hands the file at the next turn", async () => {
			const s = session({ ...USER, workDelivered: "unauthorized" });
			await s.run("stop");
			await s.run("cwd-changed", { old_cwd: s.root, new_cwd: s.worktree });
			await s.run("stop", { cwd: s.worktree });
			expect(s.h.workDeliveries).toHaveLength(2);
			expect(s.h.err()).toContain(
				"harnessforce: session location failed (unauthorized)",
			);
		});

		it("names the required CLI version when an older CLI cannot read the file", async () => {
			const s = session({
				...USER,
				workDelivered: "unreadable",
				cliVersion: "0.6.0",
			});
			await s.run("stop");
			expect(s.h.err()).toContain(
				"harnessforce: session location failed (unreadable). Harnessforce plugin needs CLI 0.7.0 or later, but CLI 0.6.0 is installed.",
			);
		});

		it("says when the CLI could not send, and hands the file again at the next turn", async () => {
			const s = session({ ...USER, workDelivered: "unreadable" });
			await s.run("stop");
			await s.run("stop");
			expect(s.h.workDeliveries).toHaveLength(2);
			expect(s.h.err()).toContain(
				"harnessforce: session location failed (unreadable)",
			);
		});
	});
});
