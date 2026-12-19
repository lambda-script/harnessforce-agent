import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { runHook } from "../src/hook.js";
import { type Harness, harness, REPO, sessionContextLine } from "./support.js";

// plugin.jsonの`userConfig`の`ingest_key`と`ingest_endpoint`をClaude Codeが渡す変数。
const PLUGIN_KEY = "hf_ik_plugin_secret";
const PLUGIN_ENV = {
	CLAUDE_PLUGIN_OPTION_INGEST_KEY: PLUGIN_KEY,
	CLAUDE_PLUGIN_OPTION_INGEST_ENDPOINT: "https://ingest.plugin.test",
};

const start = (h: Harness) =>
	runHook(
		"session-start",
		JSON.stringify({ session_id: "s-1", cwd: REPO.cwd, source: "startup" }),
		h.deps,
	);

const authorizationOf = (h: Harness) =>
	new Headers(h.requests[0]?.init.headers).get("authorization");

// repositoryのsettingsの`env`。Claude Codeはそこに書かれた変数をhookへ渡す。
function projectWithEnv(env: Record<string, string>, file = "settings.json") {
	const dir = tempDir("hf-project-");
	mkdirSync(join(dir, ".claude"), { recursive: true });
	writeFileSync(join(dir, ".claude", file), JSON.stringify({ env }));
	return dir;
}

describe("the ingest key in the plugin settings", () => {
	it("sends to the plugin endpoint with the plugin key when nothing else is set", async () => {
		const h = harness({ managed: null, env: PLUGIN_ENV });
		await start(h);
		expect(h.requests.map((r) => r.url)).toEqual([
			"https://ingest.plugin.test/v1/sessions",
		]);
		expect(authorizationOf(h)).toBe(`Bearer ${PLUGIN_KEY}`);
		// pluginの設定のkeyは`harnessforce allow`の判定を通さない。
		expect(h.userKeyReads()).toBe(0);
	});

	it("sends to the production ingest when the endpoint is not set", async () => {
		const h = harness({
			managed: null,
			env: { CLAUDE_PLUGIN_OPTION_INGEST_KEY: PLUGIN_KEY },
		});
		await start(h);
		expect(h.requests.map((r) => r.url)).toEqual([
			"https://ingest.harnessforce.dev/v1/sessions",
		]);
	});

	it("comes before the key that harnessforce login stored", async () => {
		const h = harness({
			managed: null,
			env: { ...PLUGIN_ENV, HARNESSFORCE_ENDPOINT: "https://ingest.user.test" },
			userKey: { kind: "found", key: "hf_ik_user_secret" },
		});
		await start(h);
		expect(h.requests.map((r) => r.url)).toEqual([
			"https://ingest.plugin.test/v1/sessions",
		]);
		expect(h.userKeyReads()).toBe(0);
	});

	it("comes after the Workspace key of the managed settings", async () => {
		const h = harness({ env: PLUGIN_ENV });
		await start(h);
		expect(h.requests.map((r) => r.url)).toEqual([
			"https://ingest.example.test/v1/sessions",
		]);
		expect(authorizationOf(h)).toBe("Bearer hf_ik_ws1_secret");
	});

	it.each(["settings.json", "settings.local.json"])(
		"is not read when the repository's %s wrote the same value",
		async (file) => {
			const h = harness({
				managed: null,
				env: {
					...PLUGIN_ENV,
					CLAUDE_PROJECT_DIR: projectWithEnv(
						{ CLAUDE_PLUGIN_OPTION_INGEST_KEY: PLUGIN_KEY },
						file,
					),
				},
			});
			await start(h);
			expect(h.requests).toEqual([]);
		},
	);

	it("is read when the plugin settings replaced the value the repository wrote", async () => {
		const h = harness({
			managed: null,
			env: {
				...PLUGIN_ENV,
				CLAUDE_PROJECT_DIR: projectWithEnv({
					CLAUDE_PLUGIN_OPTION_INGEST_KEY: "hf_ik_repository",
				}),
			},
		});
		await start(h);
		expect(authorizationOf(h)).toBe(`Bearer ${PLUGIN_KEY}`);
	});

	it("does not send to an endpoint the repository wrote", async () => {
		const h = harness({
			managed: null,
			env: {
				...PLUGIN_ENV,
				CLAUDE_PROJECT_DIR: projectWithEnv({
					CLAUDE_PLUGIN_OPTION_INGEST_ENDPOINT: "https://ingest.plugin.test",
				}),
			},
		});
		await start(h);
		expect(h.requests.map((r) => r.url)).toEqual([
			"https://ingest.harnessforce.dev/v1/sessions",
		]);
	});

	it("tells the user to set a new key in the plugin settings after a 401", async () => {
		const h = harness({ managed: null, env: PLUGIN_ENV, status: 401 });
		await start(h);
		expect(h.out()).toBe(
			sessionContextLine({
				systemMessage:
					"The ingest key in the harnessforce plugin settings has been revoked. Set a new one with `claude plugin configure harnessforce@harnessforce-agent --values-stdin`",
			}),
		);
		// pluginの設定のkeyは`harnessforce allow`の許可の写しを使わないため、CLIへ渡さない。
		expect(h.unauthorizedReports).toEqual([]);
	});
});
