import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HEALTH_PATH } from "../../src/forward/health.js";
import { forwardPaths, prepareMaterial } from "../../src/forward/store.js";
import { forwarderLine } from "../../src/status/forwarder.js";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((s) => new Promise((done) => s.close(done))),
	);
	for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function makeDir(): string {
	const dir = mkdtempSync(
		join(process.env.TMPDIR ?? process.cwd(), "hf-status-fwd-"),
	);
	roots.push(dir);
	return dir;
}

function makeHome(config: Record<string, unknown>): string {
	const home = makeDir();
	mkdirSync(join(home, ".harnessforce"));
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		JSON.stringify(config),
	);
	return home;
}

const codexOn = {
	ingest_endpoint: "https://ingest.example.test",
	agents: ["codex"],
	forward_port: 14999,
};

const os = { platform: process.platform, env: process.env };
const linux = (homeDir: string) => ({
	homeDir,
	platform: "linux" as const,
	env: {},
});

async function setUp(home: string): Promise<void> {
	await prepareMaterial(home, os, Date.now());
}

// 転送口の代わりに、同じ置き場所の証明書で健全性の確かめに答える受け口。
async function serveHealth(
	certHome: string,
	body: Record<string, unknown>,
): Promise<number> {
	const paths = forwardPaths(certHome);
	const server = createServer(
		{
			cert: readFileSync(paths.serverCert),
			key: readFileSync(paths.serverKey),
		},
		(request, response) => {
			if (request.url !== HEALTH_PATH) {
				response.writeHead(404).end();
				return;
			}
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify(body));
		},
	);
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return (server.address() as AddressInfo).port;
}

function writeLog(home: string, lines: string[]): void {
	appendFileSync(forwardPaths(home).log, `${lines.join("\n")}\n`);
}

