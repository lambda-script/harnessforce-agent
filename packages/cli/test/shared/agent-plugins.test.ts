import { describe, expect, it } from "vitest";
import {
	type AgentRun,
	claudePluginVersion,
	installClaudePlugin,
} from "../../src/shared/agent-plugins.js";

const ID = "harnessforce-mcp@harnessforce-agent";
const SOURCE = "lambda-script/harnessforce-agent";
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
		expect(
			await installClaudePlugin(async () => undefined, ID, {
				marketplaceSource: SOURCE,
			}),
		).toBe("no-agent"));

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
			return { ok: answers[args[2] ?? ""] === true, stdout: "" };
		};
		return { run, calls };
	};

	// 分ける前の写しには`harnessforce-mcp`が無い。
	it("updates an old copy of the marketplace and installs again", async () => {
		const claude = recording({ update: true, retry: true });
		expect(
			await installClaudePlugin(claude.run, ID, { marketplaceSource: SOURCE }),
		).toBe("installed");
		expect(claude.calls).toEqual([
			"plugin list --json",
			`plugin install ${ID}`,
			"plugin marketplace update harnessforce-agent",
			`plugin install ${ID}`,
		]);
	});

	// user settingsに書いただけのmarketplaceは、足してから入れる。
	it("adds a marketplace that is not fetched yet", async () => {
		const claude = recording({ add: true, retry: true });
		expect(
			await installClaudePlugin(claude.run, ID, { marketplaceSource: SOURCE }),
		).toBe("installed");
		expect(claude.calls.slice(-2)).toEqual([
			`plugin marketplace add ${SOURCE}`,
			`plugin install ${ID}`,
		]);
	});

	it("fails when the marketplace cannot be added", async () =>
		expect(
			await installClaudePlugin(recording({}).run, ID, {
				marketplaceSource: SOURCE,
			}),
		).toBe("failed"));

	// 足すsourceをcommandで表せない端末では、Claude Codeが次の起動で取得する。
	it("leaves the install to the next start without a source to add", async () =>
		expect(
			await installClaudePlugin(recording({}).run, ID, {
				marketplaceSource: undefined,
			}),
		).toBe("deferred"));

	it("stops when the marketplace cannot be added", async () => {
		const calls: string[] = [];
		const run: AgentRun = async (_, args) => {
			calls.push(args.join(" "));
			return args[1] === "list"
				? { ok: true, stdout: "[]" }
				: { ok: false, stdout: "" };
		};
		expect(
			await installClaudePlugin(run, ID, { marketplaceSource: SOURCE }),
		).toBe("failed");
		expect(calls.filter((call) => call.startsWith("plugin install"))).toEqual([
			`plugin install ${ID}`,
		]);
	});

	// 通信できない端末で、上限まで待つ導入を2回続けない。
	it("does not try again after a timeout", async () => {
		const calls: string[] = [];
		const run: AgentRun = async (_, args) => {
			calls.push(args.join(" "));
			return args[1] === "list"
				? { ok: true, stdout: "[]" }
				: { ok: false, stdout: "", isTimedOut: true };
		};
		expect(
			await installClaudePlugin(run, ID, { marketplaceSource: SOURCE }),
		).toBe("failed");
		expect(calls).toEqual(["plugin list --json", `plugin install ${ID}`]);
	});

	it("reports a failed install after the update", async () =>
		expect(
			await installClaudePlugin(recording({ update: true }).run, ID, {
				marketplaceSource: SOURCE,
			}),
		).toBe("failed"));
});
