import { existsSync, readFileSync, statSync } from "node:fs";
import {
	acquireLock,
	findAgentProcess,
	health,
	IS_WINDOWS,
	log,
	paths,
	readConfig,
	sleep,
	spawnForwarder,
	TOKEN_HEADER,
} from "./lib/common.mjs";

// 試作のheaders helper（`harnessforce otel-headers --local`）。全体の上限は8秒。
// launchModeが`helper`（LinuxとmacOS）なら転送口を起動し、`hook`（Windows）なら起動せずに応答を待つ。

const startedAt = Date.now();
const [stateDir] = process.argv.slice(2);
const p = paths(stateDir);
const { launchMode } = readConfig(stateDir);
const say = (message) =>
	log(stateDir, "helper", `${message} (+${Date.now() - startedAt} ms)`);
const succeed = () => {
	process.stdout.write(
		`${JSON.stringify({ [TOKEN_HEADER]: readFileSync(p.token, "utf8").trim() })}\n`,
	);
	process.exitCode = 0;
};
const fail = (reason) => {
	say(`failed: ${reason}`);
	process.exitCode = 1;
};

async function main() {
	if (!IS_WINDOWS)
		for (const path of [stateDir, p.token, p.caKey])
			if (statSync(path).mode & 0o077) return fail(`${path} is readable by others`);
	if (existsSync(`${stateDir}/always-token`)) return succeed();
	const agent = await findAgentProcess();
	say(`agent process: ${agent.pid} via ${agent.chain.join(" <- ")}`);
	if (launchMode === "hook") {
		for (;;) {
			const state = await health(stateDir, agent);
			if (state.kind === "ok") {
				say("the forwarder answered");
				return succeed();
			}
			if (state.kind !== "absent") return fail(`${state.kind} ${state.error ?? state.status}`);
			if (Date.now() - startedAt > 8_000 - 1_300) break;
			await sleep(200);
		}
		say("no answer within the limit; returning the token");
		return succeed();
	}
	const release = await acquireLock(stateDir);
	try {
		let state = await health(stateDir, agent);
		if (state.kind === "absent") {
			const pid = await spawnForwarder(stateDir, "helper");
			say(`started the forwarder ${pid}`);
			const until = Date.now() + 5_000;
			while (state.kind === "absent" && Date.now() < until) {
				await sleep(25);
				state = await health(stateDir, agent);
			}
		}
		if (state.kind !== "ok") return fail(`${state.kind} ${state.error ?? state.status}`);
		say("the forwarder answered");
		return succeed();
	} finally {
		release?.();
	}
}

await main();
