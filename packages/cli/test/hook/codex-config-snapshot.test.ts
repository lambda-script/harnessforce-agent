import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import { collectRuleInputs } from "@harnessforce/agent-core/repository-rules/inputs";
import {
	rulesStatePath,
	writeRulesState,
} from "@harnessforce/agent-core/repository-rules/store";
import {
	ConfigSnapshotSchema,
	type RepositoryRules,
} from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { sendCodexConfigSnapshot } from "../../src/hook/codex-config-snapshot.js";

const isSnapshot = compileSchema(ConfigSnapshotSchema);
const git = createGitRunner({
	platform: process.platform,
	env: process.env,
	processCwd: "/",
	excludeTarget: false,
});

const rules: RepositoryRules = {
	built_at: "2026-12-20T00:00:00Z",
	input_hash: "0".repeat(64),
	built_by: { agent: "codex", agent_session_id: "thread-1" },
	tools: [],
	test_files: [],
	code_files: [],
	lint_scope: { include: [], exclude: [] },
	type_scope: { include: [], exclude: [] },
	strength: { lint_errors: 0, lint_warnings: 0, type_strict: false },
	ci_jobs: [],
	coverage_reports: [],
	change_classes: [],
	detector_rules: ["AGENTS.md", "rules/elsewhere.md"],
};

function repository() {
	const root = tempDir("hf-rules-repo-");
	execFileSync("git", ["init", "-q", root]);
	writeFileSync(join(root, "AGENTS.md"), "# rule\n");
	execFileSync("git", ["-C", root, "add", "-A"]);
	return execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
		encoding: "utf8",
	}).trim();
}

async function send(root: string, homeDir: string) {
	const bodies: string[] = [];
	const spawned: (readonly string[])[] = [];
	await sendCodexConfigSnapshot(
		"s-1",
		root,
		{
			ingestBase: new URL("https://ingest.example.test"),
			key: "hf_ik_ws1_key",
			keyKind: "user",
		},
		{
			env: {},
			homeDir,
			codexManagedDir: undefined,
			managedFile: undefined,
			now: () => new Date(),
			git,
			fetch: async (_url, init) => {
				bodies.push(String(init.body));
				return new Response(null, { status: 202 });
			},
			stderr: () => {},
			spawnBackground: (args) => spawned.push(args),
		},
	);
	return { snapshot: JSON.parse(bodies[0] as string)[0], spawned };
}

// catch-layers.md「規則を作る処理」
describe("repository rules in the Codex config snapshot", () => {
	it("starts a build for inputs that have not been built", async () => {
		const root = repository();
		const { snapshot, spawned } = await send(root, tempDir("hf-home-"));
		expect(spawned).toEqual([
			["rules", "build", "--agent", "codex", "--cwd", root],
		]);
		expect(snapshot).not.toHaveProperty("repository_rules");
	});

	it("sends the built rules with the detectors of rules in the snapshot", async () => {
		const root = repository();
		const home = tempDir("hf-home-");
		await writeRulesState(rulesStatePath(home, root), {
			attempted_hash: (await collectRuleInputs(root, git))?.hash as string,
			rules,
		});
		const { snapshot, spawned } = await send(root, home);
		expect(spawned).toEqual([]);
		expect(snapshot.repository_rules.detector_rules).toEqual(["AGENTS.md"]);
		expect(isSnapshot(snapshot)).toBe(true);
	});
});
