import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Claudeのplugin directoryの申請の決まりを、GitHubのfolderから配る形で固定する。
// https://claude.com/docs/plugins/pre-submission-checklist
const dist = fileURLToPath(
	new URL("../../../distribution/harnessforce/", import.meta.url),
);
const read = (path: string) => readFileSync(join(dist, path), "utf8");
const readJson = (path: string) => JSON.parse(read(path));

type Handler = {
	type: string;
	command: string;
	args?: string[];
	async?: boolean;
	timeout?: number;
};
type HooksJson = {
	hooks: Record<string, { matcher?: string; hooks: Handler[] }[]>;
};

describe("the Claude Code hooks of the distributed plugin", () => {
	const { hooks } = readJson("hooks/hooks.json") as HooksJson;
	const handlers = Object.values(hooks).flatMap((groups) =>
		groups.flatMap((group) => group.hooks),
	);

	it("registers no PermissionRequest hook", () =>
		expect(Object.keys(hooks)).not.toContain("PermissionRequest"));

	it("counts a permission prompt and sends its wait from Notification", () => {
		expect(
			hooks.Notification?.map(({ matcher, hooks }) => [
				matcher,
				hooks.map((hook) => [hook.args?.[1], hook.async]),
			]),
		).toEqual([
			["^permission_prompt$", [["permission-request", true]]],
			["^permission_prompt$", [["session-wait", true]]],
		]);
	});

	it("runs node with args, and names no variable other than the plugin root", () => {
		// Claude Codeが展開するplaceholderであり、JSのtemplateではない。
		const pluginRoot = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
		expect(handlers.length).toBeGreaterThan(0);
		for (const { command, args } of handlers) {
			expect(command).toBe("node");
			expect(args).toEqual([
				`${pluginRoot}/scripts/harnessforce-hook.cjs`,
				expect.stringMatching(/^[a-z-]+$/),
			]);
		}
	});
});

describe("the files of the distributed plugin", () => {
	// directoryは、packageを取ってきて実行するshellの形の文字列を、実行しない文章の中でも指摘する。
	it("has no shell text in the hook script that downloads and runs code", () => {
		expect(read("scripts/harnessforce-hook-main.cjs")).not.toMatch(
			/\b(npm|pnpm|yarn|bun) (install|i|add|exec|dlx)\b|\b(npx|bunx|uvx) |\bpip3? install\b|\bbrew install\b|\bgit clone\b|\b(curl|wget|iwr|irm)\b|\|\s*(ba|z)?sh\b/,
		);
	});

	// https://code.claude.com/docs/en/plugins-reference の、plugin.jsonのfieldの一覧。
	const MANIFEST_FIELDS = [
		"$schema",
		"name",
		"displayName",
		"version",
		"description",
		"author",
		"homepage",
		"repository",
		"license",
		"keywords",
		"metadata",
		"icon",
		"documentationUrl",
		"supportUrl",
		"privacyPolicyUrl",
		"termsOfServiceUrl",
		"defaultEnabled",
		"engines",
		"dependencies",
		"network",
		"userConfig",
		"types",
		"channels",
		"skills",
		"commands",
		"agents",
		"hooks",
		"mcpServers",
		"lspServers",
		"outputStyles",
		"workflows",
		"experimental",
	];

	it("has only documented fields in plugin.json", () => {
		const fields = Object.keys(readJson(".claude-plugin/plugin.json"));
		expect(fields.filter((f) => !MANIFEST_FIELDS.includes(f))).toEqual([]);
	});

	// 引用符の無い値の`: `と`#`は、YAMLがmappingやcommentとして読む。
	it("quotes every front matter value that holds a colon or a hash", () => {
		const unquoted = readdirSync(dist, { recursive: true })
			.map(String)
			.filter((path) => path.endsWith(".md"))
			.flatMap((path) => {
				const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read(path))?.[1];
				return (block?.split(/\r?\n/) ?? [])
					.filter((line) => /^\s*[\w-]+: +[^"'|>[{ ].*(: |#)/.test(line))
					.map((line) => `${relative(".", path)}: ${line.slice(0, 40)}`);
			});
		expect(unquoted).toEqual([]);
	});

	// 端末の環境変数の秘密の値を読むと、directoryが指摘する。hookが環境から読む秘密は、Claude CodeがuserConfigの値を
	// 渡す変数だけである。Workspace用のkeyはmanaged settingsのfileから読む。
	it("reads no secret from the environment except the userConfig option", () => {
		const script = read("scripts/harnessforce-hook-main.cjs");
		const secret = /[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*/.source;
		expect(
			script.match(new RegExp(`\\benv(\\.|\\[["'])${secret}`, "g")) ?? [],
		).toEqual([]);
		expect(
			[...script.matchAll(/CLAUDE_PLUGIN_OPTION_[A-Z_]+/g)].map(([v]) => v),
		).toEqual([
			"CLAUDE_PLUGIN_OPTION_INGEST_KEY",
			"CLAUDE_PLUGIN_OPTION_INGEST_ENDPOINT",
		]);
	});
});
