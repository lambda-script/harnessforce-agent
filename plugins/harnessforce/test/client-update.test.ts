import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import {
	type Harness,
	harness,
	PLUGIN_VERSION,
	pluginData,
	REPO,
	sessionContext,
} from "./support.js";

// client-updates.md「clientの扱い」のClaude Codeのpluginの側。

const NOW = new Date("2026-09-26T00:00:00Z");
const PLUGIN_UNSUPPORTED =
	"This Harnessforce plugin version is no longer supported, so nothing is being sent to Harnessforce. Update it: `claude plugin update harnessforce@harnessforce-agent`";
const CLI_UNSUPPORTED =
	"This Harnessforce CLI version is no longer supported, so nothing is being sent to Harnessforce. Update the npm package `@harnessforce/cli` to its latest version";
const PLUGIN_OUTDATED =
	"Harnessforce plugin 9.9.9 is available. Update it: `claude plugin update harnessforce@harnessforce-agent`";
const USER_ENV = {
	HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
	HARNESSFORCE_WORKSPACE_ID: "ws1",
};

function withState(dir: string, state: Record<string, unknown>) {
	writeFileSync(
		join(dir, "update-status.json"),
		JSON.stringify({ version: PLUGIN_VERSION, ...state }),
	);
	return dir;
}
const readState = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "update-status.json"), "utf8"));

const run = (event: string, h: Harness, input: Record<string, unknown> = {}) =>
	runHook(
		event,
		JSON.stringify({
			session_id: "s-1",
			cwd: REPO.cwd,
			source: "startup",
			prompt_id: "p-1",
			...input,
		}),
		h.deps,
	);
const messageOf = (h: Harness) =>
	(JSON.parse(h.out()) as { systemMessage?: string }).systemMessage;

describe("plugin requests", () => {
	it("declare the plugin version and save the update status", async () => {
		const data = pluginData();
		const h = harness({
			env: { CLAUDE_PLUGIN_DATA: data },
			updateHeader: 'status=outdated, latest="9.9.9"',
		});
		await run("session-start", h);
		expect(h.requests.length).toBeGreaterThan(0);
		for (const request of h.requests)
			expect(
				(request.init.headers as Record<string, string>)["user-agent"],
			).toBe(`harnessforce-claude-code-plugin/${PLUGIN_VERSION}`);
		expect(readState(data)).toMatchObject({
			status: "outdated",
			latest: "9.9.9",
		});
		expect(messageOf(h)).toBe(PLUGIN_OUTDATED);
	});

	it("do not show outdated while Claude Code updates the plugin, or twice a day", async () => {
		const updating = harness({
			env: { CLAUDE_PLUGIN_DATA: pluginData() },
			updateHeader: 'status=outdated, latest="9.9.9"',
			pluginAutoUpdate: true,
		});
		await run("session-start", updating);
		expect(messageOf(updating)).toBeUndefined();

		const data = pluginData();
		const first = harness({
			env: { CLAUDE_PLUGIN_DATA: data },
			updateHeader: 'status=outdated, latest="9.9.9"',
		});
		await run("session-start", first);
		const second = harness({
			env: { CLAUDE_PLUGIN_DATA: data },
			updateHeader: 'status=outdated, latest="9.9.9"',
		});
		await run("session-start", second);
		expect(messageOf(first)).toBe(PLUGIN_OUTDATED);
		expect(messageOf(second)).toBeUndefined();
	});
});

describe("the order of the session start line", () => {
	// client-updates.md「更新の手順」: 固定した端末は、`harnessforce login --plugin-version`で別の版へ移る。
	it("names harnessforce login --plugin-version on a pinned machine", async () => {
		const outdated = harness({
			env: { CLAUDE_PLUGIN_DATA: pluginData() },
			updateHeader: 'status=outdated, latest="9.9.9"',
			pluginPinned: true,
		});
		await run("session-start", outdated);
		expect(messageOf(outdated)).toBe(
			"Harnessforce plugin 9.9.9 is available. Update it: `harnessforce login --plugin-version 9.9.9`",
		);

		const stopped = harness({
			env: {
				CLAUDE_PLUGIN_DATA: withState(pluginData(), {
					status: "unsupported",
					reason: "security",
					receivedAt: NOW.toISOString(),
				}),
			},
			pluginPinned: true,
		});
		await run("session-start", stopped);
		expect(messageOf(stopped)).toBe(
			"This Harnessforce plugin version is no longer supported, so nothing is being sent to Harnessforce. Update it: `harnessforce login --plugin-version <version>`",
		);
	});

	it("shows a revoked key before the update line", async () => {
		const h = harness({
			env: { CLAUDE_PLUGIN_DATA: pluginData() },
			status: 401,
			updateHeader: "status=unsupported, reason=security",
		});
		await run("session-start", h);
		expect(messageOf(h)).toBe(
			"The Workspace's ingest key has been revoked. Contact a Workspace administrator",
		);
	});

	it("shows a sending warning before a newer version", async () => {
		const data = pluginData();
		const h = harness({
			env: { CLAUDE_PLUGIN_DATA: data },
			status: 500,
			updateHeader: 'status=outdated, latest="9.9.9"',
		});
		await run("session-start", h);
		expect(messageOf(h)).toBe(
			"Harnessforce session registration failed. Check your network connection",
		);
		expect(readState(data).outdatedShownAt).toBeUndefined();
	});
});

