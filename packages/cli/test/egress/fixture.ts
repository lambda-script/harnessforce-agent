import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type FakeHarnessforce,
	type FakeIssue,
	type FakeRepository,
	type FakeWorkspace,
	startFakeHarnessforce,
} from "@harnessforce/test-support/egress/fake-harnessforce";
import type { Responder } from "@harnessforce/test-support/egress/receiver";
import type {
	EgressScenario,
	ScenarioContext,
} from "@harnessforce/test-support/egress/scenarios";
import {
	DISALLOWED_REPOSITORY,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { writeGitRepository } from "@harnessforce/test-support/git-repository";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { onTestFinished } from "vitest";

// client-collection-control.md「送信の実物の回帰test」: 組み合わせ1つ分の置き場。手元の受け口、端末の選択を書いた一時のhome、
// 許可したrepositoryと許可していないrepository（本物のgit）を作る。CIのtestと、実物のagentで回すscriptが同じものを使う。

export const CONTEXT: ScenarioContext = {
	workspaceId: "ws-egress",
	projectId: "prj-egress",
	repository: "github.com/egress-allowed-owner/egress-allowed-name",
};

export function fixtureRepository(
	parent: string,
	name: string,
	// undefinedなら、remoteの無いrepositoryになる。
	remote: string | undefined,
	branch: string,
) {
	const dir = join(parent, name);
	mkdirSync(join(dir, "src"), { recursive: true });
	// 構成のfile。config snapshotは構造だけを送り、本文は送らない。
	for (const name of ["CLAUDE.md", "AGENTS.md"])
		writeFileSync(join(dir, name), `# Rules\n\n${SECRET_SHAPED.password}\n`);
	writeGitRepository(dir, {
		branch,
		...(remote === undefined ? {} : { remotes: { origin: remote } }),
		commit: { message: "egress fixture" },
	});
	return dir;
}

export type EgressFixture = {
	hf: FakeHarnessforce;
	home: string;
	// sessionを起動するrepositoryと、作業位置として観測させるもう一方のrepository。
	sessionCwd: string;
	otherCwd: string;
	// repositoryを置いたdirectory。組み合わせに無い場面のrepositoryを足す場所。
	workDir: string;
};

export async function egressFixture(
	scenario: EgressScenario,
	// 既定のWorkspaceに足すrepositoryとIssue、ほかのWorkspace。
	extra: {
		repositories?: FakeRepository[];
		issues?: FakeIssue[];
		workspaces?: FakeWorkspace[];
		// ingestへの要求に答えるもの。releaseの前の確認が、stagingへの中継を渡す。
		ingest?: Responder;
	} = {},
): Promise<EgressFixture> {
	const workspaces: FakeWorkspace[] = [
		...(extra.workspaces ?? []),
		{
			id: CONTEXT.workspaceId,
			repositories: [
				{
					repository: CONTEXT.repository,
					project_id: CONTEXT.projectId,
					project_key: "EGR",
				},
				...(extra.repositories ?? []),
			],
			...(extra.issues ? { issues: extra.issues } : {}),
			content: { prompts: true, modelAndTools: true },
		},
	];
	const hf = await startFakeHarnessforce(
		workspaces,
		extra.ingest ? { ingest: extra.ingest } : {},
	);
	onTestFinished(() => hf.close());

	const home = tempDir("hf-egress-home-");
	mkdirSync(join(home, ".harnessforce"));
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		JSON.stringify({
			...scenario.config(CONTEXT),
			...(scenario.dropsPresetAfterLogin ? { preset: "team" } : {}),
		}),
	);

	const work = tempDir("hf-egress-work-");
	const allowed = fixtureRepository(
		work,
		"egress-allowed-repo",
		"git@github.com:egress-allowed-owner/egress-allowed-name.git",
		"main",
	);
	const disallowed = fixtureRepository(
		work,
		DISALLOWED_REPOSITORY.directoryName,
		DISALLOWED_REPOSITORY.remote,
		DISALLOWED_REPOSITORY.branch,
	);
	const isAllowed = scenario.location === "allowed";
	return {
		hf,
		home,
		sessionCwd: isAllowed ? allowed : disallowed,
		otherCwd: isAllowed ? disallowed : allowed,
		workDir: work,
	};
}

/** `dropsPresetAfterLogin`の組み合わせで、loginが書いた`config.json`から構成の名前と版だけを消す。 */
export function dropPresetAfterLogin(scenario: EgressScenario, home: string) {
	if (!scenario.dropsPresetAfterLogin) return;
	const path = join(home, ".harnessforce", "config.json");
	const {
		preset: _preset,
		preset_version: _version,
		...rest
	} = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	writeFileSync(path, JSON.stringify(rest));
}
