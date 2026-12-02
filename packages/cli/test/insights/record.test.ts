import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setupInsights, writeFile } from "./harness.js";

const stdin = (value: unknown) => async () =>
	Buffer.from(
		typeof value === "string" ? value : JSON.stringify(value),
		"utf8",
	);

const skillProposal = (home: string, evidence: string[]) => ({
	category: "intervention.kind=continue",
	change_type: "skill",
	scope: "user",
	path: join(home, ".claude", "skills", "fix-ci", "SKILL.md"),
	component: { kind: "skill", source: "user", id: "fix-ci" },
	content: "a\r\nb",
	evidence_agent_session_ids: evidence,
	body: "## Evidence\n...",
});

type Report = {
	agent_session_id: string;
	proposals: Record<string, { shown: number; applied_detected: number }>;
};

describe("harnessforce insights record", () => {
	it("records a proposal once, attributes it to the newest sendable evidence session and counts it in one report", async () => {
		const t = await setupInsights();
		await t.run();
		const input = skillProposal(t.home.home, ["s001", "s003", "s002"]);
		const first = await t.run(["record"], { readStdin: stdin(input) });
		expect(first.code).toBe(0);
		const recorded = JSON.parse(first.out);
		expect(recorded).toMatchObject({
			created: true,
			attributed_agent_session_id: "s003",
		});
		const second = await t.run(["record"], {
			readStdin: stdin({
				...input,
				body: "changed",
				evidence_agent_session_ids: ["s009"],
			}),
		});
		expect(JSON.parse(second.out)).toEqual({ ...recorded, created: false });
		expect(
			readFileSync(
				join(t.insightsDir, "proposals", `${recorded.proposal_id}.md`),
				"utf8",
			),
		).toBe("changed");
		// 2回の実行で送っても、shownに数えるのは帰属先のsessionの分析結果だけである。
		await t.run();
		await t.run();
		for (const reports of t.reportBodies().slice(1) as unknown as Report[][]) {
			const shown = reports.filter((r) => r.proposals.skill?.shown === 1);
			expect(shown.map((r) => r.agent_session_id)).toEqual(["s003"]);
		}
	});

	it("detects the applied skill by the content hash of the recorded proposal", async () => {
		const t = await setupInsights();
		await t.run();
		const input = skillProposal(t.home.home, ["s000"]);
		await t.run(["record"], { readStdin: stdin(input) });
		const [record] = JSON.parse(
			readFileSync(join(t.insightsDir, "proposals.json"), "utf8"),
		).proposals;
		expect(record.expected_hash).toBe(
			createHash("sha256").update("a\nb").digest("hex"),
		);
		writeFile(input.path, "a\nb");
		await t.run();
		const reports = t.reportBodies().at(-1) as unknown as Report[];
		expect(
			reports.find((r) => r.agent_session_id === "s000")?.proposals.skill,
		).toEqual({
			shown: 1,
			applied_detected: 1,
		});
	});

	it("hashes a hook value without its header values, as the config snapshot does", async () => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		const hook = (key: string) => [
			{
				hooks: [
					{ type: "http", url: "https://h.test/x?k=1", headers: { K: key } },
				],
			},
		];
		const record = async (key: string) => {
			const result = await t.run(["record"], {
				readStdin: stdin({
					...skillProposal(t.home.home, ["s000"]),
					change_type: "hook",
					path: join(t.home.home, ".claude", "settings.json"),
					component: { kind: "hook", source: "user", id: "Stop" },
					content: undefined,
					value: hook(key),
				}),
			});
			return JSON.parse(result.out).proposal_id;
		};
		expect(await record("one")).toBe(await record("two"));
		const [proposal] = JSON.parse(
			readFileSync(join(t.insightsDir, "proposals.json"), "utf8"),
		).proposals;
		expect(proposal.expected_hash).toBe(
			createHash("sha256")
				.update(
					'[{"hooks":[{"headers":["K"],"type":"http","url":"https://h.test/x"}]}]',
				)
				.digest("hex"),
		);
	});

	it("hashes an MCP server value without its header values, as the config snapshot does", async () => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		const record = async (token: string) => {
			const result = await t.run(["record"], {
				readStdin: stdin({
					...skillProposal(t.home.home, ["s000"]),
					change_type: "mcp_config",
					scope: "repository",
					project_root: t.home.home,
					path: join(t.home.home, ".mcp.json"),
					component: { kind: "mcp_server", source: "repository", id: "api" },
					content: undefined,
					value: {
						type: "http",
						url: "https://mcp.example.test",
						headers: { Authorization: `Bearer ${token}` },
					},
				}),
			});
			return JSON.parse(result.out).proposal_id;
		};
		expect(await record("one")).toBe(await record("two"));
		const [proposal] = JSON.parse(
			readFileSync(join(t.insightsDir, "proposals.json"), "utf8"),
		).proposals;
		// collect-settings.testのHTTP_HASHEDと同じ値。
		expect(proposal.expected_hash).toBe(
			createHash("sha256")
				.update(
					'{"headers":["Authorization"],"type":"http","url":"https://mcp.example.test/"}',
				)
				.digest("hex"),
		);
	});

	it.each([
		["JSON that is not an object", "[]", "input"],
		["broken JSON", "{", "input"],
		["an unknown category", { category: "x" }, "category"],
	])("rejects %s", async (_, value, field) => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		expect(await t.run(["record"], { readStdin: stdin(value) })).toEqual({
			code: 2,
			out: "",
			err: `The suggestion record input is invalid: ${field}\n`,
		});
	});

	// improvement-loop.md「提案の記録」: 使い方のカテゴリと、その変更の種類の制限。
	it("records a usage proposal whose change type is one of the five, with no follow-up output time yet", async () => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		const result = await t.run(["record"], {
			readStdin: stdin({
				...skillProposal(t.home.home, ["s000"]),
				category: "usage.kind=model_choice",
				change_type: "agent",
				path: join(t.home.home, ".claude", "agents", "explorer.md"),
				component: { kind: "agent", source: "user", id: "explorer" },
			}),
		});
		expect(result.code).toBe(0);
		const [record] = JSON.parse(
			readFileSync(join(t.insightsDir, "proposals.json"), "utf8"),
		).proposals;
		expect(record).toMatchObject({
			agent: "claude_code",
			category: "usage.kind=model_choice",
			followup_output_at: null,
		});
	});

	it.each([
		["an unknown usage kind", { category: "usage.kind=slow" }, "category"],
		[
			"a usage proposal changing permissions",
			{
				category: "usage.kind=frequent_compaction",
				change_type: "permissions",
				component: { kind: "permissions", source: "user", id: "permissions" },
				value: { allow: ["Bash(git status)"] },
			},
			"change_type",
		],
		[
			"a usage proposal with a loop prompt",
			{ category: "usage.kind=low_cache_reuse", change_type: "loop_prompt" },
			"change_type",
		],
	])("rejects %s and records nothing", async (_, fields, field) => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		const result = await t.run(["record"], {
			readStdin: stdin({ ...skillProposal(t.home.home, ["s000"]), ...fields }),
		});
		expect(result).toEqual({
			code: 2,
			out: "",
			err: `The suggestion record input is invalid: ${field}\n`,
		});
		expect(
			JSON.parse(readFileSync(join(t.insightsDir, "proposals.json"), "utf8"))
				.proposals,
		).toEqual([]);
	});

	it("rejects evidence sessions that are not in analysis.json and input over 1 MiB", async () => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		const input = skillProposal(t.home.home, ["nope"]);
		expect((await t.run(["record"], { readStdin: stdin(input) })).err).toBe(
			"The suggestion record input is invalid: evidence_agent_session_ids\n",
		);
		expect(
			(
				await t.run(["record"], {
					readStdin: async () => Buffer.alloc(1024 * 1024 + 1, 32),
				})
			).code,
		).toBe(2);
		expect(existsSync(join(t.insightsDir, "proposals.json"))).toBe(true);
		expect(
			JSON.parse(readFileSync(join(t.insightsDir, "proposals.json"), "utf8"))
				.proposals,
		).toEqual([]);
	});

	it("does not use the network or the keychain", async () => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		const before = t.hf.requests.length;
		const { untouchableKeychain } = await import("../support/cli.js");
		const result = await t.run(["record"], {
			keychain: untouchableKeychain,
			readStdin: stdin(skillProposal(t.home.home, ["s000"])),
		});
		expect(result.code).toBe(0);
		expect(t.hf.requests.length).toBe(before);
	});
});

