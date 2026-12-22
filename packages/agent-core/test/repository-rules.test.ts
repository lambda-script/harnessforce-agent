import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RepositoryRules } from "@harnessforce/semconv";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { createGitRunner } from "../src/process/git.js";
import { collectRuleInputs } from "../src/repository-rules/inputs.js";
import {
	readSessionRules,
	snapshotRules,
} from "../src/repository-rules/snapshot.js";
import {
	lockRules,
	RULES_LOCK_STALE_MS,
	rulesStatePath,
	writeRulesState,
} from "../src/repository-rules/store.js";
import { isRepositoryRulesOn } from "../src/repository-rules/switch.js";

const git = createGitRunner({
	platform: process.platform,
	env: process.env,
	processCwd: "/",
	excludeTarget: false,
});

const write = (root: string, path: string, text: string) => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
};

function repository(files: Record<string, string>) {
	const root = tempDir("hf-rules-repo-");
	execFileSync("git", ["init", "-q", root]);
	for (const [path, text] of Object.entries(files)) write(root, path, text);
	execFileSync("git", ["-C", root, "add", "-A"]);
	return execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
		encoding: "utf8",
	}).trim();
}

const device = (config: unknown) => {
	const home = tempDir("hf-rules-home-");
	if (config !== undefined)
		write(home, ".harnessforce/config.json", JSON.stringify(config));
	return home;
};

describe("collectRuleInputs", () => {
	it("reads the tracked instructions, tool settings and workflows", async () => {
		const root = repository({
			"AGENTS.md": "agents",
			".claude/rules/a.md": "rule",
			"packages/a/package.json": "{}",
			".github/workflows/ci.yml": "on: push",
			"src/index.ts": "code",
		});
		writeFileSync(join(root, "CLAUDE.md"), "untracked");

		const inputs = await collectRuleInputs(root, git);

		expect(inputs?.files.map((f) => f.path).sort()).toEqual([
			".claude/rules/a.md",
			".github/workflows/ci.yml",
			"AGENTS.md",
			"packages/a/package.json",
		]);
	});

	it("changes the hash only when an input changes", async () => {
		const root = repository({ "package.json": "{}", "src/a.ts": "a" });
		const before = await collectRuleInputs(root, git);
		writeFileSync(join(root, "src/a.ts"), "b");
		expect((await collectRuleInputs(root, git))?.hash).toBe(before?.hash);
		writeFileSync(join(root, "package.json"), '{"a":1}');
		expect((await collectRuleInputs(root, git))?.hash).not.toBe(before?.hash);
	});

	it.skipIf(process.platform === "win32")(
		"does not read through a link that leaves the repository",
		async () => {
			const outside = tempDir("hf-rules-outside-");
			write(outside, "secret", "secret");
			const root = repository({ "package.json": "{}" });
			symlinkSync(join(outside, "secret"), join(root, "AGENTS.md"));
			execFileSync("git", ["-C", root, "add", "-A"]);

			const inputs = await collectRuleInputs(root, git);

			expect(inputs?.files.map((f) => f.path)).toEqual(["package.json"]);
		},
	);

	// 追跡するsymlinkの先が追跡しないfileなら、そのfileは端末だけのものである。
	it.skipIf(process.platform === "win32")(
		"reads through a link only to a tracked file",
		async () => {
			const root = repository({ "package.json": "{}", "docs/rules.md": "r" });
			writeFileSync(join(root, ".env"), "secret");
			symlinkSync(".env", join(root, "CLAUDE.md"));
			symlinkSync("docs/rules.md", join(root, "AGENTS.md"));
			execFileSync("git", ["-C", root, "add", "CLAUDE.md", "AGENTS.md"]);

			const inputs = await collectRuleInputs(root, git);

			expect(inputs?.files).toEqual([
				{ path: "AGENTS.md", text: "r" },
				{ path: "package.json", text: "{}" },
			]);
		},
	);

	it("returns nothing outside a repository", async () => {
		expect(
			await collectRuleInputs(tempDir("hf-rules-plain-"), git),
		).toBeUndefined();
	});
});

