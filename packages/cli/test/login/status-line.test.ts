import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { mergeDeviceConfig } from "../support/allow.js";
import { fakeKeychain, runCli } from "../support/cli.js";
import {
	fakeBrowser,
	makeHome,
	runLogin,
	startCredentialsServer,
} from "./harness.js";

vi.mock("../../src/forward/store.js", async (importOriginal) =>
	(await import("../support/host-store.js")).hostStore(importOriginal),
);

// catch-layers.md「Weekly limit」: Claude Codeの消費率を読むため、loginはstatusLineを包む。

const HUD = { type: "command", command: "node ~/hud.js", padding: 0 };
const OTHER = { type: "command", command: "other-hud" };
const WRAPPED = { type: "command", command: "harnessforce status-line" };
const REPLACED = /usage limits: not collected, because something else replaced/;

function device(settings?: object) {
	const home = makeHome(
		settings === undefined ? undefined : JSON.stringify(settings),
	);
	mergeDeviceConfig(home.home, {
		preset: "metadata",
		agents: ["claude_code"],
		send_content: false,
		mcp: false,
	});
	const statusLine = () => JSON.parse(home.read() ?? "{}").statusLine;
	const recordPath = join(home.home, ".harnessforce", "status-line.json");
	const recorded = () => {
		try {
			return Object.values(JSON.parse(readFileSync(recordPath, "utf8")))[0];
		} catch {
			return undefined;
		}
	};
	const replace = (next: object) => {
		mkdirSync(join(home.home, ".claude"), { recursive: true });
		writeFileSync(
			join(home.home, ".claude", "settings.json"),
			JSON.stringify({ ...JSON.parse(home.read() ?? "{}"), statusLine: next }),
		);
	};
	return { ...home, statusLine, recorded, replace };
}

async function login(home: { home: string }, argv: string[] = []) {
	const server = await startCredentialsServer();
	return runLogin(argv, {
		homeDir: home.home,
		defaultUrl: server.base,
		keychain: fakeKeychain().keychain,
		openBrowser: fakeBrowser().open,
		selectsAgents: false,
	});
}

describe("harnessforce login and the Claude Code status line", () => {
	it("wraps the user's status line, keeping its other keys, and does it once", async () => {
		const home = device({ statusLine: HUD });
		await login(home);
		await login(home);
		expect(home.statusLine()).toEqual({ ...HUD, ...WRAPPED });
		expect(home.recorded()).toEqual({ original: HUD });
	});

	it("leaves the status line alone on a machine that does not send the usage limits", async () => {
		const home = device({ statusLine: HUD });
		await login(home, ["--usage-limits", "off"]);
		expect(home.statusLine()).toEqual(HUD);
		expect(home.recorded()).toBeUndefined();
	});

	it("writes neither the status line nor the record with --dry-run", async () => {
		const home = device({ statusLine: HUD });
		await login(home, ["--dry-run"]);
		expect(home.statusLine()).toEqual(HUD);
		expect(home.recorded()).toBeUndefined();
	});

	it("leaves a status line that replaced the wrapped one and says the limits are not collected", async () => {
		const home = device({ statusLine: HUD });
		await login(home);
		home.replace(OTHER);
		const result = await login(home);
		expect(home.statusLine()).toEqual(OTHER);
		expect(home.recorded()).toEqual({ original: HUD });
		expect(result.out).toMatch(REPLACED);
	});

	it("wraps the replacing status line with --usage-limits on, keeping the earlier one", async () => {
		const home = device({ statusLine: HUD });
		await login(home);
		home.replace(OTHER);
		const result = await login(home, ["--usage-limits", "on"]);
		expect(home.statusLine()).toEqual(WRAPPED);
		expect(home.recorded()).toEqual({ original: OTHER, inner: HUD });
		expect(result.out).not.toMatch(REPLACED);
	});

	it.each([
		["the user's status line", { statusLine: HUD }, HUD],
		["no status line", {}, undefined],
	])("puts back %s at logout", async (_name, settings, expected) => {
		const home = device(settings);
		await login(home);
		const keychain = fakeKeychain().keychain;
		const result = await runCli(["logout"], {
			homeDir: home.home,
			keychain,
			fetch: async () => new Response(null, { status: 204 }),
		});
		expect(result.code).toBe(0);
		expect(home.statusLine()).toEqual(expected);
		expect(home.recorded()).toBeUndefined();
	});
});
