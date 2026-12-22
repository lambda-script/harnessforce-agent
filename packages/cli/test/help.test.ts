import { describe, expect, it } from "vitest";
import { runCli } from "./support/cli.js";

const COMMANDS = [
	"login",
	"import",
	"status",
	"otel-headers",
	"run",
	"insights",
	"top",
	"hook",
	"link",
] as const;

describe("harnessforce --help", () => {
	it.each([[["--help"]], [["-h"]], [["help"]]])(
		"lists every command with a one-line description for %j",
		async (argv) => {
			const r = await runCli(argv);
			expect(r.code).toBe(0);
			expect(r.err).toBe("");
			expect(r.out).toContain("Usage: harnessforce <command> [options]");
			for (const command of COMMANDS)
				expect(r.out).toMatch(new RegExp(`^  ${command} {2,}\\S`, "m"));
			expect(r.out).toContain("harnessforce <command> --help");
		},
	);

	it("lists the commands the agents run apart from the ones you run", async () => {
		const { out } = await runCli(["--help"]);
		const [yours, agents] = out.split("Commands your agents run:\n") as [
			string,
			string,
		];
		for (const command of [
			"login",
			"import",
			"status",
			"run",
			"insights",
			"top",
		])
			expect(yours).toMatch(new RegExp(`^  ${command} {2,}\\S`, "m"));
		for (const command of [
			"otel-headers",
			"hook",
			"collect",
			"status-line",
			"insights record",
		]) {
			expect(yours).not.toMatch(new RegExp(`^  ${command} {2,}\\S`, "m"));
			expect(agents).toMatch(new RegExp(`^  ${command} {2,}\\S`, "m"));
		}
	});

	it("keeps the overview short enough to scan", async () => {
		const r = await runCli(["--help"]);
		// 1つのcommandが1行。`status-line`を足して34行になった。
		expect(r.out.split("\n").length).toBeLessThan(35);
	});
});

