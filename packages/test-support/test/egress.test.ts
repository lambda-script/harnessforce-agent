import { afterEach, describe, expect, it } from "vitest";
import {
	type FakeHarnessforce,
	startFakeHarnessforce,
} from "../src/egress/fake-harnessforce.js";
import {
	logsPayload,
	metricsPayload,
	tracesPayload,
} from "../src/egress/otlp-payload.js";
import {
	BODY_MARKERS,
	DISALLOWED_MARKERS,
	findLeaks,
	SECRET_MARKERS,
	UNKNOWN_MARKERS,
} from "../src/egress/sensitive.js";

let fake: FakeHarnessforce | undefined;
afterEach(async () => {
	await fake?.close();
	fake = undefined;
});

const start = async () => {
	fake = await startFakeHarnessforce([
		{
			id: "ws-a",
			repositories: [
				{ repository: "github.com/o/n", project_id: "p1", project_key: "ENG" },
			],
			issues: [{ identifier: "ENG-1", projectKey: "ENG" }],
		},
		{ id: "ws-b", repositories: [{ repository: "github.com/o/old" }] },
	]);
	return fake;
};

const post = (url: string, key: string | undefined, body: unknown) =>
	fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			...(key ? { authorization: `Bearer ${key}` } : {}),
		},
		body: JSON.stringify(body),
	});

describe("egress fixture", () => {
	it("finds every kind of marker in the synthetic OTLP payloads", async () => {
		const { receiver, ingestEndpoint, ingestKey } = await start();
		const options = { sessionId: "s1" };
		await post(
			`${ingestEndpoint}/v1/logs`,
			ingestKey("ws-a"),
			logsPayload(options),
		);
		await post(
			`${ingestEndpoint}/v1/traces`,
			ingestKey("ws-a"),
			tracesPayload(options),
		);
		await post(
			`${ingestEndpoint}/v1/metrics`,
			ingestKey("ws-a"),
			metricsPayload(options),
		);

		const found = (markers: readonly string[]) =>
			new Set(findLeaks(receiver.requests, markers).map((leak) => leak.marker));
		expect(found(SECRET_MARKERS)).toEqual(new Set(SECRET_MARKERS));
		expect(found(BODY_MARKERS)).toEqual(new Set(BODY_MARKERS));
		expect(found(UNKNOWN_MARKERS)).toEqual(new Set(UNKNOWN_MARKERS));
		expect(found(DISALLOWED_MARKERS)).toEqual(new Set(DISALLOWED_MARKERS));
	});

	it("reports no leak for a request without markers", async () => {
		const { receiver, ingestEndpoint, ingestKey } = await start();
		await post(`${ingestEndpoint}/v1/sessions`, ingestKey("ws-a"), {
			items: [],
		});
		expect(
			findLeaks(receiver.requests, [...SECRET_MARKERS, ...BODY_MARKERS]),
		).toEqual([]);
	});

	it("separates the ingest requests of each workspace by key", async () => {
		const hf = await start();
		await post(`${hf.ingestEndpoint}/v1/sessions`, hf.ingestKey("ws-a"), {});
		const noKey = await post(`${hf.ingestEndpoint}/v1/sessions`, undefined, {});
		expect(noKey.status).toBe(401);
		expect(hf.ingestRequests("ws-a")).toHaveLength(1);
		expect(hf.ingestRequests("ws-b")).toHaveLength(0);
		expect(hf.allIngestRequests()).toHaveLength(2);
	});

	it("answers the read API per workspace, with and without project fields", async () => {
		const hf = await start();
		const read = async (workspaceId: string, path: string) => {
			const response = await fetch(`${hf.url}${path}`, {
				headers: { authorization: `Bearer hf_at_${workspaceId}_egress` },
			});
			return { status: response.status, body: await response.json() };
		};
		expect((await read("ws-a", "/api/v1/repositories")).body).toEqual({
			items: [
				{ repository: "github.com/o/n", project_id: "p1", project_key: "ENG" },
			],
			next_cursor: null,
		});
		expect((await read("ws-b", "/api/v1/repositories")).body).toEqual({
			items: [{ repository: "github.com/o/old" }],
			next_cursor: null,
		});
		expect((await read("ws-a", "/api/v1/issues/ENG-1")).body).toMatchObject({
			project: { key: "ENG" },
		});
		expect((await read("ws-a", "/api/v1/issues/ENG-9")).status).toBe(404);
		hf.workspace("ws-a").isRevoked = true;
		expect((await read("ws-a", "/api/v1/repositories")).status).toBe(401);
	});

	it("issues the credentials of the workspace the login code names", async () => {
		const hf = await start();
		const response = await post(`${hf.url}/api/v1/cli/credentials`, undefined, {
			code: hf.loginCode("ws-b"),
		});
		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			workspace_id: "ws-b",
			ingest_key: hf.ingestKey("ws-b"),
			ingest_endpoint: hf.ingestEndpoint,
		});
	});
});
