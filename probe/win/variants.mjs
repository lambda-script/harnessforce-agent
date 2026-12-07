import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Windowsで、hookの子から、handleを受け継がせずに長く生きるprocessを起動する方法を比べる。
// 起動する側（hookの代わり）のstdoutのpipeが、起動された側が生きている間に閉じるかを見る。
const dir = mkdtempSync(join(process.env.RUNNER_TEMP ?? process.env.TEMP, "hfv-"));
const launcher = fileURLToPath(new URL("./launcher.mjs", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const log = join(dir, "log.txt");
for (const variant of [
	"direct",
	"ps-detached-start-process",
	"ps-detached-dotnet",
	"ps-waited-start-process",
	"ps-waited-dotnet",
	"cmd-start-b",
	"cmd-start-min",
	"cmd-waited-start-min",
]) {
	const beaconFile = join(dir, `${variant}.pid`);
	const started = Date.now();
	const child = spawn(process.execPath, [launcher, variant, beaconFile, log], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
	let closedAt;
	let exitedAt;
	child.on("exit", () => {
		exitedAt = Date.now() - started;
	});
	child.on("close", () => {
		closedAt = Date.now() - started;
	});
	let startedAt;
	for (let i = 0; i < 100; i += 1) {
		if (startedAt === undefined && existsSync(beaconFile)) startedAt = Date.now() - started;
		if (startedAt !== undefined && (closedAt !== undefined || i > 60)) break;
		await sleep(100);
	}
	const pid = startedAt === undefined ? undefined : Number(readFileSync(beaconFile, "utf8"));
	console.log(
		`VARIANT ${variant}: beacon ${startedAt === undefined ? "did not start" : `started after ${startedAt} ms (pid ${pid}, alive ${alive(pid)})`}; launcher exited after ${exitedAt} ms; its pipes ${closedAt === undefined ? "did NOT close while the beacon lived" : `closed after ${closedAt} ms`}`,
	);
	if (pid) try { process.kill(pid); } catch {}
}
console.log(existsSync(log) ? readFileSync(log, "utf8") : "no log");
