import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
type Job = {
	"runs-on": string;
	strategy?: {
		"fail-fast"?: boolean;
		matrix: { include: Record<string, unknown>[] };
	};
	steps: Step[];
};

const workflowsDir = new URL("../.github/workflows/", import.meta.url);
const workflow = (name: string) =>
	parse(readFileSync(new URL(name, workflowsDir), "utf8")) as {
		jobs: Record<string, Job>;
	};
const ci = workflow("ci.yml");
const runs = (job: Job) => job.steps.flatMap((step) => step.run ?? []);
const setupNodes = (job: Job) =>
	job.steps.filter((step) => step.uses?.startsWith("actions/setup-node@"));

// hooks.jsonが起動するentry。plugins/harnessforce/build.mjsのmarketplace出力と一致させる。
const HOOK_ENTRY =
	"plugins/harnessforce/dist/marketplace/plugins/harnessforce/scripts/harnessforce-hook.cjs";

describe("ci workflow", () => {
	// 手元の`pnpm check`と同じgateを、先に終わるstaticと、testを走らせるcheckに分ける。taskを足したらどちらかへ足す。
	it("runs every task of pnpm check on ubuntu with the pinned Node.js", () => {
		const tasksOf = (command: string) =>
			command.replace(/^(pnpm )?turbo run /, "").split(" ");
		const { scripts } = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { scripts: { check: string } };
		const inCi = ["static", "check"].flatMap((name) => {
			const job = ci.jobs[name] as Job;
			expect(job["runs-on"]).toMatch(/^ubuntu-/);
			expect(setupNodes(job)[0]?.with).toMatchObject({
				"node-version-file": ".node-version",
			});
			return runs(job)
				.filter((run) => run.startsWith("pnpm turbo run "))
				.flatMap(tasksOf);
		});
		expect([...new Set(inCi)].sort()).toEqual(tasksOf(scripts.check).sort());
	});

	// client-updates.md「pluginが必要とするCLIの版」: その版のCLIが、pluginの起動するcommandとoptionをすべて持つ。
	it("checks the plugin against the CLI version it requires", () =>
		expect(runs(ci.jobs.static as Job)).toContain(
			"node scripts/check-required-cli.mjs",
		));

	// correlation.md「端末に残るcommand」: pull requestのcheckoutはorigin/mainを持たないため、照合の前に取得する。
	it("fetches main and checks that the ledger keeps its rows", () => {
		const check = runs(ci.jobs.static as Job);
		const fetchMain = check.indexOf(
			"git fetch --no-tags --depth=1 origin +refs/heads/main:refs/remotes/origin/main",
		);
		expect(fetchMain).toBeGreaterThan(-1);
		expect(
			check.indexOf("node scripts/check-command-ledger.mjs"),
		).toBeGreaterThan(fetchMain);
	});

	// manifest、skill、commandのfrontmatterの不正は、Claude Codeが黙って読み飛ばすためtestでは見えない。
	it("validates the marketplace and the published plugin strictly after the build", () => {
		const check = runs(ci.jobs.check as Job);
		const validate = (path: string) =>
			expect.stringMatching(
				new RegExp(
					`^npx --yes @anthropic-ai/claude-code@\\d+\\.\\d+\\.\\d+ plugin validate --strict ${path}$`,
				),
			);
		expect(check).toContainEqual(validate("\\."));
		expect(check).toContainEqual(validate("plugins/harnessforce/dist/npm"));
		expect(check).toContainEqual(validate("plugins/harnessforce-mcp/dist/npm"));
		expect(check).toContainEqual(validate("distribution/harnessforce"));
		expect(check).toContainEqual(validate("distribution/harnessforce-mcp"));
		const firstValidate = check.findIndex((run) =>
			run.includes("plugin validate"),
		);
		expect(check).toContain("pnpm turbo run test test:root build");
		expect(firstValidate).toBeGreaterThan(
			check.indexOf("pnpm turbo run test test:root build"),
		);
	});

	it("tests the cli, the plugin and their shared core on macOS, Windows and Node.js 24", () => {
		const windows = ci.jobs["test-windows"] as Job;
		expect(windows["runs-on"]).toBe("windows-latest");
		expect(windows.strategy?.["fail-fast"]).toBe(false);
		// Windowsは分けて走らせる。全ての組が揃わないと、走らないtestが出る。
		expect(
			windows.strategy?.matrix.include.map((entry) => entry.shard),
		).toEqual(["1/2", "2/2"]);
		const ubuntu = ci.jobs["test-ubuntu"] as Job & {
			env?: Record<string, unknown>;
		};
		expect(ubuntu["runs-on"]).toMatch(/^ubuntu-/);
		expect(ubuntu.env?.TEST_NODE).toBe(24);
		expect(setupNodes(ubuntu)[0]?.with).toMatchObject({
			"node-version": "${{ env.TEST_NODE }}",
		});
		const macos = ci.jobs["test-macos"] as Job;
		expect(macos["runs-on"]).toBe("macos-latest");
		for (const job of [windows, ubuntu, macos])
			expect(runs(job)).toContain(
				"pnpm turbo run test --filter=@harnessforce/agent-core --filter=@harnessforce/cli --filter=@harnessforce/claude-code-plugin ${{ matrix.shard && format('-- --shard={0}', matrix.shard) || '' }}",
			);
	});

	// mainのrulesetが名前で必須とするcheckは、testを省くpull requestでも報告される必要がある。
	// matrixのjobは、skipされると名前が展開されず、checkが届かないままmergeが止まる。
	it("reports every check the main ruleset requires under a fixed job name", () => {
		const jobs = Object.entries(
			ci.jobs as Record<
				string,
				Job & { name?: string; needs?: string[]; if?: string }
			>,
		);
		for (const required of [
			"test (macos-latest, node from .node-version)",
			"test (ubuntu-24.04, node 24)",
			"test (windows-latest, node from .node-version)",
			"node18-runtime",
			"ci-result",
		]) {
			const [, job] =
				jobs.find(([id, { name }]) => (name ?? id) === required) ?? [];
			expect(job, required).toBeDefined();
			expect(job?.strategy, required).toBeUndefined();
		}
		// Windowsの必須checkは分割したjobの結果を写す。分割したjobがskipでも報告し、失敗は通さない。
		const windows = ci.jobs["test-windows-result"] as Job & {
			needs?: string;
			if?: string;
		};
		expect(windows.needs).toBe("test-windows");
		expect(windows.if).toBe("always()");
		expect(windows.steps).toEqual([
			{
				if: "needs.test-windows.result == 'failure' || needs.test-windows.result == 'cancelled'",
				run: "exit 1",
			},
		]);
	});

	// macOSの分単価はLinuxの約10倍である。rulesetが必須とするcheckの名前は、matrixの外に出しても変えない。
	it("runs the macOS tests under the required check name only after the static checks passed", () => {
		const macos = ci.jobs["test-macos"] as Job & {
			name?: string;
			needs?: string[];
			if?: string;
		};
		expect(macos.name).toBe("test (macos-latest, node from .node-version)");
		expect(macos.needs).toEqual(["static", "scope"]);
		// ifにalways()などを書くと、staticの成功を待つ既定の条件が外れる。
		expect(macos.if).toBe("needs.scope.outputs.native != 'false'");
	});

	// mainのrulesetはci-resultだけで全jobの結果を見る。needsから漏れたjobは落ちてもmergeできる。
	it("gathers every other job into ci-result and fails on a failed or cancelled job", () => {
		const { "ci-result": ciResult, ...others } = ci.jobs as Record<
			string,
			Job & { if?: string; needs?: string[] }
		>;
		expect(ciResult?.if).toBe("always()");
		expect([...(ciResult?.needs ?? [])].sort()).toEqual(
			Object.keys(others).sort(),
		);
		expect(ciResult?.steps[0]).toMatchObject({
			if: "contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')",
		});
	});

	// release PRはcodeが通ったmainと同じで、毎回作り直される。forkの同名branchでは全jobを走らせる。
	it("runs only the release pull request shape check on changeset-release/main from this repository", () => {
		const jobs = ci.jobs as Record<string, Job & { if?: string }>;
		const isReleasePr =
			"github.event_name == 'pull_request' && github.head_ref == 'changeset-release/main' && github.event.pull_request.head.repo.full_name == github.repository";
		expect(jobs["release-pr"]?.if).toBe(`\${{ ${isReleasePr} }}`);
		expect(runs(jobs["release-pr"] as Job)).toContain(
			"node scripts/check-release-pr.mjs",
		);
		expect(jobs["release-checks"]?.if).toBe(`\${{ ${isReleasePr} }}`);
		// 残りのjobは、skipされるscopeを待つため、release PRでは走らない。
		for (const name of ["static", "scope"])
			expect(jobs[name]?.if).toBe(`\${{ !(${isReleasePr}) }}`);
	});

	// scripts/check-scope.mjsの出力が欠けたときは、testを走らせる側に倒す。
	it("skips a test job only when the scope says so", () => {
		const jobs = ci.jobs as Record<string, Job & { if?: string }>;
		expect(jobs.check?.if).toBe("needs.scope.outputs.tests != 'false'");
		expect(jobs.documents?.if).toBe("needs.scope.outputs.tests == 'false'");
		for (const name of ["test-windows", "test-macos"])
			expect(jobs[name]?.if).toBe("needs.scope.outputs.native != 'false'");
		for (const name of ["test-ubuntu", "node18-runtime"])
			expect(jobs[name]?.if).toBe("needs.scope.outputs.runtimes != 'false'");
		const scope = runs(ci.jobs.scope as Job).join("\n");
		expect(scope).toContain(
			"git diff --name-only --no-renames -z HEAD^1 HEAD | node scripts/check-scope.mjs",
		);
		expect(scope).toContain("node scripts/check-scope.mjs all");
	});

	// docs/specs/release-checks.md: publishの前に全ての検査が通る。同じcommitで成功した手動の実行があれば、その結果を使う。
	it("runs every check before publishing unless the commit already passed them", () => {
		const jobs = workflow("release.yml").jobs as unknown as Record<
			string,
			{
				uses?: string;
				needs?: string | string[];
				if?: string;
				permissions?: Record<string, string>;
				outputs?: Record<string, string>;
				steps?: (Step & { id?: string; if?: string })[];
			}
		>;
		expect(jobs.tests).toMatchObject({
			uses: "./.github/workflows/ci.yml",
			if: "needs.plan.outputs.publishes == 'true' && needs.plan.outputs.tested != 'true'",
		});
		for (const name of ["semconv", "release"]) {
			expect(jobs[name]?.needs).toContain("tests");
			expect(jobs[name]?.if).toContain(
				"(needs.plan.outputs.publishes == 'false' || needs.plan.outputs.tested == 'true' || needs.tests.result == 'success')",
			);
		}
		expect(jobs.plan?.permissions).toMatchObject({ actions: "read" });
		expect(jobs.plan?.outputs?.tested).toBe(
			`\${{ steps.tested.outputs.tested }}`,
		);
		// 全件を走らせるのは手動の実行だけである。pull requestの実行は、省いた検査があっても成功になる。
		const lookup = jobs.plan?.steps?.find((step) => step.id === "tested")?.run;
		expect(lookup).toContain(
			"actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA&event=workflow_dispatch&status=success",
		);
	});

	// docs/specs/releasing.md: directoryが追うbranchは、publishまで成功したreleaseだけが進める。
	it("moves the directory branch only after a successful publishing run", () => {
		const { directory } = workflow("release.yml").jobs as unknown as Record<
			string,
			Job & {
				needs?: string[];
				if?: string;
				permissions?: Record<string, string>;
			}
		>;
		expect(directory?.needs).toEqual(["plan", "release"]);
		expect(directory?.if).toBe(
			"!cancelled() && needs.release.result == 'success' && needs.plan.outputs.clients-changesets == ''",
		);
		expect(directory?.permissions).toEqual({ contents: "write" });
		expect(runs(directory as Job).join("\n")).toContain(
			"node scripts/publish-directory-branch.mjs",
		);
	});

	// mainへのpushはpull requestで通したtestを繰り返さない。全件は、公開の前と手動で走らせる。
	it("does not run on a push to main", () => {
		const { on } = parse(
			readFileSync(new URL("ci.yml", workflowsDir), "utf8"),
		) as { on: Record<string, unknown> };
		expect(Object.keys(on).sort()).toEqual([
			"pull_request",
			"workflow_call",
			"workflow_dispatch",
		]);
	});

	// mergeの後の観測は、ここに名指ししたworkflowのrunを待つ。mainへのpushで走らないworkflowは、現れない。
	it("observes after a merge only workflows that run on a push to main", () => {
		const { observe } = JSON.parse(
			readFileSync(new URL("../.claude/harness.json", import.meta.url), "utf8"),
		) as { observe: { workflows: string[] } };
		const onMain = readdirSync(workflowsDir)
			.map(
				(file) =>
					parse(readFileSync(new URL(file, workflowsDir), "utf8")) as {
						name: string;
						on: { push?: { branches?: string[] } };
					},
			)
			.filter(({ on }) => on.push?.branches?.includes("main"))
			.map(({ name }) => name);
		expect(observe.workflows.length).toBeGreaterThan(0);
		for (const name of observe.workflows) expect(onMain).toContain(name);
	});

	// docs/specs/release-checks.md: release PRとReleaseは同じ確認を通り、stagingのsecretは名前で渡す。
	it("runs the release checks on the release pull request and before publishing", () => {
		type Call = {
			uses?: string;
			with?: Record<string, unknown>;
			secrets?: unknown;
		};
		const calls = [
			ci.jobs["release-checks"],
			workflow("release.yml").jobs.egress,
		] as unknown as Call[];
		for (const call of calls)
			expect(call).toMatchObject({
				uses: "./.github/workflows/egress-real.yml",
				with: { "release-checks": true },
				secrets: {
					HARNESSFORCE_STG_INGEST_KEY: `\${{ secrets.HARNESSFORCE_STG_INGEST_KEY }}`,
					HARNESSFORCE_STG_API_TOKEN: `\${{ secrets.HARNESSFORCE_STG_API_TOKEN }}`,
				},
			});
	});

	it("checks the production paths before the real agents and staging after them", () => {
		const steps = (workflow("egress-real.yml").jobs["egress-real"] as Job)
			.steps as (Step & { id?: string; if?: string })[];
		const indexOf = (text: string) =>
			steps.findIndex((step) => step.run?.includes(text));
		const paths = indexOf("node scripts/check-ingest-paths.mjs");
		const agents = indexOf("pnpm egress:real");
		const staging = indexOf("--config vitest.staging.config.ts");
		expect(paths).toBeGreaterThan(-1);
		expect(agents).toBeGreaterThan(paths);
		expect(staging).toBeGreaterThan(agents);
		// release PRでは必ず走る。mainへのpushでは、公開するcommitだけで走る。
		expect(steps[paths]?.if).toBe(
			"inputs.release-checks && (github.event_name == 'pull_request' || hashFiles('.changeset/*.md', '!.changeset/README.md') == '')",
		);
		expect(steps[staging]?.if).toBe(
			`steps.${steps[paths]?.id}.outcome == 'success'`,
		);
	});

	// docs/runbooks/codex-directory-submission.md: OpenAIの画面へは人がuploadするため、公開した版のZIPをrunに残す。
	it("keeps the Codex directory package as an artifact of a release that publishes", () => {
		const { steps } = workflow("release.yml").jobs.release as unknown as {
			steps: (Step & { if?: string })[];
		};
		const build = steps.findIndex(
			(step) => step.run === "pnpm build:codex-directory",
		);
		const upload = steps.findIndex((step) =>
			step.uses?.startsWith("actions/upload-artifact@"),
		);
		expect(build).toBeGreaterThan(-1);
		expect(upload).toBeGreaterThan(build);
		for (const step of [steps[build], steps[upload]])
			expect(step?.if).toBe("steps.changesets.outputs.published == 'true'");
		expect(steps[upload]?.with).toMatchObject({
			path: "dist/codex-directory/harnessforce-mcp.zip",
			"if-no-files-found": "error",
		});
	});

	// Release workflowはmainへのpushでしか走らず、version scriptが壊れてもpull requestでは見えない。
	it("runs the release version script on a pending changeset", () => {
		const release = workflow("release.yml").jobs.release as Job;
		const versionScript = release.steps.find((step) =>
			step.uses?.startsWith("changesets/action@"),
		)?.with?.["version-script"];
		expect(versionScript).toBeDefined();
		const versionCheck = runs(ci.jobs.check as Job);
		const addChangeset = versionCheck.findIndex((run) =>
			/> \.changeset\/[\w-]+\.md\b/.test(run),
		);
		// changesetと生成物はcheckoutを書き換えるため、commitそのものの検査を先に終える。
		expect(addChangeset).toBeGreaterThan(
			versionCheck.findLastIndex((run) => run.includes("plugin validate")),
		);
		expect(versionCheck.indexOf(versionScript as string)).toBeGreaterThan(
			addChangeset,
		);
		// client-collection-control.md「Claude Codeのplugin」: 上げた版がmarketplaceのnpmのsourceに写ったことを確かめる。
		expect(
			versionCheck.indexOf(
				"pnpm exec vitest run tests/plugin.test.ts tests/release-contract.test.ts",
			),
		).toBeGreaterThan(versionCheck.indexOf(versionScript as string));
	});

	// correlation.md「実行環境」: hookは端末のNode.js 18以上で動き、harnessforceも同じNode.jsで起動される。
	describe("Node.js 18 runtime smoke", () => {
		const smoke = ci.jobs["node18-runtime"] as Job;
		const commands = () => runs(smoke).join("\n");

		it("runs the built artifacts on Node.js 18 after building them", () => {
			const lastSetup = setupNodes(smoke).at(-1);
			expect(lastSetup?.with).toMatchObject({ "node-version": 18 });
			const buildIndex = smoke.steps.findIndex((step) =>
				step.run?.startsWith("pnpm turbo run build"),
			);
			expect(buildIndex).toBeGreaterThan(-1);
			expect(smoke.steps.indexOf(lastSetup as Step)).toBeGreaterThan(
				buildIndex,
			);
		});

		it("starts the built harnessforce", () =>
			expect(commands()).toContain("node packages/cli/dist/bin.js --version"));

		it("runs the hook entry on empty and invalid stdin", () => {
			expect(commands()).toContain(
				`node ${HOOK_ENTRY} session-start < /dev/null`,
			);
			expect(commands()).toContain(`| node ${HOOK_ENTRY} user-prompt-submit`);
		});
	});
});

describe("workflow actions", () => {
	const files = readdirSync(workflowsDir).filter((file) =>
		file.endsWith(".yml"),
	);
	// tagは付け替えられるため、第三者のactionはcommitのSHAで固定する。
	it.each(files)("%s pins every action by commit SHA", (file) => {
		// 同じrepositoryのreusable workflowを呼ぶjobは、stepを持たない。
		const { jobs } = workflow(file) as unknown as {
			jobs: Record<string, { steps?: Step[] }>;
		};
		const uses = Object.values(jobs).flatMap((job) =>
			(job.steps ?? []).flatMap((step) => step.uses ?? []),
		);
		expect(uses.length).toBeGreaterThan(0);
		for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/);
	});
});