describe("harnessforce insights clear", () => {
	it("deletes the insights files but keeps the terminal setting and the import state", async () => {
		const t = await setupInsights({ sessions: 1 });
		await t.run();
		writeFile(join(t.home.home, ".harnessforce", "config.json"), "{}");
		const result = await t.run(["clear"]);
		expect(result).toEqual({
			code: 0,
			out: "",
			err: "Deleted the analysis results, suggestions and unsent analysis results in `~/.harnessforce/insights/`\n",
		});
		for (const name of [
			"analysis.json",
			"repositories.json",
			"proposals.json",
			"session-configs.json",
		])
			expect(existsSync(join(t.insightsDir, name))).toBe(false);
		expect(existsSync(join(t.home.home, ".harnessforce", "config.json"))).toBe(
			true,
		);
		expect(
			existsSync(join(t.home.home, ".harnessforce", "import-state.json")),
		).toBe(true);
	});

	it("does not run while another harnessforce insights holds the lock", async () => {
		const t = await setupInsights({ sessions: 1 });
		writeFile(join(t.insightsDir, ".lock"), "");
		let nowMs = Date.now();
		const result = await t.run(["clear"], {
			now: () => new Date(nowMs),
			sleep: async (ms) => {
				nowMs += ms;
			},
		});
		expect(result).toEqual({
			code: 1,
			out: "",
			err: "Another `harnessforce insights` is running, so this run cannot start\n",
		});
	});
});
