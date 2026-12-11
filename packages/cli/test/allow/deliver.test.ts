import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	readLocationState,
	recordObservedWork,
	recordSessionStart,
} from "@harnessforce/agent-core/work-location";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	holdSessionStart,
	readSessionAttribution,
	reapplyHolds,
} from "../../src/allow/attribution.js";
import { deliverWork, releaseHeldWork } from "../../src/allow/deliver.js";
import { readSessionDecision } from "../../src/allow/records.js";
import { decideRepository, readAllowState } from "../../src/allow/state.js";
import {
	ingestKeyAccount,
	ingestOriginAccount,
} from "../../src/credentials/keychain.js";
import {
	mergeDeviceConfig,
	recordSentSession,
	SELECTED,
	writeAllowCopy,
} from "../support/allow.js";
import { fakeKeychain } from "../support/cli.js";

// session-scope.md「混ざり方ごとの扱い」: 開始時のrepositoryをA（W1のP1）、P1の別のrepositoryをB、W1の別のProject P2の
// repositoryをC、別のWorkspace W2のrepositoryをD、どのProjectも割り当てていないrepositoryをEとする。

const W1 = "019f0000-0000-7000-8000-0000000000a1";
const W2 = "019f0000-0000-7000-8000-0000000000b2";
const KEYS: Record<string, string> = {
	[W1]: "hf_ik_w1_secret",
	[W2]: "hf_ik_w2_secret",
};
const ORIGIN = "https://ingest.example.test";

const REPO = {
	A: "github.com/acme/web",
	B: "github.com/acme/api",
	C: "github.com/acme/billing",
	D: "github.com/partner/tool",
	E: "github.com/acme/unassigned",
} as const;
type Name = keyof typeof REPO;

const NOW = Date.parse("2026-12-11T00:00:00Z");
const START_SEC = Math.floor(NOW / 1000) - 60;
const sha = (seed: string) => seed.repeat(40).slice(0, 40);

type Tree = { remote: string | undefined; branch: string; reflog: string[] };