describe("isRepositoryRulesOn", () => {
	const isOn = (config: unknown, organization?: unknown) => {
		const home = device(config);
		if (organization !== undefined)
			write(home, "managed.json", JSON.stringify(organization));
		return isRepositoryRulesOn({
			homeDir: home,
			organizationFile: join(home, "managed.json"),
		});
	};

	it.each([
		["no device settings", undefined, undefined, true],
		["the team preset", { preset: "team" }, undefined, true],
		["the metadata preset", { preset: "metadata" }, undefined, false],
		["set off", { repository_rules: false }, undefined, false],
		["a device that omits", { omit_config_and_usage: true }, undefined, false],
		[
			"a value that is not a boolean",
			{ repository_rules: "on" },
			undefined,
			false,
		],
		[
			"managed off",
			{ repository_rules: true },
			{ repository_rules: false },
			false,
		],
		[
			"managed on",
			{ repository_rules: false },
			{ repository_rules: true },
			true,
		],
	])("with %s", async (_name, config, organization, expected) => {
		expect(await isOn(config, organization)).toBe(expected);
	});

	it("is off when the device settings cannot be read", async () => {
		const home = device(undefined);
		write(home, ".harnessforce/config.json", "{");
		expect(
			await isRepositoryRulesOn({
				homeDir: home,
				organizationFile: undefined,
			}),
		).toBe(false);
	});

	it("is narrowed by the scope of the config directory", async () => {
		const home = device({ scopes: { "/c": { preset: "metadata" } } });
		expect(
			await isRepositoryRulesOn({
				homeDir: home,
				organizationFile: undefined,
				configDir: "/c",
			}),
		).toBe(false);
	});
});

const rules = {
	detector_rules: ["rules/a.md", "gone"],
} as unknown as RepositoryRules;

describe("readSessionRules", () => {
	const read = (cwd: string, homeDir: string) =>
		readSessionRules({
			cwd,
			homeDir,
			organizationFile: undefined,
			configDir: "/c",
			git,
		});

	it("asks for a build only when the inputs changed", async () => {
		const root = repository({ "package.json": "{}" });
		const home = device(undefined);
		expect(await read(root, home)).toEqual({ isStale: true });
		const inputs = await collectRuleInputs(root, git);
		await writeRulesState(rulesStatePath(home, root), {
			attempted_hash: inputs?.hash as string,
			rules,
		});
		expect(await read(root, home)).toEqual({ rules, isStale: false });
	});

	it("returns nothing on a device that turned it off", async () => {
		const root = repository({ "package.json": "{}" });
		expect(
			await read(root, device({ repository_rules: false })),
		).toBeUndefined();
	});
});

describe("snapshotRules", () => {
	const components = [
		{ kind: "rule", id: "rules/a.md", source: "repository", hash: "a" },
	] as const;

	it("keeps only the detectors of rules in the snapshot", () => {
		expect(
			snapshotRules(rules, [...components]).repository_rules?.detector_rules,
		).toEqual(["rules/a.md"]);
	});

	it("omits rules over the size limit", () => {
		const large = { ...rules, test_files: ["a".repeat(64 * 1024)] };
		expect(snapshotRules(large, [...components])).toEqual({});
	});
});

describe("lockRules", () => {
	it("refuses a second lock until the first is released or stale", async () => {
		const path = rulesStatePath(device(undefined), "/repo");
		const now = new Date();
		const release = await lockRules(path, now);
		expect(await lockRules(path, now)).toBeUndefined();
		const later = new Date(now.getTime() + RULES_LOCK_STALE_MS + 1000);
		expect(await lockRules(path, later)).toBeDefined();
		await release?.();
		expect(await lockRules(path, now)).toBeDefined();
	});
});
