import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGitRunner } from "@harnessforce/agent-core/process/git";
import { collectRuleInputs } from "@harnessforce/agent-core/repository-rules/inputs";
import {
	rulesStatePath,
	writeRulesState,
} from "@harnessforce/agent-core/repository-rules/store";
import type { RepositoryRules } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import { createRulesBuildStarter } from "../src/user-key.js";
import { harness, isConfigSnapshot } from "./support.js";

const git = createGitRunner({
	platform: process.platform,
	env: process.env,
	processCwd: "/",
	excludeTarget: false,
});

function repository() {
	const root = tempDir("hf-rules-repo-");
	execFileSync("git", ["init", "-q", root]);
	writeFileSync(join(root, "CLAUDE.md"), "# rule\n");
	execFileSync("git", ["-C", root, "add", "-A"]);
	return execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
		encoding: "utf8",
	}).trim();
}

const rules: RepositoryRules = {
	built_at: "2026-09-25T00:00:00Z",
	input_hash: "0".repeat(64),
	built_by: { agent: "claude_code", agent_session_id: "build-1" },
	tools: [],
	test_files: ["**/*.test.ts"],
	code_files: ["src/**/*.ts"],
	lint_scope: { include: ["**"], exclude: [] },
	type_scope: { include: ["**"], exclude: [] },
	strength: { lint_errors: 0, lint_warnings: 0, type_strict: true },
	ci_jobs: [],
	coverage_reports: [],
	change_classes: [],
	detector_rules: [],
};

const start = (h: ReturnType<typeof harness>, cwd: string): Promise<void> =>
	runHook(
		"session-start",
		JSON.stringify({ session_id: "s-1", cwd, source: "startup" }),
		h.deps,
	);

const snapshotOf = (h: ReturnType<typeof harness>) => {
	const request = h.requests.find((r) => r.url.endsWith("config-snapshots"));
	return request && JSON.parse(request.init.body as string)[0];
};

// catch-layers.md「規則を作る処理」
describe("repository rules at SessionStart", () => {
	it("starts a build when the repository has inputs it has not built", async () => {
		const root = repository();
		const h = harness({ git, homeDir: tempDir("hf-home-") });
		await start(h, root);
		expect(h.rulesBuilds).toEqual([root]);
		expect(snapshotOf(h)).not.toHaveProperty("repository_rules");
	});

	it("sends the built rules and starts no build for the same inputs", async () => {
		const root = repository();
		const home = tempDir("hf-home-");
		await writeRulesState(rulesStatePath(home, root), {
			attempted_hash: (await collectRuleInputs(root, git))?.hash as string,
			rules,
		});
		const h = harness({ git, homeDir: home });
		await start(h, root);
		expect(h.rulesBuilds).toEqual([]);
		expect(snapshotOf(h).repository_rules).toEqual(rules);
		expect(isConfigSnapshot(snapshotOf(h))).toBe(true);
	});

	it("starts no build on a machine that omits config and usage", async () => {
		const h = harness({
			git,
			managed: null,
			env: { HARNESSFORCE_ENDPOINT: "https://ingest.example.test" },
			userKey: {
				kind: "found",
				key: "hf_ik_ws1_user",
				omitsConfigAndUsage: true,
			},
		});
		await start(h, repository());
		expect(h.rulesBuilds).toEqual([]);
	});

	it("sends and prints nothing inside the agent that builds the rules", async () => {
		const h = harness({ git, env: { HARNESSFORCE_RULES_BUILD: "1" } });
		await start(h, repository());
		expect({
			requests: h.requests,
			out: h.out(),
			builds: h.rulesBuilds,
		}).toEqual({ requests: [], out: "", builds: [] });
	});
});

describe("the launched build", () => {
	it("passes the agent and the repository of the session to the CLI", async () => {
		const bin = tempDir("hf-rules-bin-");
		writeFileSync(join(bin, "harnessforce"), "", { mode: 0o755 });
		const launched: (readonly string[])[] = [];
		const start = createRulesBuildStarter({
			platform: "linux",
			env: { PATH: bin },
			exec: async (_file, args) => {
				launched.push(args);
				return { ok: true, stdout: "" };
			},
			processCwd: "/",
			homeDir: tempDir("hf-home-"),
			execPath: process.execPath,
			pluginVersion: "0.2.0",
		});
		await start("/repo");
		expect(launched).toEqual([
			["rules", "build", "--agent", "claude_code", "--cwd", "/repo"],
		]);
	});
});
