import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { parseDeviceChoices } from "../../src/allow/choices.js";
import { type DecisionInput, decide } from "../../src/allow/decide.js";
import {
	type ManagedFile,
	parseManagedFile,
	readManagedFile,
} from "../../src/config/managed-file.js";
import { resolveLoginChoices } from "../../src/login/choices.js";
import {
	presetOfAnswer,
	presetQuestion,
	presetScreen,
} from "../../src/login/preset-screen.js";
import { mergeDeviceConfig } from "../support/allow.js";
import { runCli } from "../support/cli.js";

// client-collection-control.md「非対話の導入と、組織が配る構成」: `/etc/harnessforce/managed.json`の`preset`は選択肢を
// 1つに絞り、`workspaces`のownerのrepositoryは、判定がそのWorkspaceだけを使う。配られた構成だけでは送らない。

const NOW = Date.parse("2026-12-09T00:00:00Z");
const WEB = "github.com/acme/web";
const ok = (
	preset: "metadata" | "team" | undefined,
	workspaces: Record<string, string> = {},
): ManagedFile => ({
	kind: "ok",
	preset,
	workspaces: new Map(Object.entries(workspaces)),
});

describe("parseManagedFile", () => {
	it("reads the preset and the workspaces, with the owner in lower case", () => {
		expect(
			parseManagedFile(
				JSON.stringify({ preset: "metadata", workspaces: { Acme: "ws2" } }),
			),
		).toEqual(ok("metadata", { acme: "ws2" }));
		expect(parseManagedFile("{}")).toEqual(ok(undefined));
	});

	it.each([
		["not JSON", "{"],
		["not an object", "[]"],
		["an unknown preset", JSON.stringify({ preset: "full" })],
		["workspaces that are not an object", JSON.stringify({ workspaces: [] })],
		["an empty Workspace", JSON.stringify({ workspaces: { acme: "" } })],
		[
			"an owner with a slash",
			JSON.stringify({ workspaces: { "acme/web": "w" } }),
		],
	])("is invalid with %s", (_, text) => {
		expect(parseManagedFile(text)).toEqual({ kind: "invalid" });
	});

	it("is absent when there is no file or no path (Windows)", async () => {
		const dir = tempDir("hf-managed-file-");
		expect(await readManagedFile(join(dir, "managed.json"))).toEqual({
			kind: "absent",
		});
		expect(await readManagedFile(undefined)).toEqual({ kind: "absent" });
	});
});

describe("decide with managed.json", () => {
	const assigned = (workspaceId: string, projectId: string) => ({
		workspaceId,
		copy: {
			workspaceId,
			fetchedAtMs: NOW,
			repositories: new Map([[WEB, { repository: WEB, projectId }]]),
		},
	});
	const input = (
		managed: ManagedFile,
		config: Record<string, unknown> = {},
	): DecisionInput => ({
		agent: "claude_code",
		isClientUnsupported: false,
		choices: parseDeviceChoices({
			kind: "ok",
			value: {
				format_version: 1,
				preset: "team",
				agents: ["claude_code"],
				require_link: false,
				omit_config_and_usage: false,
				include_projects: { ws1: ["p1"], ws2: ["p2"] },
				...config,
			},
		}),
		repository: WEB,
		upstream: undefined,
		workspaces: [assigned("ws1", "p1"), assigned("ws2", "p2")],
		managed,
		nowMs: NOW,
	});

	it("sends a repository two Workspaces assigned to the Workspace given for its owner", () => {
		expect(decide(input({ kind: "absent" })).result).toBe(
			"workspace_ambiguous",
		);
		expect(decide(input(ok(undefined, { acme: "ws2" })))).toMatchObject({
			result: "send",
			workspaceId: "ws2",
		});
	});

	it("does not use a link to another Workspace for that owner", () => {
		const links = { [WEB]: { workspace_id: "ws1", project_id: "p1" } };
		expect(decide(input({ kind: "absent" }, { links }))).toMatchObject({
			result: "send",
			workspaceId: "ws1",
		});
		expect(
			decide(input(ok(undefined, { acme: "ws2" }), { links })),
		).toMatchObject({ result: "send", workspaceId: "ws2" });
	});

	it("asks for a login when the given Workspace is not logged in", () => {
		expect(decide(input(ok(undefined, { acme: "ws3" }))).result).toBe(
			"not_logged_in",
		);
	});

	it("does not count a link to another Workspace when only linked repositories send", () => {
		const links = { [WEB]: { workspace_id: "ws1", project_id: "p1" } };
		const pinned = ok(undefined, { acme: "ws2" });
		expect(decide(input(pinned, { links, require_link: true })).result).toBe(
			"not_linked",
		);
		expect(
			decide(
				input(pinned, {
					links: { [WEB]: { workspace_id: "ws2", project_id: "p2" } },
					require_link: true,
				}),
			),
		).toMatchObject({ result: "send", workspaceId: "ws2" });
	});

	it("does not send while the list of the given Workspace is stale", () => {
		const stale = input(ok(undefined, { acme: "ws2" }));
		expect(
			decide({
				...stale,
				workspaces: [
					assigned("ws1", "p1"),
					{ workspaceId: "ws2", copy: undefined },
				],
			}).result,
		).toBe("copy_stale");
	});

	it("leaves repositories of other owners to the usual rule", () => {
		expect(decide(input(ok(undefined, { other: "ws2" }))).result).toBe(
			"workspace_ambiguous",
		);
	});

	it("leaves the decision to the device choices when the file names a preset, or cannot be read", () => {
		const one = (managed: ManagedFile) =>
			decide({
				...input(managed),
				workspaces: [assigned("ws1", "p1")],
			}).result;
		expect(one(ok("metadata"))).toBe("send");
		expect(one({ kind: "invalid" })).toBe("send");
		expect(decide(input({ kind: "invalid" })).result).toBe(
			"workspace_ambiguous",
		);
	});
});

