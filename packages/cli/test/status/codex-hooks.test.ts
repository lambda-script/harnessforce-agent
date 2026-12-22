import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCodexHooksReader } from "../../src/status/codex-hooks.js";

const HOOK = {
	eventName: "sessionStart",
	command: "harnessforce hook session-start",
	trustStatus: "untrusted",
};

// `codex app-server`の代わり。1行ずつのJSON-RPCを読み、stdinが閉じるまで終わらない。
function fakeCodex(onHooksList: string): NodeJS.ProcessEnv {
	const dir = mkdtempSync(join(tmpdir(), "hf-codex-"));
	const file = join(dir, "codex");
	writeFileSync(
		file,
		`#!${process.execPath}
// otelを止めずに起動すると、Codexは\`headers_helper\`を動かし、statusが転送口を起動してしまう。
const off = ["exporter", "trace_exporter", "metrics_exporter"].flatMap((key) => ["-c", "otel." + key + "=none"]);
if (process.argv.slice(2).join(" ") !== ["app-server", ...off].join(" ")) process.exit(2);
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	if (method === "initialize") {
		send({ id, result: {} });
		send({ method: "configWarning", params: {} });
	}
	if (method === "hooks/list") { ${onHooksList} }
});
setInterval(() => {}, 1000);
`,
	);
	chmodSync(file, 0o755);
	return { PATH: [dir, process.env.PATH].join(delimiter) };
}

const read = (env: NodeJS.ProcessEnv, timeoutMs = 5000) =>
	createCodexHooksReader({
		platform: process.platform,
		env,
		cwd: tmpdir(),
		timeoutMs,
	})();

describe.skipIf(process.platform === "win32")("createCodexHooksReader", () => {
	it("returns the hooks Codex lists for the directory", async () => {
		const env = fakeCodex(
			`send({ id, result: { data: [{ cwd: params.cwds[0], hooks: [${JSON.stringify(HOOK)}] }] } });`,
		);

		expect(await read(env)).toEqual([HOOK]);
	});

	it.each([
		["refuses the request", `send({ id, error: { code: -32601 } });`],
		["answers another shape", `send({ id, result: {} });`],
		["writes a line that is not JSON", `process.stdout.write("oops\\n");`],
		["exits before it answers", "process.exit(1);"],
	])("returns undefined when Codex %s", async (_name, onHooksList) => {
		expect(await read(fakeCodex(onHooksList))).toBeUndefined();
	});

	it("returns undefined when Codex does not answer in time", async () => {
		expect(await read(fakeCodex(""), 500)).toBeUndefined();
	});

	it("returns undefined when there is no codex", async () => {
		expect(await read({ PATH: "/nonexistent" })).toBeUndefined();
	});
});
