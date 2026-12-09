import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DecisionResult } from "../../src/allow/decide.js";
import { explain } from "../../src/allow/messages.js";
import { createImportGit } from "../../src/import/repository.js";
import type { CliDeps } from "../../src/main.js";
import { NOW, setupInsights } from "../insights/harness.js";
import { writeAllowCopy } from "../support/allow.js";
import { runCli } from "../support/cli.js";

// client-collection-control.md「受入条件」、planの単位A6: 同じrepositoryで、hook、`otel-headers`、`run`、`import`、
// `insights`、`status`、`check`、`link`、`session`（record-sessionのskillが起動する）の判定の結果が一致することを、
// 同じ入力の表で確かめる。どれも写しと端末の記録だけで決まる判定の結果を返すか、`send`かどうかで振る舞いを変える。

const WEB = "github.com/acme/web";
const ENG = "11111111-1111-4111-8111-111111111111";
const REQUEST = "22222222-2222-4222-8222-222222222222";
const AGENT_SESSION_ID = "3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d";

type Scenario = {
	name: DecisionResult;
	// `config.json`へ上書きする鍵。
	config: Record<string, unknown>;
	// serverの`GET /api/v1/repositories`がこのrepositoryを割り当てて返すか。
	isAssigned: boolean;
};

const ASSIGNED = { isAssigned: true };
const SCENARIOS: Scenario[] = [
	{ name: "send", config: {}, ...ASSIGNED },
	{
		name: "send",
		config: {
			require_link: true,
			links: { [WEB]: { workspace_id: "ws1", project_id: ENG } },
		},
		...ASSIGNED,
	},
	{ name: "no_preset", config: { preset: null }, ...ASSIGNED },
	{ name: "agent_not_selected", config: { agents: [] }, ...ASSIGNED },
	{
		name: "not_consented",
		config: { include_projects: { ws1: [] } },
		...ASSIGNED,
	},
	{
		name: "excluded",
		config: { exclude_repositories: { ws1: [WEB] } },
		...ASSIGNED,
	},
	{ name: "not_linked", config: { require_link: true }, ...ASSIGNED },
	{ name: "not_assigned", config: {}, isAssigned: false },
	{
		name: "assignment_requested",
		config: {
			links: {
				[WEB]: {
					workspace_id: "ws1",
					project_id: ENG,
					assignment_request_id: REQUEST,
				},
			},
		},
		isAssigned: false,
	},
];

async function setup(scenario: Scenario) {
	const t = await setupInsights({
		sessions: 1,
		onboarding: {
			status: 200,
			body: {
				workspace_name: "Acme",
				role: "member",
				has_seat: true,
				steps: [],
			},
		},
		repositories: () => ({
			status: 200,
			body: {
				items: scenario.isAssigned
					? [{ repository: WEB, project_id: ENG, project_key: "ENG" }]
					: [],
				next_cursor: null,
			},
		}),
	});
	const path = join(t.home.home, ".harnessforce", "config.json");
	const current = JSON.parse(readFileSync(path, "utf8")) as Record<
		string,
		unknown
	>;
	const next: Record<string, unknown> = {
		...current,
		include_projects: { ws1: [ENG] },
		...scenario.config,
	};
	if (next.preset === null) delete next.preset;
	writeFileSync(path, JSON.stringify(next));
	// loginが取得した写し。serverの一覧と同じものにする。
	writeAllowCopy(
		t.home.home,
		"ws1",
		scenario.isAssigned
			? [{ repository: WEB, project_id: ENG, project_key: "ENG" }]
			: [],
	);
	return { t };
}

// `setupInsights`の`run`は`insights`を前に付けるため、同じ端末で任意のcommandを動かす。
async function runIn(
	t: Awaited<ReturnType<typeof setupInsights>>,
	argv: string[],
	deps: Partial<CliDeps>,
) {
	const git = createImportGit(process.platform, process.env, process.cwd());
	return runCli(argv, {
		defaultUrl: "https://default.example.test",
		now: () => new Date(NOW),
		homeDir: t.home.home,
		keychain: t.keychain.keychain,
		importGit: git,
		git,
		hookGit: git,
		cwd: t.cwd,
		...deps,
	});
}

const resultOf = (out: string) =>
	(JSON.parse(out) as { result: string }).result;

// 入口ごとに1つのtest。どの入口が食い違ったかを名指し、Windowsのrunnerでもgitを起動する回数を1つのtestの時間に収める。
describe.each(SCENARIOS)("the decision $name agrees", (scenario) => {
	const expected = scenario.name;
	const isSent = expected === "send";
	const machine = async () => {
		const { t } = await setup(scenario);
		return { t, run: (argv: string[]) => runIn(t, argv, {}) };
	};

	it("in check", async () => {
		const { run } = await machine();
		expect(resultOf((await run(["check", "--json"])).out)).toBe(expected);
	});

	it("in status", async () => {
		const { run } = await machine();
		const status = JSON.parse((await run(["status", "--json"])).out);
		expect(status.collection.decision.result).toBe(expected);
	});

	it("in the hook", async () => {
		const { t, run } = await machine();
		const hook = await run([
			"allow",
			"--agent",
			"claude_code",
			"--session-start",
			"--session-id",
			"s-agreement",
			"--cwd",
			t.cwd,
		]);
		expect(resultOf(hook.out)).toBe(expected);
	});

	it("in otel-headers", async () => {
		const { run } = await machine();
		expect((await run(["otel-headers"])).code === 0).toBe(isSent);
	});

	// record-sessionのskillは`harnessforce session start`を起動する。送るrepositoryではIssueの解決へ進む。
	it("in session start", async () => {
		const { run } = await machine();
		const session = await run([
			"session",
			"start",
			"--issue",
			"ENG-1",
			"--agent",
			"claude_code",
			"--agent-session-id",
			AGENT_SESSION_ID,
			"--json",
		]);
		if (isSent) expect(session.code).not.toBe(6);
		else expect(resultOf(session.out)).toBe(expected);
	});

	it("in run", async () => {
		const { run } = await machine();
		const started = await run(["run", "--issue", "ENG-1", "--", "claude"]);
		const notStarted = `The agent was not started: ${explain({ result: expected, workspaceId: undefined, project: { key: "ENG" }, repository: WEB }).reason}`;
		if (isSent) expect(started.err).not.toContain("The agent was not started");
		else expect(started.err).toContain(notStarted);
	});

	// `link`は最後に`check`の結果を1行で示す。`--remove`はserverへ問い合わせず、紐付けを外した後の判定を示す。
	it("in link", async () => {
		const { run } = await machine();
		const link = await run(["link", "--remove"]);
		const after = resultOf((await run(["check", "--json"])).out);
		expect(link.out).toContain(`harnessforce check: ${after}:`);
		// 紐付けの無い端末では、外す紐付けが無く、判定は変わらない。
		if (scenario.config.links === undefined) {
			expect(after).toBe(expected);
			expect(link.out).toContain(`harnessforce check: ${expected}:`);
		}
	});

	it("in import", async () => {
		const { t } = await setup(scenario);
		await runIn(t, ["import"], {});
		expect(t.hf.sessionBodies().flat().length > 0).toBe(isSent);
	});

	it("in insights", async () => {
		const { t } = await setup(scenario);
		await t.run([], {
			importGit: createImportGit(process.platform, process.env, process.cwd()),
		});
		expect(t.reportBodies().flat().length > 0).toBe(isSent);
	});
});