function device(options: { ambiguousA?: boolean; renamedA?: string } = {}) {
	const home = tempDir("hf-deliver-home-");
	const work = tempDir("hf-deliver-work-");
	const trees = new Map<string, Tree>();
	const tree = (
		name: string,
		remote: string | undefined,
		branch = "main",
	): string => {
		const path = join(work, name);
		mkdirSync(path, { recursive: true });
		trees.set(path, { remote, branch, reflog: [] });
		return path;
	};
	const remoteOf = (repository: string) =>
		`git@${repository.replace("/", ":")}.git`;
	const paths = {
		A: tree("a", remoteOf(options.renamedA ?? REPO.A)),
		B: tree("b", remoteOf(REPO.B)),
		C: tree("c", remoteOf(REPO.C)),
		D: tree("d", remoteOf(REPO.D)),
		E: tree("e", remoteOf(REPO.E)),
		// Aの別のworktree（開始時点の`cwd`の外）。
		aWorktree: tree("a-eng-42", remoteOf(REPO.A), "eng-42-login"),
		// Aの開始時点の`cwd`の下の、Dのclone。
		nested: tree(join("a", "vendor", "tool"), remoteOf(REPO.D)),
		noRemote: tree("scratch", undefined),
		outside: join(work),
	};
	const treeOf = (cwd: string) =>
		[...trees.keys()]
			.filter((path) => cwd === path || cwd.startsWith(`${path}/`))
			.sort((x, y) => y.length - x.length)[0];
	const git = async (cwd: string, args: readonly string[]) => {
		const path = treeOf(cwd);
		const found = path === undefined ? undefined : trees.get(path);
		if (path === undefined || found === undefined) return undefined;
		const key = args.join(" ");
		if (key === "rev-parse --is-inside-work-tree") return "true";
		if (key === "rev-parse --show-toplevel") return path;
		if (args[0] === "reflog") return found.reflog.join("\n");
		if (key === "remote") return found.remote ? "origin" : "";
		if (key === "remote get-url origin") return found.remote;
		if (key === "symbolic-ref --quiet --short HEAD") return found.branch;
		if (key === "rev-parse --verify --quiet HEAD") return sha("f");
		return undefined;
	};
	const commit = (path: string, seed: string, secondsAfterStart = 10) =>
		trees
			.get(path)
			?.reflog.unshift(
				`${sha(seed)}\tHEAD@{${START_SEC + secondsAfterStart}}\tcommit: private message ${seed}`,
			);

	mergeDeviceConfig(home, {
		...SELECTED,
		include_projects: { [W1]: "all", [W2]: "all" },
	});
	writeAllowCopy(home, W1, [
		{ repository: REPO.A, project_id: "p1", project_key: "ENG" },
		// 名前を変えたrepositoryは、写しに新しい名前と古い名前の両方が載る（client-collection-control.md「許可の正本と同意」）。
		...(options.renamedA
			? [{ repository: options.renamedA, project_id: "p1", project_key: "ENG" }]
			: []),
		{ repository: REPO.B, project_id: "p1", project_key: "ENG" },
		{ repository: REPO.C, project_id: "p2", project_key: "OPS" },
	]);
	writeAllowCopy(home, W2, [
		{ repository: REPO.D, project_id: "q1", project_key: "TOOL" },
		...(options.ambiguousA
			? [{ repository: REPO.A, project_id: "q1", project_key: "TOOL" }]
			: []),
	]);
	const { keychain } = fakeKeychain({
		items: Object.fromEntries(
			[W1, W2].flatMap((workspaceId) => [
				[ingestKeyAccount(workspaceId), KEYS[workspaceId] ?? ""],
				[ingestOriginAccount(workspaceId), ORIGIN],
			]),
		),
	});

	type Request = { workspace: string; path: string; body: unknown[] };
	const requests: Request[] = [];
	let statusOf: (request: Request) => number = () => 202;
	const deps = {
		env: { HARNESSFORCE_ENDPOINT: ORIGIN },
		homeDir: home,
		keychain,
		now: () => NOW,
		managedFile: undefined,
		isClientUnsupported: false,
		fetch: async (url: URL | string, init?: RequestInit) => {
			const authorization = String(
				(init?.headers as Record<string, string> | undefined)?.authorization,
			);
			const workspace =
				authorization === `Bearer ${KEYS[W1]}`
					? "W1"
					: authorization === `Bearer ${KEYS[W2]}`
						? "W2"
						: "?";
			const request = {
				workspace,
				path: new URL(String(url)).pathname,
				body: JSON.parse(String(init?.body)) as unknown[],
			};
			requests.push(request);
			return new Response(null, { status: statusOf(request) });
		},
	};

	const session = (sessionId = "sess-1") => {
		const key = { agent: "codex" as const, sessionId };
		const statePath = join(home, `locations-${sessionId}.json`);
		const startsIn = async (name: Name | "outside") => {
			await recordSessionStart(statePath, new Date(START_SEC * 1000));
			if (name === "outside") {
				await holdSessionStart(
					home,
					key,
					{
						result: "unidentified",
						workspaceId: undefined,
						project: undefined,
						repository: undefined,
					},
					NOW,
				);
				return;
			}
			const decision = await decisionFor(REPO[name]);
			if (decision.result === "send" && decision.workspaceId)
				await recordSentSession(
					home,
					"codex",
					sessionId,
					decision.workspaceId,
					REPO[name],
				);
			else
				await holdSessionStart(
					home,
					key,
					{ ...decision, repository: REPO[name] },
					NOW,
				);
		};
		const worksIn = (...directories: string[]) =>
			recordObservedWork(statePath, directories, {
				git,
				now: () => new Date(NOW),
			});
		const stop = async () => {
			await recordObservedWork(
				statePath,
				[],
				{ git, now: () => new Date(NOW) },
				{
					includeAllTrees: true,
				},
			);
			return deliverWork(deps, key, statePath);
		};
		return { key, statePath, startsIn, worksIn, stop };
	};
	const decisionFor = async (repository: string) =>
		decideRepository(
			await readAllowState(deps.env, home, undefined),
			{ repository, upstream: undefined },
			{ agent: "codex", isClientUnsupported: false, nowMs: NOW },
		);

	const to = (
		workspace: "W1" | "W2",
		path: "/v1/sessions" | "/v1/sessions/locations",
	) =>
		requests
			.filter((r) => r.workspace === workspace && r.path.endsWith(path))
			.flatMap((r) => r.body);
	const locationsTo = (workspace: "W1" | "W2") =>
		to(workspace, "/v1/sessions/locations").flatMap(
			(item) => (item as { locations: { repository: string }[] }).locations,
		);
	const commitsTo = (workspace: "W1" | "W2") =>
		to(workspace, "/v1/sessions/locations").flatMap(
			(item) =>
				(item as { commits?: { repository: string; sha: string }[] }).commits ??
				[],
		);
	const sentTo = (workspace: "W1" | "W2") =>
		JSON.stringify(requests.filter((r) => r.workspace === workspace));
	return {
		home,
		paths,
		commit,
		deps,
		requests,
		session,
		to,
		locationsTo,
		commitsTo,
		sentTo,
		setStatus: (next: (request: Request) => number) => {
			statusOf = next;
		},
	};
}

