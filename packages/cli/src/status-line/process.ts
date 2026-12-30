import { spawn } from "node:child_process";

// Claude CodeはWindowsではGit Bash、無ければPowerShellでstatusLineを実行する。Git Bashから起動されたprocessはSHELLを持つ。
const shellOf = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv) =>
	platform === "win32" ? env.SHELL || "powershell.exe" : true;

export const createStatusLineRunner =
	(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) =>
	(
		command: string,
		input: Buffer,
		addedEnv: NodeJS.ProcessEnv = {},
	): Promise<number> =>
		new Promise((resolve) => {
			const child = spawn(command, {
				shell: shellOf(platform, env),
				env: { ...env, ...addedEnv },
				stdio: ["pipe", "inherit", "inherit"],
				windowsHide: true,
			});
			child.on("error", () => resolve(1));
			child.on("close", (code) => resolve(code ?? 1));
			// 入力を読まないcommandは、書き込む前に終わることがある。
			child.stdin.on("error", () => {});
			child.stdin.end(input);
		});
