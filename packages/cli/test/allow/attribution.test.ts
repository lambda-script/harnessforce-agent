import { createHash } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	HOLD_KEEP_MS,
	HOLD_REASONS,
	holdSessionStart,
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

const reapply = (
	home: string,
	decideFor: (agent: string, repository: string) => Decision,
	release: (hold: ReleasedHold) => Promise<boolean>,
	nowMs: number,
	isCountedAtStart = false,
) =>
	reapplyHolds(
		home,
		{ decideFor, release, isCountedAtStart: async () => isCountedAtStart },
		nowMs,
	);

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
				registered: [],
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
		if (process.platform !== "win32") {
			for (const name of names)
				expect(statSync(join(attributionDir(home), name)).mode & 0o777).toBe(
					0o600,
				);
			expect(statSync(attributionDir(home)).mode & 0o777).toBe(0o700);
		}
	});
});

describe("applying the decision again", () => {
	it("passes a hold whose repository is now sent to the release and records where the session is counted", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(true);
		const result = await reapply(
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
			registered: [],
		});
	});

	it("keeps a hold the release could not send, to send it on the next pass", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(false);
		const decideFor = decideBy({ [OTHER]: "send" });
		expect(await reapply(home, decideFor, release, NOW)).toEqual({
			sent: [],
			discarded: 0,
		});
		await reapply(home, decideFor, release, NOW + MINUTE_MS);
		expect(released).toHaveLength(2);
		expect((await readSessionAttribution(home, KEY))?.held).toHaveLength(1);
	});

	it("keeps a hold that is still not sent with the reason it has now", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { released, release } = recordingRelease(true);
		await reapply(home, decideBy({ [OTHER]: "not_consented" }), release, NOW);
		expect(released).toEqual([]);
		expect((await readSessionAttribution(home, KEY))?.held).toEqual([
			expect.objectContaining({ reason: "not_consented" }),
		]);
	});

	it("discards a hold whose repository this machine now excludes", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { release } = recordingRelease(true);
		await reapply(home, decideBy({ [OTHER]: "excluded" }), release, NOW);
		expect(await readSessionAttribution(home, KEY)).toBeUndefined();
	});

	// 送る構成を一時的に持たない間（logoutしてloginし直す、agentを選び直す）も、期限までは保留に残す。
	it.each<DecisionResult>(["not_logged_in", "agent_not_selected", "no_preset"])(
		"keeps a hold unchanged while the machine is %s",
		async (result) => {
			const home = tempDir("hf-attribution-");
			await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
			const { release } = recordingRelease(true);
			await reapply(home, decideBy({ [OTHER]: result }), release, NOW);
			expect((await readSessionAttribution(home, KEY))?.held).toEqual([
				expect.objectContaining({ reason: "not_assigned" }),
			]);
		},
	);

	it("keeps the reason of a fork, which the decision applied again reads as not assigned", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("fork_of_assigned"), NOW);
		const { release } = recordingRelease(true);
		await reapply(home, decideBy({ [OTHER]: "not_assigned" }), release, NOW);
		expect((await readSessionAttribution(home, KEY))?.held).toEqual([
			expect.objectContaining({ reason: "fork_of_assigned" }),
		]);
	});

	// session-scope.md「帰属先」の1: 開始の判定が`send`のsessionは、保留から帰属先を決め直さない。
	it("does not count a session whose start was sent where a released hold is", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { release } = recordingRelease(true);
		await reapply(home, decideBy({ [OTHER]: "send" }), release, NOW, true);
		expect(await readSessionAttribution(home, KEY)).toBeUndefined();
	});

	it("does not rewrite a record whose holds did not change", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const [name] = readdirSync(attributionDir(home));
		const path = join(attributionDir(home), name as string);
		const old = new Date(NOW - MINUTE_MS);
		utimesSync(path, old, old);
		const { release } = recordingRelease(false);
		await reapply(home, decideBy({ [OTHER]: "send" }), release, NOW);
		expect(statSync(path).mtimeMs).toBe(old.getTime());
	});

	// 当て直しの間に別のprocessが書いた帰属先を、読んだ時点の写しで上書きしない。
	it("keeps an attribution another process records while the decision is applied again", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const named = {
			workspaceId: "ws2",
			project: { id: "p9" },
			repository: WEB,
		};
		await reapply(
			home,
			decideBy({ [OTHER]: "send" }),
			async () => {
				await recordAttribution(home, KEY, named, NOW);
				return true;
			},
			NOW,
		);
		expect(await readSessionAttribution(home, KEY)).toMatchObject({
			attribution: named,
			held: [],
		});
	});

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
		await reapply(home, decideBy({ [OTHER]: "send" }), release, NOW);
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
		await reapply(home, decideBy({}), release, NOW);
		expect(released).toEqual([]);
		expect((await readSessionAttribution(home, KEY))?.held).toHaveLength(1);
	});
});

