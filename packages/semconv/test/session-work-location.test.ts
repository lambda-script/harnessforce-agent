import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { SessionWorkLocationSchema } from "../src/schemas/session-work-location.js";
import { sessionWorkLocation } from "./support/fixtures.js";

const check = compileSchema(SessionWorkLocationSchema);
const pair = (branch: string) => ({
	repository: "github.com/acme/web",
	branch,
});
const withLocations = (locations: unknown[]) => ({
	...sessionWorkLocation,
	locations,
});
const commit = (sha: string) => ({
	repository: "github.com/acme/web",
	sha,
	observed_at: "2026-12-11T01:02:03.000Z",
});
const withCommits = (commits: unknown[]) => ({
	...sessionWorkLocation,
	commits,
});

describe("session work location", () => {
	it("accepts the example and ten pairs", () => {
		expect(check(sessionWorkLocation)).toBe(true);
		expect(
			check(withLocations(Array.from({ length: 10 }, (_, i) => pair(`b${i}`)))),
		).toBe(true);
	});

	it("accepts commits beside the pairs, up to a hundred", () => {
		expect(check(withCommits([commit("a".repeat(40))]))).toBe(true);
		expect(
			check(
				withCommits(
					Array.from({ length: 100 }, (_, i) =>
						commit(i.toString(16).padStart(40, "0")),
					),
				),
			),
		).toBe(true);
	});

	it.each([
		["no commits in the list", withCommits([])],
		[
			"a hundred and one commits",
			withCommits(
				Array.from({ length: 101 }, (_, i) =>
					commit(i.toString(16).padStart(40, "0")),
				),
			),
		],
		["a short sha", withCommits([commit("abc1234")])],
		[
			"a commit message",
			withCommits([{ ...commit("a".repeat(40)), message: "fix" }]),
		],
		[
			"a commit author",
			withCommits([{ ...commit("a".repeat(40)), author: "ada" }]),
		],
		[
			"a commit without the time it was seen",
			withCommits([{ repository: "github.com/acme/web", sha: "a".repeat(40) }]),
		],
		[
			"commits without pairs",
			{ ...withCommits([commit("a".repeat(40))]), locations: [] },
		],
		["no pairs", withLocations([])],
		[
			"eleven pairs",
			withLocations(Array.from({ length: 11 }, (_, i) => pair(`b${i}`))),
		],
		["a repeated pair", withLocations([pair("main"), pair("main")])],
		["a path", withLocations([{ ...pair("main"), path: "/home/ada/web" }])],
		["a commit", withLocations([{ ...pair("main"), commit: "a".repeat(40) }])],
		[
			"a pair without a branch",
			withLocations([{ repository: "github.com/acme/web" }]),
		],
		["a cwd", { ...sessionWorkLocation, cwd: "/home/ada/web" }],
	])("rejects %s", (_, value) => expect(check(value)).toBe(false));
});

const commit = (sha: string) => ({
	repository: "github.com/acme/web",
	sha,
	observed_at: "2026-09-26T01:00:00Z",
});
const withCommits = (commits: unknown[]) => ({
	...sessionWorkLocation,
	commits,
});

describe("session work location commits", () => {
	it("accepts up to a hundred commits", () => {
		expect(check(withCommits([commit("a".repeat(40))]))).toBe(true);
		expect(
			check(
				withCommits(
					Array.from({ length: 100 }, (_, i) =>
						commit(i.toString(16).padStart(40, "0")),
					),
				),
			),
		).toBe(true);
	});

	it.each([
		["an empty list", []],
		[
			"a hundred and one commits",
			Array.from({ length: 101 }, (_, i) =>
				commit(i.toString(16).padStart(40, "0")),
			),
		],
		["a short sha", [commit("abc1234")]],
		["a commit message", [{ ...commit("a".repeat(40)), message: "fix" }]],
		["an author", [{ ...commit("a".repeat(40)), author: "ada" }]],
		[
			"an offset-less time",
			[{ ...commit("a".repeat(40)), observed_at: "2026-09-26T01:00:00" }],
		],
	])("rejects %s", (_, commits) =>
		expect(check(withCommits(commits))).toBe(false),
	);
});
