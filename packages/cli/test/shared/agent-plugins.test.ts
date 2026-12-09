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

	const recording = (answers: Record<string, boolean>) => {
		const calls: string[] = [];
		let installs = 0;
		const run: AgentRun = async (_, args) => {
			calls.push(args.join(" "));
			if (args[1] === "list") return { ok: true, stdout: "[]" };
			if (args[1] === "install") {
				installs += 1;
				return { ok: installs > 1 && answers.retry === true, stdout: "" };
			}
			return { ok: answers.update === true, stdout: "" };
		};
		return { run, calls };
	};

	// 分ける前の写しには`harnessforce-mcp`が無い。
	it("updates an old copy of the marketplace and installs again", async () => {
		const claude = recording({ update: true, retry: true });
		expect(await installClaudePlugin(claude.run, ID)).toBe("installed");
		expect(claude.calls).toEqual([
			"plugin list --json",
			`plugin install ${ID}`,
			"plugin marketplace update harnessforce-agent",
			`plugin install ${ID}`,
		]);
	});

	// user settingsに書いただけのmarketplaceは、Claude Codeが次の起動で取得し、有効なpluginを入れる。
	it("leaves the install to the next start when the marketplace is not fetched yet", async () =>
		expect(await installClaudePlugin(recording({}).run, ID)).toBe("deferred"));

	it("reports a failed install after the update", async () =>
		expect(await installClaudePlugin(recording({ update: true }).run, ID)).toBe(
			"failed",
		));
});
