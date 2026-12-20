import { spawn } from "node:child_process";

// keychainを読み書きするOSのcommand（correlation.md「keychainの読み書きの手段」）の1回の起動の結果。
// 秘密はinputとstdoutでだけ受け渡し、argvに載せない。argvは同じ端末の他のprocessから見えるためである。
export type CommandResult = { code: number; stdout: Buffer; stderr: string };

export type RunCommand = (
	file: string,
	args: readonly string[],
	options: {
		input?: string | Buffer;
		timeoutMs: number;
		env?: NodeJS.ProcessEnv;
	},
) => Promise<CommandResult>;

const OUTPUT_LIMIT_BYTES = 1024 * 1024;

// 起動に失敗した場合と、上限時間で止めた場合は例外にする。どちらも、その操作でkeychainの手段が使えなかったものとする。
export const runCommand: RunCommand = (file, args, options) =>
	new Promise((resolve, reject) => {
		const child = spawn(file, args, {
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			...(options.env ? { env: options.env } : {}),
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let size = 0;
		let isTimedOut = false;
		const timer = setTimeout(() => {
			isTimedOut = true;
			child.kill("SIGKILL");
		}, options.timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > OUTPUT_LIMIT_BYTES) child.kill("SIGKILL");
			else stdout.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			if (isTimedOut) return reject(new Error(`${file} timed out`));
			if (code === null) return reject(new Error(`${file} was killed`));
			resolve({
				code,
				stdout: Buffer.concat(stdout),
				stderr: Buffer.concat(stderr).toString("utf8"),
			});
		});
		child.stdin.on("error", () => {});
		child.stdin.end(options.input ?? "");
	});
