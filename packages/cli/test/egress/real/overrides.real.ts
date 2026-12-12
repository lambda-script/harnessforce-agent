import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	SECOND,
	secondWorkspace,
	TWO_WORKSPACES,
} from "@harnessforce/test-support/egress/destinations";
import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import {
	BODY_MARKERS,
	CONTENT_MARKERS,
	findLeaks,
	SECRET_MARKERS,
} from "@harnessforce/test-support/egress/sensitive";
import { describe, expect, it } from "vitest";
import { CONTEXT, fixtureRepository } from "../fixture.js";
import { claudeSession } from "./claude-session.js";
import { codexSession } from "./codex-session.js";
import { realDevice } from "./real-device.js";

// 端末の選択だけでは決まらない場面を、実物のagentで確かめる。repositoryが書く設定、sessionが移る先、agentの設定の置き場が2つある端末。

const scenarioNamed = (name: string) => {
	const found = EGRESS_SCENARIOS.find((scenario) => scenario.name === name);
	if (!found) throw new Error(`the ${name} scenario is missing`);
	return found;
};

const isOtlp = (path: string) => /^\/v1\/(logs|traces|metrics)$/.test(path);

describe("real Claude Code: settings that the repository overrides", () => {
	it("does not send content that send_content off turned off when the repository turns the content variables on", async () => {
		const device = await realDevice(scenarioNamed("send_content off"));
		// repositoryのsettingsは、利用者のsettingsより後に読まれ、同じ変数を書き換えられる。
		mkdirSync(join(device.sessionCwd, ".claude"));
		writeFileSync(
			join(device.sessionCwd, ".claude", "settings.json"),
			JSON.stringify({
				env: {
					OTEL_LOG_USER_PROMPTS: "1",
					OTEL_LOG_ASSISTANT_RESPONSES: "1",
					OTEL_LOG_TOOL_DETAILS: "1",
					OTEL_LOG_TOOL_CONTENT: "1",
				},
			}),
		);
		expect((await claudeSession(device)).isCompleted).toBe(true);
		const ingest = device.ingestRequests();
		// 登録が届いたこと。届いていなければ、何も出ないことは証拠にならない。
		expect(ingest.map((request) => request.path)).toContain("/v1/sessions");
		expect(findLeaks(ingest, [...SECRET_MARKERS, ...BODY_MARKERS])).toEqual([]);
	});
});

// この場面が確かめるのは、移った先のremoteとbranchがhookのHTTPとOTLPへ出ないことと、送信先が開始したrepositoryの
// Workspaceのままであること。作業位置（/v1/sessions/locations）の経路は通らない: Claude Codeの`-p`は`scratchpad_dir`を
// hookへ渡さず、`codex exec`は非同期のPostToolUseとStopのhookを終了までに動かさない。移る先を送る集合から除くことは
// agent-coreの`locationsToSend`のtestが持つ。
describe("real Claude Code: a session that moves to another repository", () => {
	it("sends only to the workspace of the repository where it started, and does not carry the repository it moved to", async () => {
		const device = await realDevice(TWO_WORKSPACES, {
			workspaces: [secondWorkspace(CONTEXT, { sharesAllowed: false })],
		});
		const moveTo = fixtureRepository(
			device.workDir,
			"egress-second-repo",
			SECOND.remote,
			"egress-second-branch",
		);
		expect((await claudeSession(device, { moveTo })).isCompleted).toBe(true);
		const ingest = device.ingestRequests();
		expect(ingest.map((request) => request.path)).toContain("/v1/sessions");
		const key = `Bearer ${device.hf.ingestKey(CONTEXT.workspaceId)}`;
		expect(
			ingest.filter((request) => request.headers.authorization !== key),
		).toEqual([]);
		// 移った先のremoteとbranchは、別のWorkspaceが割り当てたもので、このWorkspaceへ運ばない。
		expect(
			findLeaks(ingest, [
				"egress-second-owner",
				"egress-second-name",
				"egress-second-branch",
			]),
		).toEqual([]);
	});
});

describe("real Codex: two CODEX_HOME directories", () => {
	it("sends only from the directory that harnessforce login configured", async () => {
		const device = await realDevice(scenarioNamed("team"));
		const unconfigured = join(device.home, "egress-other-codex-home");
		mkdirSync(unconfigured);

		// loginが設定を書いた~/.codexの下では、許可したsessionとして送る。
		const configured = await codexSession(device);
		expect(configured.session.stdout + configured.session.stderr).toContain(
			CONTENT_MARKERS.response,
		);
		await untilIngestSettles(device);
		expect(
			device.ingestRequests().some((request) => isOtlp(request.path)),
		).toBe(true);

		// もう1つのCODEX_HOMEは、loginが書いていないため、hookも転送口も無い。1件も送らない。
		const before = device.ingestRequests().length;
		const other = await codexSession(device, {
			env: { CODEX_HOME: unconfigured },
		});
		expect(other.session.stdout + other.session.stderr).toContain(
			CONTENT_MARKERS.response,
		);
		expect(other.model.requestCount()).toBeGreaterThanOrEqual(1);
		await new Promise((resolve) => setTimeout(resolve, 3_000));
		expect(device.ingestRequests().slice(before)).toEqual([]);
	});
});

// 1つ目のsessionのlogsとtracesは別々に遅れて届く。到着が止まってから区切りを取らないと、
// 遅れて届いた分が2つ目のsessionの漏れに見える。
async function untilIngestSettles(device: {
	ingestRequests(): readonly unknown[];
}): Promise<void> {
	const quietMs = 4_000;
	const deadline = Date.now() + 30_000;
	let count = -1;
	let changedAt = Date.now();
	while (Date.now() < deadline) {
		const now = device.ingestRequests().length;
		if (now !== count) {
			count = now;
			changedAt = Date.now();
		} else if (count > 0 && Date.now() - changedAt >= quietMs) return;
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
}
