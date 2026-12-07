import type { FakeWorkspace } from "./fake-harnessforce.js";
import {
	EGRESS_SCENARIOS,
	type EgressScenario,
	type ScenarioContext,
} from "./scenarios.js";

// client-collection-control.md「Workspaceと端末」: 2つのWorkspaceへloginした端末の場面。送るWorkspaceは
// repositoryごとに1つに決まり、決まらないrepositoryはどこへも送らない。CIのtestと、実物のagentで回すscriptが同じものを使う。

export const SECOND = {
	workspaceId: "ws-second",
	projectId: "prj-second",
	// 2つ目のWorkspaceだけが割り当てたrepository。
	repository: "github.com/egress-second-owner/egress-second-name",
	remote: "git@github.com:egress-second-owner/egress-second-name.git",
} as const;

const team = EGRESS_SCENARIOS.find((scenario) => scenario.name === "team");
if (!team) throw new Error("the team scenario is missing");

// `team`の構成で、2つのWorkspaceのそれぞれのProjectに同意した端末。
export const TWO_WORKSPACES: EgressScenario = {
	...team,
	name: "two workspaces",
	config: (context) => ({
		...team.config(context),
		include_projects: {
			[context.workspaceId]: [context.projectId],
			[SECOND.workspaceId]: [SECOND.projectId],
		},
	}),
};

// 2つ目のWorkspace。`sharesAllowed`なら、既定のWorkspaceが割り当てたrepositoryを、こちらも割り当てている。
export const secondWorkspace = (
	context: ScenarioContext,
	{ sharesAllowed }: { sharesAllowed: boolean },
): FakeWorkspace => ({
	id: SECOND.workspaceId,
	repositories: [
		{
			repository: SECOND.repository,
			project_id: SECOND.projectId,
			project_key: "SEC",
		},
		...(sharesAllowed
			? [
					{
						repository: context.repository,
						project_id: SECOND.projectId,
						project_key: "SEC",
					},
				]
			: []),
	],
	content: { prompts: true, modelAndTools: true },
});
