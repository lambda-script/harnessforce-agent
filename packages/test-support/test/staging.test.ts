import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
	type FakeHarnessforce,
	startFakeHarnessforce,
} from "../src/egress/fake-harnessforce.js";
import { type Receiver, startReceiver } from "../src/egress/receiver.js";
import {
	readBackProblems,
	relayTo,
	sendingProblems,
	stagingFrom,
} from "../src/egress/staging.js";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});

const KEY = "hf_ik_stg_secret";
const accepted = (path: string, sent = 1) => ({
	path,
	sent,
	status: 200,
	answer: JSON.stringify({ accepted: sent, rejected: [] }),
});

describe("staging secrets", () => {
	it("names every missing secret and no value", () => {
		expect(() => stagingFrom({})).toThrow(
			"missing secrets: HARNESSFORCE_STG_INGEST_KEY, HARNESSFORCE_STG_API_TOKEN",
		);
		expect(() =>
			stagingFrom({
				HARNESSFORCE_STG_INGEST_KEY: KEY,
				HARNESSFORCE_STG_API_TOKEN: "",
			}),
		).toThrow(/^missing secrets: HARNESSFORCE_STG_API_TOKEN$/);
	});
});

describe("relay to staging", () => {
	const start = async (): Promise<{
		staging: Receiver;
		device: FakeHarnessforce;
		relay: ReturnType<typeof relayTo>;
	}> => {
		const staging = await startReceiver();
		const relay = relayTo({ ingest: staging.url, ingestKey: KEY });
		const device = await startFakeHarnessforce(
			[{ id: "ws-a", repositories: [] }],
			{ ingest: relay.respond },
		);
		closers.push(staging.close, device.close);
		return { staging, device, relay };
	};

	it("passes the bytes on unchanged with the staging key, and returns the answer", async () => {
		const { staging, device, relay } = await start();
		staging.respond(() => ({ status: 202, body: "stg" }));
		const body = gzipSync(Buffer.from([0, 255, 128, 10]));
		const response = await fetch(`${device.ingestEndpoint}/v1/logs`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${device.ingestKey("ws-a")}`,
				"content-type": "application/x-protobuf",
				"content-encoding": "gzip",
			},
			body,
		});
		expect([response.status, await response.text()]).toEqual([202, "stg"]);
		const [request] = staging.requests;
		expect(request?.bytes.equals(body)).toBe(true);
		expect(request?.headers).toMatchObject({
			authorization: `Bearer ${KEY}`,
			"content-type": "application/x-protobuf",
			"content-encoding": "gzip",
		});
		expect(relay.relayed).toEqual([
			{ path: "/v1/logs", sent: undefined, status: 202, answer: "stg" },
		]);
	});

	it("does not relay a request without the device's key", async () => {
		const { staging, device } = await start();
		const response = await fetch(`${device.ingestEndpoint}/v1/sessions`, {
			method: "POST",
			body: "[]",
		});
		expect(response.status).toBe(401);
		expect(staging.requests).toEqual([]);
	});

	it("records that staging did not answer", async () => {
		const { staging, device, relay } = await start();
		await staging.close();
		const response = await fetch(`${device.ingestEndpoint}/v1/sessions`, {
			method: "POST",
			headers: { authorization: `Bearer ${device.ingestKey("ws-a")}` },
			body: "[{}]",
		});
		expect(response.status).toBe(502);
		expect(sendingProblems(["v1/sessions"], relay.relayed)).toEqual([
			"staging did not answer /v1/sessions (TypeError)",
		]);
	});
});

describe("what staging accepted", () => {
	it("passes when every path was sent and accepted", () =>
		expect(
			sendingProblems(
				["v1/a", "v1/b"],
				[
					accepted("/v1/a", 3),
					accepted("/v1/b"),
					{ path: "/v1/logs", sent: undefined, status: 200, answer: "" },
				],
			),
		).toEqual([]));

	it("names a path that was never sent", () =>
		expect(sendingProblems(["v1/a", "v1/b"], [accepted("/v1/a")])).toEqual([
			"nothing was sent to /v1/b",
		]));

	it("names a path staging does not have", () =>
		expect(
			sendingProblems(
				["v1/a"],
				[{ path: "/v1/a", sent: 1, status: 404, answer: "not found" }],
			),
		).toEqual(["staging answered HTTP 404 to /v1/a: not found"]));

	it.each([
		{ accepted: 1, rejected: [{ index: 1 }] },
		{ accepted: 1, rejected: [] },
		{ accepted: 2 },
	])("names a path whose items were not all accepted: %j", (result) =>
		expect(
			sendingProblems(
				["v1/a"],
				[
					{
						path: "/v1/a",
						sent: 2,
						status: 200,
						answer: JSON.stringify(result),
					},
				],
			),
		).toHaveLength(1),
	);
});

describe("reading back from staging", () => {
	const SESSIONS = [
		{ agent: "claude_code", sessionId: "s1" },
		{ agent: "codex", sessionId: "s2" },
	];
	const STAGING = { web: "https://stg.example.test", apiToken: "token" };
	const since = new Date("2026-12-22T00:00:00Z");
	const item = (agent: string, id: string) => ({ agent, agent_session_id: id });
	const read = (answers: (url: URL, call: number) => Response) => {
		const waits: number[] = [];
		let calls = 0;
		return {
			waits,
			problems: readBackProblems(SESSIONS, since, STAGING, {
				fetchImpl: async (url) => {
					calls += 1;
					return answers(url, calls);
				},
				wait: async (ms) => waits.push(ms),
			}),
		};
	};

	it("passes when the list has every session, over several pages", async () => {
		const { problems, waits } = read((url) =>
			url.searchParams.get("cursor") === "next"
				? Response.json({ items: [item("codex", "s2")], next_cursor: null })
				: Response.json({
						items: [item("claude_code", "s1")],
						next_cursor: "next",
					}),
		);
		expect(await problems).toEqual([]);
		expect(waits).toEqual([]);
	});

	it("waits for a session that appears later", async () => {
		const { problems, waits } = read((_url, call) =>
			Response.json({
				items: call < 3 ? [] : [item("claude_code", "s1"), item("codex", "s2")],
				next_cursor: null,
			}),
		);
		expect(await problems).toEqual([]);
		expect(waits).toHaveLength(2);
	});

	it("names the session staging never lists", async () => {
		const { problems } = read(() =>
			Response.json({
				// 同じidでも、別のagentのsessionは送ったものではない。
				items: [item("claude_code", "s1"), item("claude_code", "s2")],
				next_cursor: null,
			}),
		);
		expect(await problems).toEqual([
			"staging does not list the codex session s2",
		]);
	});

	it("fails with the reason when the API keeps failing", async () => {
		const { problems } = read(() => new Response(null, { status: 503 }));
		expect(await problems).toEqual([
			"staging does not list the claude_code session s1 (HTTP 503)",
			"staging does not list the codex session s2 (HTTP 503)",
		]);
	});

	it.each([401, 403])(
		"stops at once when staging refuses the token (HTTP %i)",
		async (status) => {
			const { problems, waits } = read(() => new Response(null, { status }));
			expect(await problems).toEqual([
				expect.stringMatching(
					/refused HARNESSFORCE_STG_API_TOKEN .*expires after 1 hour/,
				),
			]);
			expect(waits).toEqual([]);
		},
	);
});