describe("the limits of the holds", () => {
	it("keeps a hold until 7 days have passed since it was first held", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const { release } = recordingRelease(true);
		const result = await reapply(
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
		const result = await reapply(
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
		await reapply(home, decideBy({}), release, NOW + HOLD_KEEP_MS);
		expect(await readSessionAttribution(home, KEY)).toMatchObject({
			attribution,
			held: [],
		});
	});

	it("removes a record that only says where the session is counted 30 days after the session started", async () => {
		const home = tempDir("hf-attribution-");
		const attribution = { workspaceId: "ws1", project: {}, repository: WEB };
		await recordAttribution(home, KEY, attribution, NOW);
		const { release } = recordingRelease(true);
		await reapply(
			home,
			decideBy({}),
			release,
			NOW + 30 * 24 * 60 * MINUTE_MS - 1,
		);
		expect(await readSessionAttribution(home, KEY)).toBeDefined();
		await reapply(home, decideBy({}), release, NOW + 30 * 24 * 60 * MINUTE_MS);
		expect(await readSessionAttribution(home, KEY)).toBeUndefined();
	});

	it("reads a hold without the time it was first held as no record", async () => {
		const home = tempDir("hf-attribution-");
		await holdSessionStart(home, KEY, decision("not_assigned"), NOW);
		const [name] = readdirSync(attributionDir(home));
		const path = join(attributionDir(home), name as string);
		const saved = JSON.parse(readFileSync(path, "utf8"));
		writeFileSync(path, JSON.stringify({ ...saved, held_since: undefined }));
		expect(await readSessionAttribution(home, KEY)).toBeUndefined();
		expect(await summarizeHolds(home, NOW)).toEqual([]);
	});

	it("holds at most 1,000 items and discards the oldest sessions first", async () => {
		const home = tempDir("hf-attribution-");
		const maxHeldItems = 1_000;
		// 保留の件数は、開始の情報と作業の証拠の合計である。大半を最も新しい1つのsessionに持たせ、Windowsで遅いfileの数を抑える。
		const inNewest = 900;
		const keptSessions = 1 + (maxHeldItems - inNewest);
		const over = 3;
		// 1つ目の記録と同じ形のfileを、session IDと保留した時刻だけ変えて並べる。
		await holdSessionStart(
			home,
			{ agent: "codex", sessionId: "s-0" },
			decision("not_assigned"),
			NOW,
		);
		const [first] = readdirSync(attributionDir(home));
		const saved = JSON.parse(
			readFileSync(join(attributionDir(home), first as string), "utf8"),
		);
		const newest = keptSessions + over - 1;
		const evidence = Array.from({ length: inNewest - 1 }, (_, i) => ({
			kind: "commit",
			sha: i.toString(16).padStart(40, "0"),
			observed_at: new Date(NOW).toISOString(),
		}));
		for (let i = 1; i <= newest; i += 1)
			writeFileSync(
				join(
					attributionDir(home),
					`${createHash("sha256").update(`codex\ns-${i}`).digest("hex")}.json`,
				),
				JSON.stringify({
					...saved,
					session_id: `s-${i}`,
					held_since: new Date(NOW + i).toISOString(),
					...(i === newest ? { held: [{ ...saved.held[0], evidence }] } : {}),
				}),
			);
		const { release } = recordingRelease(true);
		const result = await reapply(
			home,
			decideBy({}),
			release,
			NOW + maxHeldItems,
		);
		expect(result.discarded).toBe(over);
		expect(readdirSync(attributionDir(home))).toHaveLength(keptSessions);
		expect(
			(await summarizeHolds(home, NOW + maxHeldItems)).map(
				(hold) => hold.items,
			),
		).toEqual([maxHeldItems]);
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
