"use strict";
// PROTOTYPE: Codex の plugin の hook から `harnessforce hook <subcommand>` を起動する。
// Claude Code の plugin の hook と同じく、CLI が無い間は何もせずに終わり、session を止めない。
const { spawn } = require("node:child_process");
const child = spawn("harnessforce", ["hook", ...process.argv.slice(2)], {
	stdio: "inherit",
	shell: process.platform === "win32",
});
child.on("error", () => process.exit(0));
child.on("exit", (code) => process.exit(code ?? 0));
