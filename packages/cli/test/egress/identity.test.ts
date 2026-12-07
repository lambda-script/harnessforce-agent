import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import { describe, expect, it } from "vitest";
import { CONTEXT, type EgressDevice, egressDevice } from "./device.js";
import { fixtureRepository } from "./fixture.js";

// client-collection-control.md「repositoryの同定」: remoteの書き方、rename、forkで、判定が同じrepositoryを見ること。
// 本物のgitのrepositoryで`harnessforce check`と`harnessforce config`を動かして確かめる。

const team = EGRESS_SCENARIOS.find((scenario) => scenario.name === "team");
if (!team) throw new Error("the team scenario is missing");

// renameしたrepository。serverの一覧は、現在の名前と別名をそれぞれ1つの要素として持つ。
const RENAMED = {
	current: "egress-allowed-owner/egress-new-name",
	previous: "egress-allowed-owner/egress-old-name",
};
const inProject = (name: string) => ({
	repository: `github.com/${name}`,
	project_id: CONTEXT.projectId,
	project_key: "EGR",
});

const renamedDevice = () =>
	egressDevice(team, {
		repositories: [inProject(RENAMED.current), inProject(RENAMED.previous)],
	});

async function resultIn(device: EgressDevice, name: string, remote: string) {
	const cwd = fixtureRepository(device.workDir, name, remote, "main");
	const check = await device.run(["check", "--json"], { cwd });
	return (JSON.parse(check.out) as { result: string }).result;
}

describe("identity of a repository", () => {
	it.each([
		["ssh", "git@github.com:egress-allowed-owner/egress-allowed-name.git"],
		["https", "https://github.com/egress-allowed-owner/egress-allowed-name"],
		[
			"upper case",
			"https://github.com/Egress-Allowed-Owner/Egress-Allowed-Name.git",
		],
		[
			"ssh over 443",
			"ssh://git@ssh.github.com:443/egress-allowed-owner/egress-allowed-name.git",
		],
	])("takes a %s remote as the assigned repository", async (name, remote) => {
		const device = await egressDevice(team);
		expect(
			await resultIn(device, `egress-${name.replaceAll(" ", "-")}`, remote),
		).toBe("send");
	});

	it("sends from a remote with the name before or after a rename", async () => {
		const device = await renamedDevice();
		for (const name of [RENAMED.current, RENAMED.previous])
			expect(
				await resultIn(
					device,
					name.replace("/", "-"),
					`git@github.com:${name}.git`,
				),
			).toBe("send");
	});

	it("excludes a remote written in another form than the excluded name", async () => {
		const device = await egressDevice(team);
		const added = await device.run([
			"config",
			"add",
			"exclude-repository",
			"Egress-Allowed-Owner/Egress-Allowed-Name",
		]);
		expect(added.code).toBe(0);
		expect(
			await resultIn(
				device,
				"egress-excluded",
				"https://github.com/egress-allowed-owner/egress-allowed-name.git",
			),
		).toBe("excluded");
	});

	it("does not send from a fork whose upstream is assigned", async () => {
		const device = await egressDevice(team);
		const cwd = fixtureRepository(
			device.workDir,
			"egress-fork",
			"git@github.com:egress-fork-owner/egress-allowed-name.git",
			"main",
		);
		const { execFileSync } = await import("node:child_process");
		execFileSync("git", [
			"-C",
			cwd,
			"remote",
			"add",
			"upstream",
			"git@github.com:egress-allowed-owner/egress-allowed-name.git",
		]);
		const check = await device.run(["check", "--json"], { cwd });
		expect(JSON.parse(check.out)).toMatchObject({ result: "fork_of_assigned" });
	});

	// 除外した名前がrenameの前後のどちらでも、どちらの名前のremoteも除外することが、利用者の期待である。
	// FIXME: 今は除外した名前のremoteだけに効き、もう一方の名前のremoteは`send`になる。`GET /api/v1/repositories`の要素が、
	// 現在の名前と別名を同じrepositoryとして束ねる欄を持たず、端末は2つの名前が同じrepositoryかを確かめられない。
	// serverが欄を足したら、下の`send`を`excluded`に直す。
	it.each([
		[RENAMED.current, RENAMED.previous],
		[RENAMED.previous, RENAMED.current],
	])(
		"excludes only the remote with the excluded name %s, not the other name %s of the repository",
		async (excludedName, otherName) => {
			const device = await renamedDevice();
			const added = await device.run([
				"config",
				"add",
				"exclude-repository",
				excludedName,
			]);
			expect(added.code).toBe(0);
			const resultOf = (name: string) =>
				resultIn(device, name.replace("/", "-"), `git@github.com:${name}.git`);
			expect(await resultOf(excludedName)).toBe("excluded");
			expect(await resultOf(otherName)).toBe("send");
		},
	);
});
