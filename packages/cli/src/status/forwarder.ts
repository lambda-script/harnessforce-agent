import { readFile } from "node:fs/promises";
import type { Env } from "@harnessforce/agent-core/types";
import { readDeviceSettings } from "../config/device-settings.js";
import { forwardEligibility } from "../forward/config.js";
import { checkHealth, type Health } from "../forward/health.js";
import { REASONS } from "../forward/helper.js";
import { forwardPaths, readClientMaterial } from "../forward/store.js";
import {
	CODEX_HELPER_ARGS,
	codexConfigPath,
	HELPER_REFRESH_INTERVAL_MS,
	parseCodexConfig,
	readCodexConfig,
} from "../shared/codex-config.js";

// client-collection-control.md「端末で何が出るかの表示」: `harnessforce status`が、Codexの転送口の状態を1行で示す。
// 転送口を使わない端末（Codexを選んでいない、loginしていない）では何も示さない。

export type ForwarderLineDeps = {
	homeDir: string;
	platform: NodeJS.Platform;
	env: Env;
};

// 経路のうち、hookのevent名以外のもの。
const NAMED_ROUTES = new Set(["helper", "login", "manual"]);

const routeOf = (startedBy: string) =>
	NAMED_ROUTES.has(startedBy) ? startedBy : `${startedBy} hook`;

const processCount = (count: number) =>
	`${count} Codex ${count === 1 ? "process" : "processes"}`;

/**
 * `forward.log`の最後の失敗の理由。最後に受け始めた、または終了した後に失敗が無ければundefined。
 * 1行は`<時刻> <書いた側>[<pid>] <本文>`で、失敗の本文は`failed: <理由>`である（forward/log.ts）。
 */
async function lastFailure(homeDir: string): Promise<string | undefined> {
	const text = await readFile(forwardPaths(homeDir).log, "utf8").catch(
		() => "",
	);
	const failures: { writer: string; reason: string }[] = [];
	for (const line of text.split("\n").reverse()) {
		if (line.includes("] listening on ") || line.includes("] exiting: ")) break;
		const failed = line.indexOf("] failed: ");
		if (failed < 0) continue;
		const writer = line.slice(line.indexOf(" ") + 1, line.indexOf("["));
		failures.push({ writer, reason: line.slice(failed + "] failed: ".length) });
	}
	const [latest] = failures;
	// 最後の理由がhelperの「5秒で受け始めない」なら、その前に転送口が書いた原因を示す。前者は後者の結果にすぎない。
	if (latest?.reason === REASONS.slow)
		return (failures.find((f) => f.writer === "forward") ?? latest).reason;
	return latest?.reason;
}

function stateText(
	health: Health,
	port: number,
	platform: NodeJS.Platform,
	reason: string | undefined,
): string {
	switch (health.kind) {
		case "ok": {
			const running = `Codex forwarder: running on 127.0.0.1:${port} (started by ${routeOf(health.startedBy)})`;
			// 接続元の数を示すのはLinuxとmacOSだけである（client-collection-control.md「端末で何が出るかの表示」）。
			return platform === "win32"
				? running
				: `${running}, ${processCount(health.sources)}`;
		}
		case "absent":
			if (reason) return `Codex forwarder: not running (${reason})`;
			return platform === "win32"
				? "Codex forwarder: not running. It starts with the next Codex hook"
				: "Codex forwarder: not running. It starts with the next Codex session";
		case "refused":
			return "Codex forwarder: running, but it refused the token of this device. Run `harnessforce login` again";
		case "untrusted":
			return `Codex forwarder: not running (port ${port} is used by another process). Run \`harnessforce login\` again to choose another port`;
	}
}

// Harnessforceのhelperを持つ`[otel]`で、間隔がloginの書く値と違えば、その間隔。読めなければundefined。
async function refreshIntervalNote(
	deps: ForwarderLineDeps,
): Promise<string | undefined> {
	try {
		const config = parseCodexConfig(
			await readCodexConfig(codexConfigPath(deps.env, deps.homeDir)),
		);
		const otel = config.otel as Record<string, unknown> | undefined;
		const helper = otel?.headers_helper;
		if (typeof helper !== "string" || !helper.endsWith(CODEX_HELPER_ARGS))
			return undefined;
		const interval = otel?.headers_helper_refresh_interval_ms;
		if (interval === HELPER_REFRESH_INTERVAL_MS) return undefined;
		return typeof interval === "number"
			? `Codex checks it every ${interval} ms`
			: "Codex checks it at Codex's default interval, not every minute";
	} catch {
		return undefined;
	}
}

export async function forwarderLine(
	deps: ForwarderLineDeps,
): Promise<string | undefined> {
	const eligibility = forwardEligibility(
		await readDeviceSettings(deps.homeDir),
	);
	if (eligibility.kind === "off") return undefined;
	const material = await readClientMaterial(deps.homeDir);
	if (!material)
		return "Codex forwarder: not set up. Run `harnessforce login` again";
	const health = await checkHealth({
		port: eligibility.port,
		caCert: material.caCert,
		token: material.token,
		agentProcess: undefined,
	});
	const reason =
		health.kind === "absent" ? await lastFailure(deps.homeDir) : undefined;
	const state = stateText(health, eligibility.port, deps.platform, reason);
	const interval = await refreshIntervalNote(deps);
	return interval ? `${state}. ${interval}` : state;
}
