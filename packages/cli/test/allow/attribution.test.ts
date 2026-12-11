import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	HOLD_KEEP_MS,
	HOLD_REASONS,
	holdSessionStart,
	MAX_HELD_ITEMS,
	type ReleasedHold,
	readSessionAttribution,
	reapplyHolds,
	recordAttribution,
	summarizeHolds,
} from "../../src/allow/attribution.js";
import type { Decision, DecisionResult } from "../../src/allow/decide.js";

// session-scope.md「帰属先」「端末での保留」: sessionごとの帰属先と保留。

const NOW = Date.parse("2026-12-11T00:00:00Z");
const MINUTE_MS = 60 * 1000;
const WEB = "github.com/acme/web";
const OTHER = "github.com/acme/other";
const KEY = { agent: "claude_code", sessionId: "s-1" } as const;

const decision = (
	result: DecisionResult,
	repository: string | undefined = result === "unidentified"
		? undefined
		: OTHER,
): Decision =>
	result === "send"
		? {
				result,
				workspaceId: "ws1",
				project: { id: "p1", key: "ENG" },
				repository,
			}
		: { result, workspaceId: undefined, project: undefined, repository };

const attributionDir = (home: string) =>
	join(home, ".harnessforce", "allow", "attribution");

// 判定の当て直しに渡す、repositoryごとの今の判定。
const decideBy =
	(results: Record<string, DecisionResult>) =>
	(_agent: string, repository: string) =>
		decision(results[repository] ?? "not_assigned", repository);

const recordingRelease = (isSent: boolean) => {
	const released: ReleasedHold[] = [];
	return {
		released,
		release: async (hold: ReleasedHold) => {
			released.push(hold);
			return isSent;
		},
	};
};

describe("holding the start of a session", () => {
	it.each([...HOLD_REASONS])(
		"holds a session that started in a %s repository",
		async (result) => {
			const home = tempDir("hf-attribution-");
			await holdSessionStart(home, KEY, decision(result), NOW);
			expect(await readSessionAttribution(home, KEY)).toEqual({
				...KEY,
				startedAt: new Date(NOW).toISOString(),
				attribution: undefined,
				heldSince: new Date(NOW).toISOString(),
				held: [
					{
						repository: OTHER,
						reason: result,
						includesStart: true,
						evidence: [],
					},
				],
			});
		},
	);

	it("holds the start of a session outside a repository without a repository", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("unidentified"), NOW);
		expect((await readSessionAttribution(home, KEY))?.held).toEqual([
			{
				repository: undefined,
				reason: "unidentified",
				includesStart: true,
				evidence: [],
			},
		]);
	});

	// 利用者が送らないと選んだか、送る構成を持たない端末。開始の判定が`send`なら、開始の判定の記録が帰属先を持つ。
	it.each<DecisionResult>([
		"send",
		"excluded",
		"not_logged_in",
		"no_preset",
		"agent_not_selected",
		"client_unsupported",
		"issue_not_found",
		"issue_project_mismatch",
	])("writes nothing for a session that started with %s", async (result) => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision(result), NOW);
		expect(await readSessionAttribution(home, KEY)).toBeUndefined();
		expect(existsSync(attributionDir(home))).toBe(false);
	});

	it("does not rewrite the record of a resumed session", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		await holdSessionStart(
			home,
			KEY,
			decision("workspace_ambiguous", WEB),
			NOW + MINUTE_MS,
		);
		expect((await readSessionAttribution(home, KEY))?.held).toEqual([
			expect.objectContaining({ repository: OTHER, reason: "not_assigned" }),
		]);
	});

	it("keeps each session in its own file that only its owner can read", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-1" },
			decision("not_assigned"),
			NOW,
		);
		const names = readdirSync(attributionDir(home));
		expect(names).toEqual([
			expect.stringMatching(/^[0-9a-f]{64}\.json$/),
			expect.stringMatching(/^[0-9a-f]{64}\.json$/),
		]);
		for (const name of names)
			expect(statSync(join(attributionDir(home), name)).mode & 0o777).toBe(
				0o600,
			);
		expect(statSync(attributionDir(home)).mode & 0o777).toBe(0o700);
	});
});

