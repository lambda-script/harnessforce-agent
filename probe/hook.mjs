import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	acquireLock,
	findAgentProcess,
	health,
	log,
	paths,
	readConfig,
	sleep,
	spawnForwarder,
} from "./lib/common.mjs";

// 試作のCodexのhook。sessionごとに送るかを記録し、launchModeが`hook`（Windows）なら転送口の健全性を確かめて起動する。
// stdoutには何も書かない。

const startedAt = Date.now();
const [stateDir, event] = process.argv.slice(2);
const p = paths(stateDir);
const config = readConfig(stateDir);
const say = (message) =>
	log(stateDir, `hook:${event}`, `${message} (+${Date.now() - startedAt} ms)`);

const readStdin = async () => {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
};
const real = (path) => {
	try {
		return realpathSync(path).toLowerCase();
	} catch {
		return path.toLowerCase();
	}
};

async function ensureForwarder() {
	if (config.launchMode !== "hook" || existsSync(join(stateDir, "no-hook-spawn")))
		return;
	if ((await health(stateDir, undefined)).kind !== "absent") return;
	const release = await acquireLock(stateDir, 3_000);
	if (!release) return say("could not take the lock");
	try {
		if ((await health(stateDir, undefined)).kind !== "absent") return;
		say(`started the forwarder ${await spawnForwarder(stateDir, `hook:${event}`)}`);
	} finally {
		release();
	}
}

await ensureForwarder();
let input = {};
try {
	input = JSON.parse(await readStdin());
} catch {}
say(`session ${input.session_id} cwd ${input.cwd}`);
if (
	(event === "SessionStart" || event === "UserPromptSubmit") &&
	typeof input.session_id === "string"
) {
	mkdirSync(p.sessions, { recursive: true });
	const file = join(p.sessions, `${input.session_id}.json`);
	if (!existsSync(file)) {
		const agent = await findAgentProcess();
		const isAllowed = real(input.cwd ?? "").startsWith(real(config.allowedRoot));
		writeFileSync(
			file,
			JSON.stringify({
				decision: isAllowed ? "send" : "not_assigned",
				cwd: input.cwd,
				agent,
				recordedBy: event,
			}),
		);
		say(`recorded ${isAllowed ? "send" : "not_assigned"}; agent ${agent.pid} via ${agent.chain.join(" <- ")}`);
	}
}
const sleepFile = join(stateDir, "hook-sleep-ms");
if (event === "SessionStart" && existsSync(sleepFile)) {
	const ms = Number(readFileSync(sleepFile, "utf8"));
	rmSync(sleepFile);
	say(`sleeping ${ms} ms to run into the timeout`);
	await sleep(ms);
}
