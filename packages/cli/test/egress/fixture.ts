import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type FakeHarnessforce,
	startFakeHarnessforce,
} from "@harnessforce/test-support/egress/fake-harnessforce";
import type {
	EgressScenario,
	ScenarioContext,
} from "@harnessforce/test-support/egress/scenarios";
import {
	DISALLOWED_REPOSITORY,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { onTestFinished } from "vitest";

// client-collection-control.md「送信の実物の回帰test」: 組み合わせ1つ分の置き場。手元の受け口、端末の選択を書いた一時のhome、
// 許可したrepositoryと許可していないrepository（本物のgit）を作る。CIのtestと、実物のagentで回すscriptが同じものを使う。

export const CONTEXT: ScenarioContext = {
	workspaceId: "ws-egress",
	projectId: "prj-egress",
	repository: "github.com/egress-allowed-owner/egress-allowed-name",
};

function repository(
	parent: string,
	name: string,
	remote: string,
	branch: string,
) {
	const dir = join(parent, name);
	mkdirSync(join(dir, "src"), { recursive: true });
	// 構成のfile。config snapshotは構造だけを送り、本文は送らない。
	for (const name of ["CLAUDE.md", "AGENTS.md"])
		writeFileSync(join(dir, name), `# Rules\n\n${SECRET_SHAPED.password}\n`);
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
	execFileSync("git", ["init", "-q", "-b", branch, dir]);
	git("remote", "add", "origin", remote);
	git(
		"-c",
		"user.name=egress",
		"-c",
		"user.email=egress@example.test",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"egress fixture",
	);
	return dir;
}

export type EgressFixture = {
	hf: FakeHarnessforce;
	home: string;
	// sessionを起動するrepositoryと、作業位置として観測させるもう一方のrepository。
	sessionCwd: string;
	otherCwd: string;
};

export async function egressFixture(
	scenario: EgressScenario,
): Promise<EgressFixture> {
	const hf = await startFakeHarnessforce([
		{
			id: CONTEXT.workspaceId,
			repositories: [
				{
					repository: CONTEXT.repository,
					project_id: CONTEXT.projectId,
					project_key: "EGR",
				},
			],
			content: { prompts: true, modelAndTools: true },
		},
	]);
	onTestFinished(() => hf.close());

	const home = tempDir("hf-egress-home-");
	mkdirSync(join(home, ".harnessforce"));
	writeFileSync(
		join(home, ".harnessforce", "config.json"),
		JSON.stringify(scenario.config(CONTEXT)),
	);

	const work = tempDir("hf-egress-work-");
	const allowed = repository(
		work,
		"egress-allowed-repo",
		"git@github.com:egress-allowed-owner/egress-allowed-name.git",
		"main",
	);
	const disallowed = repository(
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
	};
}
