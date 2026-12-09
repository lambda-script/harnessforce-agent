import { describe, expect, it } from "vitest";
import { parseDeviceChoices } from "../../src/allow/choices.js";
import { type AllowCopy, COPY_EXPIRES_AFTER_MS } from "../../src/allow/copy.js";
import {
	type CandidateWorkspace,
	type DecisionInput,
	decide,
} from "../../src/allow/decide.js";

// client-collection-control.md「判定の結果」: 上から順に当てはめ、最初に当たった行を結果とする。

const NOW = Date.parse("2026-12-07T00:00:00Z");
const WEB = "github.com/acme/web";

const copy = (
	workspaceId: string,
	repositories: readonly {
		repository: string;
		projectId?: string;
		projectKey?: string;
	}[],
	fetchedAtMs = NOW,
): AllowCopy => ({
	workspaceId,
	fetchedAtMs,
	repositories: new Map(repositories.map((item) => [item.repository, item])),
});

const workspace = (
	workspaceId: string,
	repositories: Parameters<typeof copy>[1] = [],
): CandidateWorkspace => ({
	workspaceId,
	copy: copy(workspaceId, repositories),
});

const choices = (config: Record<string, unknown> = {}) =>
	parseDeviceChoices({
		kind: "ok",
		value: {
			format_version: 1,
			preset: "team",
			agents: ["claude_code", "codex"],
			require_link: false,
			omit_config_and_usage: false,
			include_projects: { ws1: ["p-eng"], ws2: ["p-ops"] },
			...config,
		},
	});

const ASSIGNED = [{ repository: WEB, projectId: "p-eng", projectKey: "ENG" }];

const input = (overrides: Partial<DecisionInput> = {}): DecisionInput => ({
	agent: "claude_code",
	isClientUnsupported: false,
	choices: choices(),
	repository: WEB,
	upstream: undefined,
	workspaces: [workspace("ws1", ASSIGNED)],
	managed: { kind: "absent" },
	nowMs: NOW,
	...overrides,
});