describe("the preset screen with a preset given by the organization", () => {
	const content = {
		isPromptsStored: true,
		isModelAndToolsStored: true,
		visibility: "all_members" as const,
		retentionDays: 30,
	};

	it("offers only that preset and not now", () => {
		const screen = presetScreen({
			projects: [],
			content,
			managedPreset: "metadata",
		});
		expect(screen).toContain(
			"Your organization allows only metadata on this machine.",
		);
		expect(screen).toContain("  1) metadata");
		expect(screen).not.toContain("  2) team");
		expect(presetQuestion("metadata")).toBe("Choose 1 or 0: ");
		expect(
			["1", "metadata", "2", "team", "0"].map((answer) =>
				presetOfAnswer(answer, "metadata"),
			),
		).toEqual(["metadata", "metadata", undefined, undefined, "not_now"]);
	});

	it("asks again on a machine that chose another preset", async () => {
		const home = tempDir("hf-managed-home-");
		const settings = {
			kind: "ok" as const,
			value: { format_version: 1, preset: "team", agents: ["codex"] },
		};
		const deps = { env: {}, homeDir: home };
		expect(
			(await resolveLoginChoices(settings, {}, deps, "metadata")).kind,
		).toBe("needsPreset");
		expect((await resolveLoginChoices(settings, {}, deps, "team")).kind).toBe(
			"ok",
		);
	});
});

describe("harnessforce config preset with managed.json", () => {
	const run = (home: string, managedFile: string, ...args: string[]) =>
		runCli(["config", "preset", ...args], {
			homeDir: home,
			managedFile,
			fetch: async () => {
				throw new Error("must not fetch");
			},
		});

	it("refuses another preset and shows what the organization gave", async () => {
		const home = tempDir("hf-managed-home-");
		const managedFile = join(tempDir("hf-managed-etc-"), "managed.json");
		writeFileSync(
			managedFile,
			JSON.stringify({ preset: "metadata", workspaces: { acme: "ws2" } }),
		);
		mergeDeviceConfig(home, {});
		const refused = await run(home, managedFile, "team");
		expect(refused.code).toBe(1);
		expect(refused.err).toContain("allows only the preset");
		expect(
			JSON.parse(
				readFileSync(join(home, ".harnessforce", "config.json"), "utf8"),
			).preset,
		).toBeUndefined();
		expect((await run(home, managedFile, "metadata")).code).toBe(0);
		expect((await run(home, managedFile)).out).toBe(
			[
				"preset: metadata (version 1)",
				"Preset metadata sets these when first chosen: require-link on, omit-config-and-usage off, plugin-auto-update off",
				"preset is limited to metadata (/etc/harnessforce/managed.json)",
				"repositories of acme send to Workspace ws2 only (/etc/harnessforce/managed.json)",
				"",
			].join("\n"),
		);
	});

	it("refuses any preset when the file cannot be read", async () => {
		const home = tempDir("hf-managed-home-");
		const managedFile = join(tempDir("hf-managed-etc-"), "managed.json");
		writeFileSync(managedFile, "{");
		const refused = await run(home, managedFile, "metadata");
		expect(refused.code).toBe(1);
		expect(refused.err).toContain("cannot be read");
	});
});
