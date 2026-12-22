import { spawn } from "node:child_process";
import {
	commandLineFor,
	findCommand,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";
import type { RunRulesAgent } from "./agents.js";

// agentの応答を待つ上限。hookの外で動くため、sessionは待たせない。
const AGENT_TIMEOUT_MS = 10 * 60 * 1000;
const OUTPUT_LIMIT_BYTES = 4 * 1024 * 1024;

export const createRulesAgentRunner =
	(platform: NodeJS.Platform, env: Env, processCwd: string): RunRulesAgent =>
	async (request) => {
		const context = {
			platform,
			env,
			// repositoryに置かれた同じ名前の実行fileは起動しない。
			bases: [processCwd],
		};
		const file = await findCommand(request.agent, context);
		const command =
			file === undefined
				? undefined
				: await commandLineFor(file, request.args, context);
		if (!command) return undefined;
		return new Promise((resolve) => {
			const child = spawn(command.file, command.args, {
				cwd: request.cwd,
				env: { ...env, ...request.env },
				stdio: ["pipe", "pipe", "ignore"],
				windowsHide: true,
				windowsVerbatimArguments: command.verbatim,
				timeout: AGENT_TIMEOUT_MS,
				killSignal: "SIGKILL",
			});
			const chunks: Buffer[] = [];
			let size = 0;
			child.stdout.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size <= OUTPUT_LIMIT_BYTES) chunks.push(chunk);
				else child.kill("SIGKILL");
			});
			child.stdin.on("error", () => {});
			child.once("error", () => resolve(undefined));
			child.once("close", (code, signal) =>
				resolve({
					ok: code === 0,
					stdout: Buffer.concat(chunks).toString("utf8"),
					timedOut: signal === "SIGKILL",
				}),
			);
			child.stdin.end(request.input);
		});
	};