describe("decide", () => {
	it("sends a repository the Workspace assigned to a project this machine agreed to", () =>
		expect(decide(input())).toEqual({
			result: "send",
			workspaceId: "ws1",
			project: { id: "p-eng", key: "ENG" },
			repository: WEB,
		}));

	it.each([
		["not_logged_in", { workspaces: [] }],
		["client_unsupported", { isClientUnsupported: true }],
		["no_preset", { choices: choices({ preset: undefined }) }],
		["agent_not_selected", { choices: choices({ agents: ["codex"] }) }],
		["unidentified", { repository: undefined }],
		["unidentified", { repository: "gitlab.com/acme/web" }],
		["copy_stale", { workspaces: [{ workspaceId: "ws1", copy: undefined }] }],
		[
			"copy_stale",
			{
				workspaces: [
					{
						workspaceId: "ws1",
						copy: copy("ws1", ASSIGNED, NOW - COPY_EXPIRES_AFTER_MS - 1),
					},
				],
			},
		],
		[
			"assignment_requested",
			{
				workspaces: [workspace("ws1")],
				choices: choices({
					links: {
						[WEB]: { workspace_id: "ws1", assignment_request_id: "r1" },
					},
				}),
			},
		],
		[
			"fork_of_assigned",
			{
				repository: "github.com/me/web",
				upstream: WEB,
			},
		],
		[
			"workspace_ambiguous",
			{
				workspaces: [
					workspace("ws1", ASSIGNED),
					workspace("ws2", [{ repository: WEB, projectId: "p-ops" }]),
				],
			},
		],
		["not_assigned", { workspaces: [workspace("ws1")] }],
		["not_consented", { choices: choices({ include_projects: {} }) }],
		[
			"excluded",
			{ choices: choices({ exclude_repositories: { ws1: [WEB] } }) },
		],
		["not_linked", { choices: choices({ require_link: true }) }],
	] satisfies [string, Partial<DecisionInput>][])(
		"returns %s",
		(result, overrides) => expect(decide(input(overrides)).result).toBe(result),
	);

	// 表の順。上の行に当たる入力は、下の行にも当たる状態を足しても上の行を返す。
	it.each([
		[
			"not_logged_in before client_unsupported",
			{ workspaces: [], isClientUnsupported: true },
			"not_logged_in",
		],
		[
			"client_unsupported before no_preset",
			{ isClientUnsupported: true, choices: choices({ preset: undefined }) },
			"client_unsupported",
		],
		[
			"no_preset before agent_not_selected",
			{ choices: choices({ preset: undefined, agents: [] }) },
			"no_preset",
		],
		[
			"agent_not_selected before unidentified",
			{ choices: choices({ agents: [] }), repository: undefined },
			"agent_not_selected",
		],
		[
			"unidentified before copy_stale",
			{
				repository: undefined,
				workspaces: [{ workspaceId: "ws1", copy: undefined }],
			},
			"unidentified",
		],
		[
			"copy_stale before not_assigned",
			{
				workspaces: [workspace("ws1"), { workspaceId: "ws2", copy: undefined }],
			},
			"copy_stale",
		],
		[
			"not_consented before excluded",
			{
				choices: choices({
					include_projects: {},
					exclude_repositories: { ws1: [WEB] },
				}),
			},
			"not_consented",
		],
		[
			"excluded before not_linked",
			{
				choices: choices({
					exclude_repositories: { ws1: [WEB] },
					require_link: true,
				}),
			},
			"excluded",
		],
	] satisfies [string, Partial<DecisionInput>, string][])(
		"returns %s",
		(_name, overrides, result) =>
			expect(decide(input(overrides)).result).toBe(result),
	);

	it("decides without an agent when any agent is selected, and not when none is", () => {
		expect(decide(input({ agent: undefined })).result).toBe("send");
		expect(
			decide(input({ agent: undefined, choices: choices({ agents: [] }) }))
				.result,
		).toBe("agent_not_selected");
	});

	describe("a linked repository", () => {
		const linked = (link: Record<string, unknown>, extra = {}) =>
			choices({ links: { [WEB]: link }, ...extra });

		it("sends to the linked Workspace when two Workspaces assigned it", () =>
			expect(
				decide(
					input({
						workspaces: [
							workspace("ws1", ASSIGNED),
							workspace("ws2", [{ repository: WEB, projectId: "p-ops" }]),
						],
						choices: linked({ workspace_id: "ws2" }),
					}),
				),
			).toMatchObject({ result: "send", workspaceId: "ws2" }));

		it("sends with require-link on", () =>
			expect(
				decide(
					input({
						choices: linked({ workspace_id: "ws1" }, { require_link: true }),
					}),
				).result,
			).toBe("send"));

		// 紐付けたWorkspaceの写しだけを見る。ほかのWorkspaceの写しが古くても決まる。
		it("does not need the copy of another Workspace", () =>
			expect(
				decide(
					input({
						workspaces: [
							workspace("ws1", ASSIGNED),
							{ workspaceId: "ws2", copy: undefined },
						],
						choices: linked({ workspace_id: "ws1" }),
					}),
				).result,
			).toBe("send"));

		it("is not logged in when the linked Workspace is logged out, even if another assigned it", () =>
			expect(
				decide(
					input({
						workspaces: [workspace("ws1", ASSIGNED)],
						choices: linked({ workspace_id: "ws9" }),
					}),
				).result,
			).toBe("not_logged_in"));
	});

	// 読めない紐付けを無いものとして読むと、紐付けたのと別のWorkspaceへ送りうる。
	it("does not send when the links cannot be read", () =>
		expect(decide(input({ choices: choices({ links: [] }) })).result).toBe(
			"not_linked",
		));

	describe("a list without the project fields (a server before project_id)", () => {
		const bare = [workspace("ws1", [{ repository: WEB }])];

		it("sends when this machine agreed to every project of the Workspace", () =>
			expect(
				decide(
					input({
						workspaces: bare,
						choices: choices({ include_projects: { ws1: "all" } }),
					}),
				),
			).toEqual({
				result: "send",
				workspaceId: "ws1",
				project: {},
				repository: WEB,
			}));

		it("does not send when this machine agreed to named projects only", () =>
			expect(decide(input({ workspaces: bare })).result).toBe("not_consented"));
	});

	it("reads an unreadable config.json as a machine that chose nothing", () =>
		expect(
			decide(input({ choices: parseDeviceChoices({ kind: "unreadable" }) }))
				.result,
		).toBe("no_preset"));

	// client-collection-control.md「既存の端末の更新」: 移行の印が空になっても、この仕様より前の端末は送り続ける。知らない構成の名前は送らない。
	it("treats the mark of a device from before this spec as a preset even when empty, and an unknown preset as none", () => {
		const choicesOf = (value: Record<string, unknown>) =>
			parseDeviceChoices({
				kind: "ok",
				value: {
					format_version: 1,
					agents: ["claude_code", "codex"],
					include_projects: { ws1: "all" },
					...value,
				},
			}).hasPreset;
		expect(choicesOf({ legacy_defaults: [] })).toBe(true);
		expect(choicesOf({ preset: "everything" })).toBe(false);
		expect(choicesOf({})).toBe(false);
	});

	it("uses a copy whose fetch time is in the future (the clock moved back)", () =>
		expect(
			decide(
				input({
					workspaces: [
						{
							workspaceId: "ws1",
							copy: copy("ws1", ASSIGNED, NOW + COPY_EXPIRES_AFTER_MS),
						},
					],
				}),
			).result,
		).toBe("send"));
});