describe("applying the decision again", () => {
	it("passes a hold whose repository is now sent to the release and records where the session is counted", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(true);
		const result = await reapplyHolds(
			home,
			decideBy({ [OTHER]: "send" }),
			release,
			NOW + MINUTE_MS,
		);
		expect(released).toEqual([
			{
				...KEY,
				startedAt: new Date(NOW).toISOString(),
				held: {
					repository: OTHER,
					reason: "not_assigned",
					includesStart: true,
					evidence: [],
				},
				decision: decision("send"),
			},
		]);
		expect(result).toEqual({
			sent: [{ repository: OTHER, items: 1 }],
			discarded: 0,
		});
		expect(await readSessionAttribution(home, KEY)).toEqual({
			...KEY,
			startedAt: new Date(NOW).toISOString(),
			attribution: {
				workspaceId: "ws1",
				project: { id: "p1", key: "ENG" },
				repository: OTHER,
			},
			heldSince: undefined,
			held: [],
		});
	});

	it("keeps a hold the release could not send, to send it on the next pass", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(false);
		const decideFor = decideBy({ [OTHER]: "send" });
		expect(await reapplyHolds(home, decideFor, release, NOW)).toEqual({
			sent: [],
			discarded: 0,
		});
		await reapplyHolds(home, decideFor, release, NOW + MINUTE_MS);
		expect(released).toHaveLength(2);
		expect((await readSessionAttribution(home, KEY))?.held).toHaveLength(1);
	});

	it("keeps a hold that is still not sent with the reason it has now", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(true);
		await reapplyHolds(
			home,
			decideBy({ [OTHER]: "not_consented" }),
			release,
			NOW,
		);
		expect(released).toEqual([]);
		expect((await readSessionAttribution(home, KEY))?.held).toEqual([
			expect.objectContaining({ reason: "not_consented" }),
		]);
	});

	it.each<DecisionResult>(["excluded", "not_logged_in", "agent_not_selected"])(
		"discards a hold whose repository is now %s",
		async (result) => {
			const home = tempDir("hf-attribution-");
			await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
			const { release } = recordingRelease(true);
			await reapplyHolds(home, decideBy({ [OTHER]: result }), release, NOW);
			expect(await readSessionAttribution(home, KEY)).toBeUndefined();
		},
	);

	// 帰属先は一度決めたら変えない。保留から送っても、決まっている帰属先はそのままにする。
	it("keeps the attribution a session already has", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const first = {
			workspaceId: "ws2",
			project: { id: "p9" },
			repository: WEB,
		};
		await recordAttribution(home, KEY, first, NOW);
		await recordAttribution(
			home,
			KEY,
			{ workspaceId: "ws3", project: {}, repository: OTHER },
			NOW,
		);
		const { release } = recordingRelease(true);
		await reapplyHolds(home, decideBy({ [OTHER]: "send" }), release, NOW);
		expect((await readSessionAttribution(home, KEY))?.attribution).toEqual(
			first,
		);
	});

	it("does not keep the name of a remote that is not on GitHub", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(
			home,
			KEY,
			decision("unidentified", "gitlab.com/acme/web"),
			NOW,
		);
		expect((await readSessionAttribution(home, KEY))?.held).toEqual([
			expect.objectContaining({ repository: undefined }),
		]);
	});

	it("leaves the start of a session outside a repository for the hook that observes its first work", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("unidentified"), NOW);
		const { released, release } = recordingRelease(true);
		await reapplyHolds(home, decideBy({}), release, NOW);
		expect(released).toEqual([]);
		expect((await readSessionAttribution(home, KEY))?.held).toHaveLength(1);
	});
});

describe("the limits of the holds", () => {
	it("keeps a hold until 7 days have passed since it was first held", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { release } = recordingRelease(true);
		const result = await reapplyHolds(
			home,
			decideBy({}),
			release,
			NOW + HOLD_KEEP_MS - 1,
		);
		expect(result.discarded).toBe(0);
		expect(await readSessionAttribution(home, KEY)).toBeDefined();
	});

	it("discards a hold 7 days after it was first held, without sending it", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(true);
		const result = await reapplyHolds(
			home,
			decideBy({ [OTHER]: "send" }),
			release,
			NOW + HOLD_KEEP_MS,
		);
		expect(result.discarded).toBe(1);
		expect(released).toEqual([]);
		expect(await readSessionAttribution(home, KEY)).toBeUndefined();
	});

	it("keeps the attribution of a session whose holds expired", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const attribution = { workspaceId: "ws1", project: {}, repository: WEB };
		await recordAttribution(home, KEY, attribution, NOW);
		const { release } = recordingRelease(true);
		await reapplyHolds(home, decideBy({}), release, NOW + HOLD_KEEP_MS);
		expect(await readSessionAttribution(home, KEY)).toMatchObject({
			attribution,
			held: [],
		});
	});

	it(`holds at most ${MAX_HELD_ITEMS} items and discards the oldest sessions first`, async () => {
		const home = tempDir("hf-attribution-");
		const over = 3;
		for (let i = 0; i < MAX_HELD_ITEMS + over; i += 1)
			await holdSessionStart(
				home,
				{ agent: "codex", sessionId: `s-${i}` },
				decision("not_assigned"),
				NOW + i,
			);
		const { release } = recordingRelease(true);
		const result = await reapplyHolds(
			home,
			decideBy({}),
			release,
			NOW + MAX_HELD_ITEMS + over,
		);
		expect(result.discarded).toBe(over);
		expect(readdirSync(attributionDir(home))).toHaveLength(MAX_HELD_ITEMS);
		for (let i = 0; i < over; i += 1)
			expect(
				await readSessionAttribution(home, {
					agent: "codex",
					sessionId: `s-${i}`,
				}),
			).toBeUndefined();
		expect(
			await readSessionAttribution(home, {
				agent: "codex",
				sessionId: `s-${over}`,
			}),
		).toBeDefined();
	});
});

describe("the summary of the holds", () => {
	it("counts the held items and sessions per reason with the earliest expiry", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-2" },
			decision("not_assigned", WEB),
			NOW + MINUTE_MS,
		);
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-3" },
			decision("unidentified"),
			NOW,
		);
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-4" },
			decision("workspace_ambiguous", WEB),
			NOW,
		);
		expect(await summarizeHolds(home, NOW + MINUTE_MS)).toEqual([
			{
				reason: "workspace_ambiguous",
				items: 1,
				sessions: 1,
				expiresAt: new Date(NOW + HOLD_KEEP_MS).toISOString(),
			},
			{
				reason: "not_assigned",
				items: 2,
				sessions: 2,
				expiresAt: new Date(NOW + HOLD_KEEP_MS).toISOString(),
			},
			{
				reason: "unidentified",
				items: 1,
				sessions: 1,
				expiresAt: new Date(NOW + HOLD_KEEP_MS).toISOString(),
			},
		]);
	});

	it("does not count holds past their expiry", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		expect(await summarizeHolds(home, NOW + HOLD_KEEP_MS)).toEqual([]);
	});
});