describe("while the plugin version is unsupported", () => {
	const unsupported = (receivedAt = NOW.toISOString()) => ({
		status: "unsupported",
		reason: "security",
		receivedAt,
	});

	it("SessionStart sends nothing and shows the update line with the session context", async () => {
		const h = harness({
			env: { CLAUDE_PLUGIN_DATA: withState(pluginData(), unsupported()) },
		});
		await run("session-start", h);
		expect(h.requests).toEqual([]);
		expect(JSON.parse(h.out())).toEqual(
			sessionContext({ systemMessage: PLUGIN_UNSUPPORTED }),
		);
	});

	it("UserPromptSubmit sends nothing even with a saved registration", async () => {
		const data = pluginData();
		const pad = tempDir("hf-pad-");
		const started = harness({ env: { CLAUDE_PLUGIN_DATA: data } });
		await run("session-start", started, { scratchpad_dir: pad });
		expect(
			started.requests.some((request) => request.url.endsWith("/v1/sessions")),
		).toBe(true);
		withState(data, unsupported());
		const h = harness({ env: { CLAUDE_PLUGIN_DATA: data } });
		await run("user-prompt-submit", h, { scratchpad_dir: pad });
		expect(h.requests).toEqual([]);
	});

	it("SessionEnd sends nothing for a session that would otherwise send its usage", async () => {
		const data = pluginData();
		await run("session-start", harness({ env: { CLAUDE_PLUGIN_DATA: data } }));
		const sending = harness({ env: { CLAUDE_PLUGIN_DATA: data } });
		await run("session-end", sending);
		expect(
			sending.requests.some((r) => r.url.endsWith("/v1/session-usage")),
		).toBe(true);

		const blockedData = pluginData();
		await run(
			"session-start",
			harness({ env: { CLAUDE_PLUGIN_DATA: blockedData } }),
		);
		withState(blockedData, unsupported());
		const blocked = harness({ env: { CLAUDE_PLUGIN_DATA: blockedData } });
		await run("session-end", blocked);
		expect(blocked.requests).toEqual([]);
	});

	it("rechecks without credentials after 24 hours and sends again when current", async () => {
		const data = withState(pluginData(), unsupported("2026-09-24T00:00:00Z"));
		const h = harness({
			env: { CLAUDE_PLUGIN_DATA: data },
			updateHeader: "status=current",
		});
		await run("session-start", h);
		const [check] = h.requests;
		expect(check?.url).toBe("https://ingest.example.test/v1/client-status");
		expect(check?.init.method).toBe("GET");
		expect(
			(check?.init.headers as Record<string, string> | undefined)
				?.authorization,
		).toBeUndefined();
		expect(readState(data).status).toBe("current");
		expect(
			h.requests.some((request) => request.url.endsWith("/v1/sessions")),
		).toBe(true);
	});
});

describe("while the CLI version is unsupported", () => {
	it("shows the CLI update line instead of the key warnings", async () => {
		const h = harness({
			managed: null,
			env: { ...USER_ENV, CLAUDE_PLUGIN_DATA: pluginData() },
			userKey: { kind: "cliUnsupported" },
		});
		await run("session-start", h);
		expect(messageOf(h)).toBe(CLI_UNSUPPORTED);
		expect(h.requests).toEqual([]);
	});

	it("rechecks the CLI status with the CLI version after 24 hours", async () => {
		const home = tempDir("hf-home-");
		mkdirSync(join(home, ".harnessforce"));
		writeFileSync(
			join(home, ".harnessforce", "update-status.json"),
			JSON.stringify({
				version: "0.1.5",
				status: "unsupported",
				reason: "security",
				receivedAt: "2026-09-24T00:00:00Z",
			}),
		);
		const h = harness({
			managed: null,
			homeDir: home,
			env: USER_ENV,
			userKey: { kind: "cliUnsupported" },
			updateHeader: "status=current",
		});
		await run("session-start", h);
		const [check] = h.requests;
		expect(check?.url).toBe("https://ingest.example.test/v1/client-status");
		expect(
			(check?.init.headers as Record<string, string> | undefined)?.[
				"user-agent"
			],
		).toBe("harnessforce-cli/0.1.5");
		expect(
			JSON.parse(
				readFileSync(join(home, ".harnessforce", "update-status.json"), "utf8"),
			).status,
		).toBe("current");
	});
});