const pair = (repository: string, branch = "main") => ({ repository, branch });
const commitOf = (repository: string, seed: string) => ({
	repository,
	sha: sha(seed),
	observed_at: new Date(NOW).toISOString(),
});

describe("delivering the work of a session to the workspace each repository is decided for", () => {
	it("M1: sends the work locations and commits of A and B to W1 only", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		d.commit(d.paths.A, "1");
		d.commit(d.paths.B, "2");
		await s.worksIn(d.paths.A, d.paths.B);
		expect(await s.stop()).toEqual({
			kind: "delivered",
			failed: [],
			isUnauthorized: false,
		});
		// 開始のhookが登録を送ったWorkspaceへ、登録を送り直さない。
		expect(d.to("W1", "/v1/sessions")).toEqual([]);
		expect(d.locationsTo("W1")).toEqual([pair(REPO.A), pair(REPO.B)]);
		expect(d.commitsTo("W1")).toEqual([
			commitOf(REPO.A, "1"),
			commitOf(REPO.B, "2"),
		]);
		expect(d.requests.filter((r) => r.workspace !== "W1")).toEqual([]);
		expect(JSON.stringify(d.requests)).not.toContain("private message");
		expect(JSON.stringify(d.requests)).not.toContain(d.home);
	});

	it("M2: sends the work locations and commits of C, in another project of W1, to W1", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		d.commit(d.paths.C, "3");
		await s.worksIn(d.paths.A, d.paths.C);
		await s.stop();
		expect(d.locationsTo("W1")).toEqual([pair(REPO.A), pair(REPO.C)]);
		expect(d.commitsTo("W1")).toEqual([commitOf(REPO.C, "3")]);
		expect(d.requests.filter((r) => r.workspace !== "W1")).toEqual([]);
	});

	it("M3: sends W2 a registration of D and the work of D only, and W1 never hears of D", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		d.commit(d.paths.A, "1");
		d.commit(d.paths.D, "4");
		await s.worksIn(d.paths.A, d.paths.D);
		await s.stop();

		expect(d.to("W2", "/v1/sessions")).toEqual([
			{
				agent: "codex",
				agent_session_id: "sess-1",
				repository: REPO.D,
				branch: "main",
				commit: sha("f"),
				source: "hook",
				started_at: new Date(START_SEC * 1000).toISOString(),
			},
		]);
		expect(d.locationsTo("W2")).toEqual([pair(REPO.D)]);
		expect(d.commitsTo("W2")).toEqual([commitOf(REPO.D, "4")]);
		// W2へ、費用、token、構成、Aの名前を送らない。W1へDの名前を送らない。
		expect(
			d.requests.filter((r) => r.workspace === "W2").map((r) => r.path),
		).toEqual(["/v1/sessions", "/v1/sessions/locations"]);
		expect(d.sentTo("W2")).not.toContain(REPO.A);
		expect(d.sentTo("W2")).not.toContain("send_configuration");
		expect(d.sentTo("W1")).not.toContain(REPO.D);
		expect(d.locationsTo("W1")).toEqual([pair(REPO.A)]);
	});

	it("M3: registers the session in W2 once over many turns", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		await s.worksIn(d.paths.D);
		await s.stop();
		d.commit(d.paths.D, "5", 70);
		await s.stop();
		expect(d.to("W2", "/v1/sessions")).toHaveLength(1);
		expect(d.commitsTo("W2")).toEqual([commitOf(REPO.D, "5")]);
	});

	it("M4 and M31: holds the work in a repository no project assigns, and sends it to W1 once W1 assigns it", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		d.commit(d.paths.E, "6");
		await s.worksIn(d.paths.A, d.paths.E);
		await s.stop();
		expect(d.sentTo("W1")).not.toContain(REPO.E);
		expect((await readSessionAttribution(d.home, s.key))?.held).toEqual([
			expect.objectContaining({
				repository: REPO.E,
				reason: "not_assigned",
				evidence: [
					expect.objectContaining({ kind: "location", branch: "main" }),
					expect.objectContaining({ kind: "commit", sha: sha("6") }),
				],
			}),
		]);
		// 次のturnで、保留したものを送り直さない。
		await s.stop();
		expect(d.sentTo("W1")).not.toContain(REPO.E);

		writeAllowCopy(d.home, W1, [
			{ repository: REPO.A, project_id: "p1" },
			{ repository: REPO.E, project_id: "p1" },
		]);
		const state = await readAllowState(d.deps.env, d.home, undefined);
		await reapplyHolds(
			d.home,
			{
				decideFor: (agent, repository) =>
					decideRepository(
						state,
						{ repository, upstream: undefined },
						{ agent, isClientUnsupported: false, nowMs: NOW },
					),
				isCountedAtStart: async (key) =>
					(await readSessionDecision(d.home, key.agent, key.sessionId))
						?.result === "send",
				release: releaseHeldWork(d.deps),
			},
			NOW,
		);
		expect(d.locationsTo("W1")).toContainEqual(pair(REPO.E));
		expect(d.commitsTo("W1")).toContainEqual(commitOf(REPO.E, "6"));
		expect((await readSessionAttribution(d.home, s.key))?.held ?? []).toEqual(
			[],
		);
	});

	it("M5: records nothing for a directory outside git or a repository without a remote", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		await s.worksIn(d.paths.outside, d.paths.noRemote);
		expect(await s.stop()).toEqual({ kind: "unchanged" });
		expect(d.requests).toEqual([]);
	});

	it("M6: sends the work in A and B after the session comes back from outside the scope", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		await s.worksIn(d.paths.E);
		await s.stop();
		d.commit(d.paths.B, "7");
		await s.worksIn(d.paths.B);
		await s.stop();
		expect(d.locationsTo("W1")).toEqual([pair(REPO.B)]);
		expect(d.commitsTo("W1")).toEqual([commitOf(REPO.B, "7")]);
	});

	it("M7: registers a session started outside git in A when it first works there, with P1 as where it is counted", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("outside");
		d.commit(d.paths.A, "8");
		await s.worksIn(d.paths.A);
		await s.stop();
		expect(d.to("W1", "/v1/sessions")).toEqual([
			expect.objectContaining({ repository: REPO.A, source: "hook" }),
		]);
		expect(d.locationsTo("W1")).toEqual([pair(REPO.A)]);
		expect(d.commitsTo("W1")).toEqual([commitOf(REPO.A, "8")]);
		const record = await readSessionAttribution(d.home, s.key);
		expect(record?.attribution).toEqual({
			workspaceId: W1,
			project: { id: "p1", key: "ENG" },
			repository: REPO.A,
		});
		// 開始の情報だけの保留は、帰属先で登録した時点で済む。
		expect(record?.held ?? []).toEqual([]);
	});

	it("M7a: sends nothing for a session started outside git that never works in a consented repository", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("outside");
		await s.worksIn(d.paths.outside);
		await s.stop();
		expect(d.requests).toEqual([]);
		expect((await readSessionAttribution(d.home, s.key))?.held).toEqual([
			expect.objectContaining({ repository: undefined, includesStart: true }),
		]);
	});

	it("M7b: counts the session in W2 when it works in D before A, and sends W1 a registration and the work of A only", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("outside");
		await s.worksIn(d.paths.D);
		await s.worksIn(d.paths.A);
		await s.stop();
		expect((await readSessionAttribution(d.home, s.key))?.attribution).toEqual(
			expect.objectContaining({ workspaceId: W2, repository: REPO.D }),
		);
		expect(d.to("W2", "/v1/sessions")).toEqual([
			expect.objectContaining({ repository: REPO.D }),
		]);
		expect(d.to("W1", "/v1/sessions")).toEqual([
			expect.objectContaining({ repository: REPO.A }),
		]);
		expect(d.sentTo("W1")).not.toContain(REPO.D);
		expect(d.sentTo("W2")).not.toContain(REPO.A);
	});

	it("M8: sends the work in another worktree of A outside the starting directory as A's", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		d.commit(d.paths.aWorktree, "9");
		await s.worksIn(d.paths.aWorktree);
		await s.stop();
		expect(d.locationsTo("W1")).toEqual([pair(REPO.A, "eng-42-login")]);
		expect(d.commitsTo("W1")).toEqual([commitOf(REPO.A, "9")]);
		expect(d.requests.filter((r) => r.workspace !== "W1")).toEqual([]);
	});

	it("M9: decides a clone under the starting directory by its own remote", async () => {
		const d = device();
		const s = d.session();
		await s.startsIn("A");
		await s.worksIn(d.paths.nested);
		await s.stop();
		expect(d.locationsTo("W2")).toEqual([pair(REPO.D)]);
		expect(d.sentTo("W1")).not.toContain(REPO.D);
	});

	it("M12: treats the work of a Claude Code subagent in another repository as the evidence of its parent session", async () => {
		const d = device();
		// subagentのhookは親の`session_id`を持ち、同じ記録のfileへ観測を足す。
		const parent = d.session("parent-1");
		await parent.startsIn("A");
		await parent.worksIn(d.paths.A);
		const subagent = d.session("parent-1");
		await subagent.worksIn(d.paths.D);
		await parent.stop();
		expect(d.to("W2", "/v1/sessions")).toEqual([
			expect.objectContaining({
				agent_session_id: "parent-1",
				repository: REPO.D,
			}),
		]);
		expect(d.locationsTo("W1")).toEqual([pair(REPO.A)]);
	});

	it("M15: decides a new session in the same process on its own evidence", async () => {
		const d = device();
		const first = d.session("first");
		await first.startsIn("A");
		await first.worksIn(d.paths.A);
		await first.stop();
		const next = d.session("next");
		await next.startsIn("outside");
		await next.worksIn(d.paths.D);
		await next.stop();
		expect(d.to("W1", "/v1/sessions")).toEqual([]);
		expect(d.to("W2", "/v1/sessions")).toEqual([
			expect.objectContaining({ agent_session_id: "next", repository: REPO.D }),
		]);
		expect(d.sentTo("W2")).not.toContain('"first"');
	});

	it("M16: keeps where a resumed session is counted, and decides it from where it resumed when the device has no record", async () => {
		const d = device();
		const resumed = d.session("resumed");
		await resumed.startsIn("A");
		await recordSessionStart(resumed.statePath, new Date(NOW));
		await resumed.worksIn(d.paths.D);
		await resumed.stop();
		expect((await readLocationState(resumed.statePath)).startedAt).toBe(
			new Date(START_SEC * 1000).toISOString(),
		);
		expect(d.to("W2", "/v1/sessions")).toHaveLength(1);
		expect(d.to("W1", "/v1/sessions")).toEqual([]);

		// 別の端末で始めたsession。この端末には開始の記録が無い。
		const elsewhere = d.session("elsewhere");
		await recordSessionStart(elsewhere.statePath, new Date(NOW));
		await elsewhere.worksIn(d.paths.B);
		await elsewhere.stop();
		expect(d.to("W1", "/v1/sessions")).toEqual([
			expect.objectContaining({
				agent_session_id: "elsewhere",
				repository: REPO.B,
			}),
		]);
		expect(
			(await readSessionAttribution(d.home, elsewhere.key))?.attribution,
		).toEqual(expect.objectContaining({ workspaceId: W1, repository: REPO.B }));
	});

	it("M30: sends nothing for a repository two workspaces assign, and holds its work", async () => {
		const d = device({ ambiguousA: true });
		const s = d.session();
		await s.startsIn("A");
		d.commit(d.paths.A, "a");
		await s.worksIn(d.paths.A);
		await s.stop();
		expect(d.requests).toEqual([]);
		expect((await readSessionAttribution(d.home, s.key))?.held).toEqual([
			expect.objectContaining({
				repository: REPO.A,
				reason: "workspace_ambiguous",
				includesStart: true,
				evidence: [
					expect.objectContaining({ kind: "location" }),
					expect.objectContaining({ kind: "commit", sha: sha("a") }),
				],
			}),
		]);
	});

	it("M32: sends the work in a repository renamed during the session as the copy allows the new name", async () => {
		const renamed = "github.com/acme/web-app";
		const d = device({ renamedA: renamed });
		const s = d.session();
		await s.startsIn("A");
		await s.worksIn(d.paths.A);
		await s.stop();
		expect(d.locationsTo("W1")).toEqual([pair(renamed)]);
		expect(d.requests.filter((r) => r.workspace !== "W1")).toEqual([]);
	});

	it("handles a 401 per workspace: holds the repositories of that workspace and keeps sending to the others", async () => {
		const d = device();
		d.setStatus((request) => (request.workspace === "W1" ? 401 : 202));
		const s = d.session();
		await s.startsIn("A");
		await s.worksIn(d.paths.A, d.paths.D);
		expect(await s.stop()).toEqual({
			kind: "delivered",
			failed: ["HTTP 401"],
			isUnauthorized: true,
		});
		expect(d.locationsTo("W2")).toEqual([pair(REPO.D)]);

		d.commit(d.paths.A, "b", 70);
		d.commit(d.paths.D, "c", 70);
		await s.stop();
		expect(d.commitsTo("W2")).toEqual([commitOf(REPO.D, "c")]);
		// W1の写しを消したため、Aの作業はW1へ送り直さずに保留する。
		expect(d.requests.filter((r) => r.workspace === "W1")).toHaveLength(1);
		expect((await readSessionAttribution(d.home, s.key))?.held).toEqual([
			expect.objectContaining({
				repository: REPO.A,
				evidence: expect.arrayContaining([
					expect.objectContaining({ kind: "commit", sha: sha("b") }),
				]),
			}),
		]);
		expect((await readLocationState(s.statePath)).unauthorized).toBe(false);
	});
});
