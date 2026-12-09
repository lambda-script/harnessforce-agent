import { describe, expect, it } from "vitest";
import {
	type AgentRun,
	claudePluginVersion,
	installClaudePlugin,
} from "../../src/shared/agent-plugins.js";

const ID = "harnessforce-mcp@harnessforce-agent";
const answering =
	(
		list: { ok: boolean; stdout: string } | undefined,
		install = true,
	): AgentRun =>
	async (_, args) =>
		args[1] === "list" ? list : { ok: install, stdout: "" };

describe("claudePluginVersion", () => {
	it("reads the version that claude plugin list shows", async () =>
		expect(
			await claudePluginVersion(
				answering({
					ok: true,
					stdout: JSON.stringify([
						{ id: "other@x", version: "1.0.0" },
						{ id: ID, version: "0.9.0", enabled: true },
					]),
				}),
				ID,
			),
		).toBe("0.9.0"));

	it("is null when the plugin is not installed", async () =>
		expect(
			await claudePluginVersion(answering({ ok: true, stdout: "[]" }), ID),
		).toBeNull());

	it.each([
		["claude is missing", undefined],
		["the command fails", { ok: false, stdout: "" }],
		["the output is not JSON", { ok: true, stdout: "Installed plugins:" }],
		["the output is not a list", { ok: true, stdout: "{}" }],
		[
			"the version is not a string",
			{ ok: true, stdout: JSON.stringify([{ id: ID }]) },
		],
	])("is undefined when %s", async (_, list) =>
		expect(await claudePluginVersion(answering(list), ID)).toBeUndefined(),
	);
});

describe("installClaudePlugin", () => {
	it("does nothing without claude", async () =>
		expect(await installClaudePlugin(async () => undefined, ID)).toBe(
			"no-agent",
		));

	it("reports a failed install", async () =>
		expect(
			await installClaudePlugin(
				answering({ ok: true, stdout: "[]" }, false),
				ID,
			),
		).toBe("failed"));
});