describe("harnessforce <command> --help", () => {
	it.each(COMMANDS)(
		"explains %s with the required sections",
		async (command) => {
			const r = await runCli([command, "--help"]);
			expect(r.code).toBe(0);
			expect(r.err).toBe("");
			expect(r.out).toContain(`Usage: harnessforce ${command}`);
			for (const heading of [
				"When to use",
				"What it does",
				"Sends",
				"Does not send",
				"Exit codes",
				"Examples",
			])
				expect(r.out).toContain(`${heading}:`);
		},
	);

	it.each([
		[["help", "insights"], "insights"],
		[["insights", "-h"], "insights"],
		[["insights", "record", "--help"], "insights"],
		[["run", "--issue", "ABC-1", "--help"], "run"],
	])("answers %j with the %s page", async (argv, command) => {
		const r = await runCli(argv);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Usage: harnessforce ${command}`);
	});

	it("documents the options each command accepts", async () => {
		const out = async (command: string) =>
			(await runCli([command, "--help"])).out;
		expect(await out("login")).toContain("--send-content on|off");
		expect(await out("login")).toContain("--mcp on|off");
		expect(await out("login")).not.toContain("the next login applies it");
		expect(await out("login")).toContain("--dry-run");
		expect(await out("config")).toContain("set send-content off");
		expect(await out("config")).toContain("set send-content on|off");
		expect(await out("config")).toContain("add|remove include-project");
		expect(await out("config")).toContain("add|remove exclude-repository");
		expect(await out("check")).toContain("--json");
		expect(await out("check")).toContain("--issue");
		expect(await out("login")).toContain("--port");
		expect(await out("top")).toContain("--once");
		expect(await out("top")).toContain("--theme");
		expect(await out("insights")).toContain("--no-send");
		expect(await out("insights")).toContain("clear");
		expect(await out("run")).toContain("--issue");
	});

	it("names the Codex config.toml as the one file that holds the ingest key", async () => {
		const out = (await runCli(["login", "--help"])).out;
		expect(out).toContain("config.toml");
		expect(out).not.toContain("never written to a plain file");
	});

	// mcpはClaude Codeの`enabledPlugins`の`harnessforce-mcp`とCodexの`[mcp_servers.harnessforce]`の両方を切り替える。
	it.each([[["login", "--help"]], [["config", "--help"]]])(
		"says mcp turns the MCP server on for both agents in %j",
		async (argv) => {
			const out = (await runCli(argv)).out.replace(/\s+/g, " ");
			expect(out).toContain("MCP server for Claude Code and Codex");
		},
	);

	it("passes --help after the separator to the launched agent", async () => {
		const r = await runCli([
			"run",
			"--issue",
			"ABC-1",
			"--",
			"agent",
			"--help",
		]);
		expect(r.out).not.toContain("Usage: harnessforce run");
	});

	it("does not treat --help as a hook invocation", async () => {
		const r = await runCli(["hook", "--help"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(
			"Usage: harnessforce hook session-start|user-prompt-submit|subagent-start|pre-tool-use|post-tool-use|stop",
		);
	});
});

// correlation.md「Codex」: keyはkeychainだけに置き、Codexはheaders helperからkeyを得る。
describe("harnessforce login --help", () => {
	it("does not say a key is kept in plain text", async () => {
		const r = await runCli(["login", "--help"]);
		expect(r.out).not.toMatch(/plain text/i);
		expect(r.out).toContain("harnessforce otel-headers --agent codex");
	});
});

// correlation.md「CLI」: otel-headersの終了コード（3 keyが無い、4 送信先を確かめられない、5 版が対応外、1 それ以外）。
describe("harnessforce otel-headers --help", () => {
	it("lists the exit codes the command uses", async () => {
		const r = await runCli(["otel-headers", "--help"]);
		for (const code of ["0", "3", "4", "5", "1"])
			expect(r.out).toMatch(new RegExp(`^  ${code}  \\S`, "m"));
	});
	// correlation.md「Codexのheaders helper」: Codexの`headers_helper`の形。
	it("documents the Codex form", async () => {
		const r = await runCli(["otel-headers", "--help"]);
		expect(r.out).toContain("Usage: harnessforce otel-headers [--local]");
		expect(r.out).toContain("harnessforce otel-headers --local");
	});
});

// correlation.md「session import」: Claude Codeの取り込みはcommitを送らず、Codexだけが送る。
describe("harnessforce import --help", () => {
	it("says only Codex sessions send the commit", async () => {
		const r = await runCli(["import", "--help"]);
		expect(r.out).not.toMatch(/repository, branch, commit/);
		expect(r.out).toMatch(/Codex sessions also send the commit/);
	});
});

// correlation.md「session import」・onboarding.md「harnessforce status」・read-api.md: 送る対象と照合の対象は、GET /api/v1/repositories が返すProjectに割り当てたrepositoryに限る。
describe.each(["import", "insights", "status"])(
	"harnessforce %s --help",
	(command) => {
		it("names the project assignment as the condition for sending", async () => {
			const r = await runCli([command, "--help"]);
			expect(r.out).not.toMatch(/\bconnected repositories\b|\bnot connected\b/);
			expect(r.out).toMatch(/assigned to a\s+project/);
		});
	},
);

describe("harnessforce recordings --help", () => {
	it("names the console output and the request URLs as sent and not masked", async () => {
		const out = (await runCli(["recordings", "--help"])).out.replace(
			/\s+/g,
			" ",
		);
		expect(out).toContain("the console output (including uncaught errors)");
		expect(out).toContain("the URLs of requests");
		expect(out).toContain("nothing in the console output is masked");
	});
});

describe("harnessforce with an unknown command", () => {
	it("points to --help on stderr and exits 2", async () => {
		const r = await runCli(["bogus"]);
		expect(r.code).toBe(2);
		expect(r.out).toBe("");
		expect(r.err).toContain("harnessforce --help");
	});

	it("rejects help for a command that does not exist", async () => {
		const r = await runCli(["help", "bogus"]);
		expect(r.code).toBe(2);
		expect(r.err).toContain("harnessforce --help");
	});
});
