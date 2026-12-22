import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	answerOf,
	ingestPathProblems,
} from "../scripts/check-ingest-paths.mjs";
import {
	hookIngestPaths,
	ingestPathsOf,
	releasedIngestPaths,
	shippedPathsOf,
} from "../scripts/ingest-paths.mjs";

const BASE = "https://ingest.example.test";

// 受け口のあるpathへのGETに405、無いpathに404を返すingest。
const ingest = (served: readonly string[], unserved = 404) => {
	const requests: { url: string; init: RequestInit }[] = [];
	return {
		requests,
		fetchImpl: async (url: URL, init: RequestInit) => {
			requests.push({ url: url.href, init });
			return new Response(null, {
				status: served.includes(url.pathname) ? 405 : unserved,
			});
		},
		wait: async () => {},
	};
};

describe("paths a release sends to", () => {
	it("reads IngestPath, including the paths added after the first release", () => {
		expect(hookIngestPaths()).toEqual(
			expect.arrayContaining([
				"v1/sessions",
				"v1/sessions/waits",
				"v1/sessions/turns",
				"v1/imports/sessions",
			]),
		);
	});

	it("reads every member of the union and nothing after it", () =>
		expect(
			ingestPathsOf(
				'export type IngestPath =\n\t| "v1/a"\n\t| "v1/b/c";\nexport type Other = "v1/d";',
			),
		).toEqual(["v1/a", "v1/b/c"]));

	it("fails when IngestPath can no longer be read", () =>
		expect(() => ingestPathsOf("export const PATHS = [];")).toThrow(
			"could not read IngestPath",
		));

	it("finds the ingest paths in built code and leaves out the Read API", () =>
		expect(
			shippedPathsOf(
				'post(base, "v1/recordings"); post(`/v1/logs`); get(\'/api/v1/sessions\'); get("api/v1/issues");',
			),
		).toEqual(["v1/recordings", "v1/logs"]));
});

describe("paths read from the build output", () => {
	const directories: string[] = [];
	afterEach(() => {
		for (const directory of directories.splice(0))
			rmSync(directory, { recursive: true });
	});
	const buildOf = (files: Record<string, string>) => {
		const directory = mkdtempSync(join(tmpdir(), "hf-build-output-"));
		directories.push(directory);
		for (const [name, code] of Object.entries(files)) {
			const path = join(directory, name);
			mkdirSync(join(path, ".."), { recursive: true });
			writeFileSync(path, code);
		}
		return pathToFileURL(`${directory}/`);
	};

	it("adds the paths of the CLI and the plugin that IngestPath does not have", () => {
		const paths = releasedIngestPaths(
			buildOf({
				"packages/cli/dist/chunks/send.js": 'post("v1/only-in-cli")',
				"packages/cli/dist/send.js.map": '"v1/not-code"',
				"plugins/harnessforce/dist/npm/scripts/hook.cjs":
					'post("v1/only-in-plugin"); post("v1/sessions")',
			}),
		);
		expect(paths).toEqual(
			[...hookIngestPaths(), "v1/only-in-cli", "v1/only-in-plugin"].sort(),
		);
	});

	it("fails when one of the two outputs has no ingest path", () =>
		expect(() =>
			releasedIngestPaths(
				buildOf({
					"packages/cli/dist/bin.js": 'post("v1/sessions")',
					"plugins/harnessforce/dist/npm/hook.cjs": "",
				}),
			),
		).toThrow("no ingest path found in plugins/harnessforce/dist/npm"));
});

describe("check that the server accepts every path", () => {
	it.each([
		[404, "missing"],
		[405, "served"],
		[204, "served"],
		[401, "unknown"],
		[302, "unknown"],
		[503, "unknown"],
	])("reads HTTP %i as %s", (status, answer) =>
		expect(answerOf(status)).toBe(answer),
	);

	it("passes when the server accepts all paths", async () =>
		expect(
			await ingestPathProblems(
				["v1/a", "v1/b"],
				BASE,
				ingest(["/v1/a", "/v1/b"]),
			),
		).toEqual([]));

	it("names the one path the server does not accept", async () =>
		expect(
			await ingestPathProblems(["v1/a", "v1/b"], BASE, ingest(["/v1/a"])),
		).toEqual([`${BASE} does not accept /v1/b, which this release sends to`]));

	it("does not pass a path it could not decide", async () =>
		expect(
			await ingestPathProblems(["v1/a"], BASE, {
				...ingest([]),
				fetchImpl: async (url: URL) => {
					if (url.pathname === "/v1/a") throw new TypeError("fetch failed");
					return new Response(null, { status: 404 });
				},
			}),
		).toEqual([`could not tell whether ${BASE} accepts /v1/a (TypeError)`]));

	it("fails when the server answers the same for a path that does not exist", async () => {
		const problems = await ingestPathProblems(
			["v1/a"],
			BASE,
			ingest(["/v1/a"], 405),
		);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("cannot tell which paths it accepts");
	});

	it("sends only GET requests without a body or credentials", async () => {
		const server = ingest(["/v1/a"]);
		await ingestPathProblems(["v1/a"], BASE, server);
		expect(server.requests.length).toBeGreaterThan(0);
		for (const { init } of server.requests) {
			expect(init.method).toBe("GET");
			expect(init.body).toBeUndefined();
			expect(init.headers).toBeUndefined();
		}
	});
});
