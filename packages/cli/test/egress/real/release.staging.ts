import { readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import {
	readBackProblems,
	relayTo,
	type SentSession,
	sendingProblems,
	stagingFrom,
} from "@harnessforce/test-support/egress/staging";
import { expect, it } from "vitest";
import { claudeSession } from "./claude-session.js";
import { codexSession } from "./codex-session.js";
import { installPackedRelease } from "./packed-release.js";
import { type RealDevice, realDevice } from "./real-device.js";

// docs/specs/release-checks.md「stagingでの動作確認」: packしたCLIとpluginを実物のagentで動かし、送ったものがstagingで読めること。

// 本文は送らず、構成と利用の要約は送る組み合わせ。hookのすべてのpathへ送る。
const SCENARIO = EGRESS_SCENARIOS.find(
	({ name }) => name === "send_content off",
);
if (!SCENARIO) throw new Error("the send_content off scenario is missing");
// 利用者用のkeyの端末は、最後の記録から10分以上経った利用の要約を、次のsessionの開始時に送る。
const USAGE_AGE_MS = 11 * 60_000;

// `Stop`のhookはasyncであり、`claude -p`と`codex exec`はその完了を待たずに終わる。同期の`Stop`のhookを持つ利用者の端末と同じ形にし、
// turn、待ち、作業位置を送り終えるまでsessionを残す。
const STOP_HOLD = JSON.stringify({
	hooks: {
		Stop: [
			{
				hooks: [{ type: "command", command: "sleep 10; echo {}", timeout: 30 }],
			},
		],
	},
});

async function hookIngestPaths(): Promise<string[]> {
	const module = (await import(
		new URL("../../../../../scripts/ingest-paths.mjs", import.meta.url).href
	)) as { hookIngestPaths(): string[] };
	return module.hookIngestPaths();
}

function ageUsageRecords(home: string) {
	const past = new Date(Date.now() - USAGE_AGE_MS);
	const records = readdirSync(join(home, ".claude", "plugins", "data"), {
		recursive: true,
		withFileTypes: true,
	}).filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"));
	expect(records.length).toBeGreaterThan(0);
	for (const { parentPath, name } of records)
		utimesSync(join(parentPath, name), past, past);
}

const registeredSessions = (device: RealDevice): SentSession[] => {
	const sessions = device
		.ingestRequests()
		.filter(({ path }) => path === "/v1/sessions")
		.flatMap(
			({ body }) =>
				JSON.parse(body) as { agent: string; agent_session_id: string }[],
		);
	return [
		...new Map(
			sessions.map(({ agent, agent_session_id: sessionId }) => [
				`${agent} ${sessionId}`,
				{ agent, sessionId },
			]),
		).values(),
	];
};

it("sends everything the release sends to staging, and staging lists the sessions", async () => {
	// packしたCLIはOSのkeychainを使う。使い捨てのrunnerの外では、利用者のkeychainに書いてしまう。
	if (process.env.CI !== "true")
		throw new Error(
			"This check logs the packed CLI in to the OS keychain. Run it only on a disposable CI runner (CI=true)",
		);
	const staging = stagingFrom(process.env);
	const paths = await hookIngestPaths();
	const since = new Date(Date.now() - 60_000);
	const { cliBin, pluginDir } = installPackedRelease();
	const { respond, relayed } = relayTo(staging);
	const device = await realDevice(SCENARIO, { cliBin, ingest: respond });

	writeFileSync(join(device.home, ".codex", "hooks.json"), STOP_HOLD);

	const first = await claudeSession(device, {
		pluginDir,
		args: ["--settings", STOP_HOLD],
	});
	expect(first.isCompleted).toBe(true);
	expect((await codexSession(device)).session.code).toBe(0);
	ageUsageRecords(device.home);
	expect((await claudeSession(device, { pluginDir })).isCompleted).toBe(true);
	const imported = await device.spawn("harnessforce", ["import"]);

	expect(sendingProblems(paths, relayed)).toEqual([]);
	expect(imported).toMatchObject({ code: 0 });
	const sessions = registeredSessions(device);
	expect(sessions.map(({ agent }) => agent).sort()).toEqual([
		"claude_code",
		"claude_code",
		"codex",
	]);
	expect(await readBackProblems(sessions, since, staging)).toEqual([]);
});