// client-updates.md「pluginが必要とするCLIの版」、correlation.md「hookの警告」の順。
describe("when the CLI is older than the plugin needs", () => {
	const CLI_TOO_OLD =
		"Harnessforce plugin needs CLI 0.7.0 or later, but CLI 0.3.0 is installed. Update the npm package `@harnessforce/cli` to its latest version";

	it("shows the line at every start, even with NO_UPDATE_NOTIFIER and CI, and keeps sending", async () => {
		// 2回の起動で同じdata directoryを使い、1回目の表示が2回目を抑えないことを確かめる。
		const data = pluginData();
		for (let start = 0; start < 2; start += 1) {
			const h = harness({
				env: { CLAUDE_PLUGIN_DATA: data, NO_UPDATE_NOTIFIER: "1", CI: "1" },
				updateHeader: 'status=outdated, latest="9.9.9"',
				cliVersion: "0.3.0\n",
			});
			await run("session-start", h);
			expect(messageOf(h)).toBe(CLI_TOO_OLD);
			expect(
				h.requests.some((request) => request.url.endsWith("/v1/sessions")),
			).toBe(true);
		}
	});

	it("shows nothing for the version the plugin needs or an unreadable one", async () => {
		for (const cliVersion of [
			"0.7.0\n",
			"1.2.3\n",
			"0.3.0-beta\n",
			undefined,
		]) {
			const h = harness({ ...(cliVersion ? { cliVersion } : {}) });
			await run("session-start", h);
			expect(messageOf(h)).toBeUndefined();
		}
	});

	it("checks only on the sources that register, and not in a build given a destination", async () => {
		for (const source of ["resume", "compact"]) {
			const h = harness({ cliVersion: "0.3.0\n" });
			await run("session-start", h, { source });
			expect(h.cliVersionReads()).toBe(0);
			expect(messageOf(h)).toBeUndefined();
		}
		const dev = harness({ cliVersion: "0.3.0\n", dev: true });
		await run("session-start", dev);
		expect(dev.cliVersionReads()).toBe(0);
		expect(messageOf(dev)).toBeUndefined();
	});

	it("checks with the organization's key, where otel-headers does not start", async () => {
		const h = harness({ cliVersion: "0.3.0\n" });
		await run("session-start", h);
		expect(h.userKeyReads()).toBe(0);
		expect(messageOf(h)).toBe(CLI_TOO_OLD);
	});

	it("comes after a failed registration and an unsupported CLI or plugin", async () => {
		const failed = harness({ status: 500, cliVersion: "0.3.0\n" });
		await run("session-start", failed);
		expect(messageOf(failed)).toBe(
			"Harnessforce session registration failed. Check your network connection",
		);

		const unsupported = harness({
			managed: null,
			env: USER_ENV,
			userKey: { kind: "cliUnsupported" },
			cliVersion: "0.3.0\n",
		});
		await run("session-start", unsupported);
		expect(messageOf(unsupported)).toBe(CLI_UNSUPPORTED);

		const plugin = harness({
			env: {
				CLAUDE_PLUGIN_DATA: withState(pluginData(), {
					status: "unsupported",
					reason: "security",
					receivedAt: NOW.toISOString(),
				}),
			},
			cliVersion: "0.3.0\n",
		});
		await run("session-start", plugin);
		expect(messageOf(plugin)).toBe(PLUGIN_UNSUPPORTED);
	});

	it("comes before a plugin deadline and a newer plugin", async () => {
		for (const updateHeader of [
			'status=outdated, latest="9.9.9"',
			"status=deprecated, reason=compatibility, deadline=@1798761600",
		]) {
			const data = pluginData();
			const h = harness({
				env: { CLAUDE_PLUGIN_DATA: data },
				updateHeader,
				cliVersion: "0.3.0\n",
			});
			await run("session-start", h);
			expect(messageOf(h)).toBe(CLI_TOO_OLD);
			expect(readState(data).outdatedShownAt).toBeUndefined();
		}
	});
});

// 修正前のNode.jsは、更新の案内の1行を示す。動作は止めず、登録は送る。
describe("when the Node.js running the hook is unpatched", () => {
	const NODE_LINE =
		"Node.js 26.15.0 has unfixed security issues. Update Node.js to 26.15.1 or later";

	it("shows the version to update to and keeps sending", async () => {
		const h = harness({ nodeVersion: "26.15.0" });
		await run("session-start", h);
		expect(messageOf(h)).toBe(NODE_LINE);
		expect(
			h.requests.some((request) => request.url.endsWith("/v1/sessions")),
		).toBe(true);
	});

	it("shows nothing on a patched version", async () => {
		const h = harness({ nodeVersion: "26.15.1" });
		await run("session-start", h);
		expect(messageOf(h)).toBeUndefined();
	});

	it("shows nothing on the sources that do not register", async () => {
		const h = harness({ nodeVersion: "26.15.0" });
		await run("session-start", h, { source: "resume" });
		expect(messageOf(h)).toBeUndefined();
	});

	it("comes after the CLI-too-old line and before a newer plugin", async () => {
		const old = harness({ nodeVersion: "26.15.0", cliVersion: "0.3.0\n" });
		await run("session-start", old);
		expect(messageOf(old)).toContain("needs CLI");

		const data = pluginData();
		const newer = harness({
			nodeVersion: "26.15.0",
			env: { CLAUDE_PLUGIN_DATA: data },
			updateHeader: 'status=outdated, latest="9.9.9"',
		});
		await run("session-start", newer);
		expect(messageOf(newer)).toBe(NODE_LINE);
		expect(readState(data).outdatedShownAt).toBeUndefined();
	});
});
