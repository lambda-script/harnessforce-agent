import { execFile } from "node:child_process";
import { describe, expect, it } from "vitest";

const RUNNER = new URL("../../src/status-line/process.ts", import.meta.url)
	.href;

// 子processの出力は利用者の端末へそのまま渡るため、別のprocessから読んで確かめる。
const runIn = (command: string, input: string) =>
	new Promise<{ stdout: string; code: number }>((resolve) => {
		const script = `import { createStatusLineRunner } from ${JSON.stringify(RUNNER)};
process.exitCode = await createStatusLineRunner(process.platform, process.env)(${JSON.stringify(command)}, Buffer.from(${JSON.stringify(input)}));`;
		execFile(
			process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", script],
			(error, stdout) =>
				resolve({
					stdout,
					code: typeof error?.code === "number" ? error.code : 0,
				}),
		);
	});

// WindowsではPowerShellかGit Bashが実行するため、どのshellでも同じ意味になるcommandを使う。
const ECHO_STDIN_THEN_EXIT_4 =
	"node -e 'process.stdin.pipe(process.stdout)'; exit 4";

describe("the user's status line command", () => {
	// WindowsのCIでは、PowerShellの最初の起動がvitestの既定の5秒を超えうる。
	it("gets the input on stdin and its output and exit code pass through", {
		timeout: 30_000,
	}, async () => {
		const { stdout, code } = await runIn(ECHO_STDIN_THEN_EXIT_4, "in\n");
		// PowerShellは改行をCRLFにする。
		expect({ stdout: stdout.trim(), code }).toEqual({ stdout: "in", code: 4 });
	});
});
