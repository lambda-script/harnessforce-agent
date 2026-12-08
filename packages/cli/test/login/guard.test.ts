import { describe, expect, it } from "vitest";
import { ForeignChange, guard, tilde } from "../../src/login/plan.js";
import {
	mergeCodexConfig,
	parseCodexConfig,
	withoutHarnessforceCodex,
} from "../../src/shared/codex-config.js";

// client-collection-control.md「loginが聞くこと、書くもの」: Harnessforceの値以外が変わるなら、どのfileも書かない。

const input = {
	connection: "https://hf.example.test",
	ingestEndpoint: "https://ingest.example.test/base",
	headersHelper: "harnessforce otel-headers --local",
	forward: { port: 14318, caCertPath: "/home/u/.harnessforce/forward/ca.pem" },
	logUserPrompt: false,
	logAgentResponses: false,
	heads: { command: "harnessforce", commandWindows: "harnessforce.cmd" },
	isOurHead: (head: string) => head === "harnessforce",
	mcp: true,
};

const USER = `model = "gpt-5"

[mcp_servers.other]
url = "https://other.example.test/mcp"
`;

const strip = (text: string) =>
	withoutHarnessforceCodex(parseCodexConfig(text), input);

describe("the guard of login", () => {
	it("lets a change of Harnessforce's values through", () => {
		const after = mergeCodexConfig(USER, input).text;
		expect(() =>
			guard("~/.codex/config.toml", strip(USER), strip(after)),
		).not.toThrow();
	});

	it("stops and names the keys when a value that is not Harnessforce's would change", () => {
		const after = mergeCodexConfig(USER, input).text.replace(
			"https://other.example.test/mcp",
			"https://changed.example.test/mcp",
		);
		let thrown: unknown;
		try {
			guard("~/.codex/config.toml", strip(USER), strip(after));
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ForeignChange);
		expect(thrown).toMatchObject({
			file: "~/.codex/config.toml",
			keys: ["mcp_servers.other.url"],
		});
	});
});

// 差分の見出しは、どのOSでもhomeの下を`~/`と`/`で示す。
describe("the label of a file in the diff", () => {
	it("starts from ~/ under a Windows home", () =>
		expect(tilde("C:\\Users\\u\\.claude\\settings.json", "C:\\Users\\u")).toBe(
			"~/.claude/settings.json",
		));

	it("starts from ~/ under a POSIX home and keeps a path elsewhere", () => {
		expect(tilde("/home/u/.codex/config.toml", "/home/u")).toBe(
			"~/.codex/config.toml",
		);
		expect(tilde("/etc/codex/config.toml", "/home/u")).toBe(
			"/etc/codex/config.toml",
		);
	});
});