describe("the forwarder line of harnessforce status", () => {
	it("shows nothing on a device that does not use Codex", async () => {
		const home = makeHome({ ...codexOn, agents: ["claude-code"] });
		expect(await forwarderLine(linux(home))).toBeUndefined();
	});

	it("tells to log in again when the CA and the token are missing", async () => {
		const home = makeHome(codexOn);
		expect(await forwarderLine(linux(home))).toContain("harnessforce login");
	});

	it("says the forwarder starts with the next Codex session when nothing listens and no reason was logged", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running. It starts with the next Codex session",
		);
		expect(await forwarderLine({ ...linux(home), platform: "win32" })).toBe(
			"Codex forwarder: not running. It starts with the next Codex hook",
		);
	});

	it("shows the last reason in forward.log when the forwarder is not running", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		writeLog(home, [
			"2026-12-09T10:11:04.559Z forward[173] listening on 127.0.0.1:14999, started by helper",
			"2026-12-09T10:11:06.793Z forward[203] failed: port 14999 is used by another process",
		]);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running (port 14999 is used by another process)",
		);
	});

	it("shows the cause the forwarder logged rather than the helper's timeout that followed it", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		writeLog(home, [
			"2026-12-09T10:14:35.616Z forward[495] failed: port 14999 is used by another process",
			"2026-12-09T10:14:39.724Z helper[483] failed: the forwarder did not start listening within 5 seconds",
		]);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running (port 14999 is used by another process)",
		);
	});

	it("shows a later failure of the helper that is not its timeout, not the earlier cause of the forwarder", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		writeLog(home, [
			"2026-12-09T10:14:35.616Z forward[495] failed: port 14999 is used by another process",
			"2026-12-09T10:20:01.000Z helper[600] failed: the forwarder could not be started",
		]);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running (the forwarder could not be started)",
		);
	});

	it("reads the reason a hook wrote, whose writer has a space in its name", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		writeLog(home, [
			"2026-12-09T10:20:01.000Z hook SessionStart[600] failed: forward.lock could not be taken",
		]);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running (forward.lock could not be taken)",
		);
	});

	it("does not show a reason logged while the forwarder ran, after it exited", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		writeLog(home, [
			"2026-12-09T10:12:04.559Z forward[173] listening on 127.0.0.1:14999, started by helper",
			"2026-12-09T10:12:30.000Z helper[180] failed: forward.lock could not be taken",
			"2026-12-09T10:20:00.000Z forward[173] exiting: idle",
		]);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running. It starts with the next Codex session",
		);
	});

	it("does not show a reason logged before the forwarder last started", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		writeLog(home, [
			"2026-12-09T10:11:06.793Z helper[203] failed: the forwarder could not be started",
			"2026-12-09T10:12:04.559Z forward[173] listening on 127.0.0.1:14999, started by helper",
		]);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running. It starts with the next Codex session",
		);
	});

	it("shows how the running forwarder was started and, outside Windows, how many Codex processes it serves", async () => {
		const home = makeDir();
		await setUp(home);
		const port = await serveHealth(home, { started_by: "helper", sources: 2 });
		const config = { ...codexOn, forward_port: port };
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify(config),
		);
		expect(await forwarderLine(linux(home))).toBe(
			`Codex forwarder: running on 127.0.0.1:${port} (started by helper), 2 Codex processes`,
		);
	});

	it("counts one Codex process in the singular", async () => {
		const home = makeDir();
		await setUp(home);
		const port = await serveHealth(home, { started_by: "login", sources: 1 });
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify({ ...codexOn, forward_port: port }),
		);
		expect(await forwarderLine(linux(home))).toBe(
			`Codex forwarder: running on 127.0.0.1:${port} (started by login), 1 Codex process`,
		);
	});

	it("names the hook event that started the forwarder on Windows, without a count", async () => {
		const home = makeDir();
		await setUp(home);
		const port = await serveHealth(home, {
			started_by: "SessionStart",
			sources: 0,
		});
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify({ ...codexOn, forward_port: port }),
		);
		expect(await forwarderLine({ ...linux(home), platform: "win32" })).toBe(
			`Codex forwarder: running on 127.0.0.1:${port} (started by SessionStart hook)`,
		);
	});

	it("says the port is used by another process when the answer is not signed by this device's CA", async () => {
		const home = makeDir();
		await setUp(home);
		const other = makeDir();
		await setUp(other);
		const port = await serveHealth(other, { started_by: "helper", sources: 1 });
		mkdirSync(join(home, ".harnessforce"), { recursive: true });
		writeFileSync(
			join(home, ".harnessforce", "config.json"),
			JSON.stringify({ ...codexOn, forward_port: port }),
		);
		expect(await forwarderLine(linux(home))).toBe(
			`Codex forwarder: not running (port ${port} is used by another process). Run \`harnessforce login\` again to choose another port`,
		);
	});

	it.each([
		[
			"headers_helper_refresh_interval_ms = 300000\n",
			". Codex checks it every 300000 ms",
		],
		["", ". Codex checks it at Codex's default interval, not every minute"],
		["headers_helper_refresh_interval_ms = 60000\n", ""],
	])(
		"shows the helper interval when it is not the one login writes (%j)",
		async (interval, note) => {
			const home = makeHome(codexOn);
			await setUp(home);
			mkdirSync(join(home, ".codex"));
			writeFileSync(
				join(home, ".codex", "config.toml"),
				`[otel]\nheaders_helper = "/bin/harnessforce otel-headers --local"\n${interval}`,
			);
			expect(await forwarderLine(linux(home))).toBe(
				`Codex forwarder: not running. It starts with the next Codex session${note}`,
			);
		},
	);

	it("does not show the interval of a helper that is not Harnessforce's", async () => {
		const home = makeHome(codexOn);
		await setUp(home);
		mkdirSync(join(home, ".codex"));
		writeFileSync(
			join(home, ".codex", "config.toml"),
			'[otel]\nheaders_helper = "/usr/local/bin/other-helper"\n',
		);
		expect(await forwarderLine(linux(home))).toBe(
			"Codex forwarder: not running. It starts with the next Codex session",
		);
	});
});
