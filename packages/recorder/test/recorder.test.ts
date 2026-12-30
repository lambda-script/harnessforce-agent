import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	DEFAULT_RECORDING_CONFIG,
	type RecordingConfig,
} from "../src/config.js";
import { RRWEB_VERSION_TAG } from "../src/format.js";
import {
	MAX_CONSOLE_EVENTS,
	MAX_CONSOLE_VALUE_LENGTH,
} from "../src/init-script.js";
import { attachRecorder, isRrwebWorkerViolation } from "../src/recorder.js";
import { launchChromium } from "./browser.js";
import { type Fixture, type Route, serve } from "./fixture-server.js";

const FULL_SNAPSHOT = 2;
const CANVAS_MUTATION = 9;
const SECRETS = {
	email: "typed-email-4f1a@example.com",
	password: "typed-password-9c2b",
	search: "typed-search-77d0",
	tel: "typed-tel-0123456789",
	url: "https://typed-url-31e8.example.com",
	number: "424242424",
	text: "typed-text-b6a5",
	textarea: "typed-textarea-e0c3",
	prefilled: "prefilled-value-5d9f",
};
const STRICT_CSP = "default-src 'self'; script-src 'self'; worker-src 'self'";

const page = (title: string, body: string) =>
	`<!doctype html><title>${title}</title><body>${body}</body>`;

let browser: Browser;
let fixtures: Fixture[] = [];
let directories: string[] = [];

afterEach(async () => {
	await Promise.all(fixtures.map((fixture) => fixture.close()));
	await Promise.all(
		directories.map((directory) => rm(directory, { recursive: true })),
	);
	fixtures = [];
	directories = [];
});

async function record(
	config: Partial<RecordingConfig>,
	journey: (
		context: Awaited<ReturnType<Browser["newContext"]>>,
	) => Promise<void>,
) {
	const directory = await mkdtemp(
		join(process.env.TMPDIR ?? tmpdir(), "recorder-"),
	);
	directories.push(directory);
	const context = await browser.newContext();
	const recorder = await attachRecorder(context, {
		...DEFAULT_RECORDING_CONFIG,
		...config,
	});
	await journey(context);
	const files = await recorder.finish({ directory, name: "journey" });
	await context.close();
	const text = gunzipSync(await readFile(files.recordingPath)).toString();
	const events = text
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as { type: number; data: unknown });
	return { ...files, text, events };
}

async function frameApp(label: string) {
	const fixture = await serve(() => ({
		"/outer": { body: page(label, `<p>${label} frame text</p>`) },
	}));
	fixtures.push(fixture);
	return fixture;
}

async function app(
	csp?: string,
	frames: { allowed?: string; other?: string } = {},
) {
	const fixture = await serve(() => ({
		"/signin": {
			csp,
			body: page(
				"Sign in",
				`<form action="/table"><input name="email" type="email">
				<input name="password" type="password"><input name="q" type="search">
				<input name="phone" type="tel"><input name="site" type="url">
				<input name="count" type="number"><input name="name" type="text">
				<textarea name="memo"></textarea>
				<input name="prefilled" value="${SECRETS.prefilled}">
				<button>Sign in</button></form>`,
			),
		},
		"/table": {
			csp,
			body: page(
				"Table",
				`<p>Table page</p><div id="host"></div><a href="/detail">Detail</a>
				<canvas id="paint" width="40" height="20"></canvas>
				<p class="card">Card number 4111</p><p class="secret-note">Block me</p>
				<iframe src="/frame"></iframe>
				${frames.allowed ? `<iframe src="${frames.allowed}/outer"></iframe>` : ""}
				${frames.other ? `<iframe src="${frames.other}/outer"></iframe>` : ""}
				<script src="/table.js"></script>`,
			),
		},
		"/table.js": {
			contentType: "text/javascript",
			body: `const root = document.getElementById("host").attachShadow({ mode: "open" });
				root.innerHTML = "<p>Inside open shadow root</p>";
				const context = document.getElementById("paint").getContext("2d");
				context.fillStyle = "red";
				setInterval(() => context.fillRect(Math.random() * 20, 0, 10, 10), 100);`,
		},
		"/frame": { body: page("Frame", "<p>Same origin frame text</p>") },
		"/detail": { csp, body: page("Detail", "<p>Detail page</p>") },
	}));
	fixtures.push(fixture);
	return fixture;
}

// CIの遅いrunnerでは、Chromeの起動が10秒を、起動直後の最初の録画が数秒を使う。どちらもtestの時間に含めない。
const BROWSER_WARM_UP_TIMEOUT_MS = 60_000;

beforeAll(async () => {
	browser = await launchChromium();
	const { origin } = await app();
	await record({}, async (context) => {
		await (await context.newPage()).goto(`${origin}/signin`);
	});
}, BROWSER_WARM_UP_TIMEOUT_MS);
afterAll(() => browser.close());

describe("recorder", () => {
	it("records a full snapshot of every page under a strict CSP without a CSP violation in the verification", async () => {
		const { origin } = await app(STRICT_CSP);
		const violations: string[] = [];
		const { events, text } = await record({}, async (context) => {
			const tab = await context.newPage();
			tab.on("console", (message) => {
				if (message.type() === "error") violations.push(message.text());
			});
			tab.on("pageerror", (error) => violations.push(error.message));
			await tab.goto(`${origin}/signin`);
			await tab.getByRole("button").click();
			await tab.waitForURL("**/table**");
			await tab.getByRole("link").click();
			await tab.waitForURL("**/detail");
		});

		expect(events.filter((e) => e.type === FULL_SNAPSHOT)).toHaveLength(3);
		expect(text).toContain("Table page");
		expect(text).toContain("Detail page");
		expect(violations).toEqual([]);
	});

	it("does not put what was typed into any input in the recording", async () => {
		const { origin } = await app();
		const { text } = await record({}, async (context) => {
			const tab = await context.newPage();
			await tab.goto(`${origin}/signin`);
			await tab.fill("[name=email]", SECRETS.email);
			await tab.fill("[name=password]", SECRETS.password);
			await tab.fill("[name=q]", SECRETS.search);
			await tab.fill("[name=phone]", SECRETS.tel);
			await tab.fill("[name=site]", SECRETS.url);
			await tab.fill("[name=count]", SECRETS.number);
			await tab.fill("[name=name]", SECRETS.text);
			await tab.fill("[name=memo]", SECRETS.textarea);
			await tab.keyboard.type("");
		});

		for (const secret of Object.values(SECRETS))
			expect(text).not.toContain(secret);
		expect(text).toContain("Sign in");
	});

	async function visitTable(
		origin: string,
		config: Partial<RecordingConfig>,
		extra?: (tab: Page) => Promise<void>,
	) {
		return record(config, async (context) => {
			const tab = await context.newPage();
			await tab.goto(`${origin}/table`);
			await tab.waitForTimeout(600);
			await extra?.(tab);
		});
	}

	it("records an open shadow root and a same-origin iframe by default", async () => {
		const { origin } = await app();
		const { text, events } = await visitTable(origin, {});
		expect(text).toContain("Inside open shadow root");
		expect(text).toContain("Same origin frame text");
		// 子のframeが自分でも録ると、同じ中身が二重になる。
		expect(events.filter((e) => e.type === FULL_SNAPSHOT)).toHaveLength(1);
	});

	it("records no cross-origin iframe unless its origin is listed", async () => {
		const { origin } = await app();
		const other = await frameApp("Other");
		const { origin: otherOrigin } = other;
		const withFrame = await app(undefined, { other: otherOrigin });
		const { text } = await visitTable(withFrame.origin, {});
		expect(text).not.toContain("Other frame text");
		expect(text).toContain("Table page");
		expect(origin).not.toBe(otherOrigin);
	});

	it("records only the cross-origin iframes whose origin is listed", async () => {
		const allowed = await frameApp("Allowed");
		const other = await frameApp("Other");
		const { origin } = await app(undefined, {
			allowed: allowed.origin,
			other: other.origin,
		});
		const { text } = await visitTable(origin, {
			crossOriginFrames: [allowed.origin],
		});
		expect(text).toContain("Allowed frame text");
		expect(text).not.toContain("Other frame text");
		expect(text).toContain("Same origin frame text");
	});

	it("does not record the canvas by default", async () => {
		const { origin } = await app();
		const { events, metadata } = await visitTable(origin, {});
		expect(
			events.some(
				(e) => (e.data as { source?: number })?.source === CANVAS_MUTATION,
			),
		).toBe(false);
		expect(metadata.canvas).toBe("off");
	});

	it("records the canvas when the repository asks for it", async () => {
		const { origin } = await app();
		const { events, metadata } = await visitTable(origin, { canvas: true });
		expect(
			events.some(
				(e) => (e.data as { source?: number })?.source === CANVAS_MUTATION,
			),
		).toBe(true);
		expect(metadata.canvas).toBe("recorded");
	});

	it("marks the recording blocked_by_csp when the page's CSP stops the canvas worker, and leaves the CSP in place", async () => {
		const { origin } = await app(STRICT_CSP);
		const errors: string[] = [];
		const { metadata } = await visitTable(
			origin,
			{ canvas: true },
			async (tab) => {
				tab.on("console", (message) => errors.push(message.text()));
			},
		);
		expect(metadata.canvas).toBe("blocked_by_csp");
		expect(errors.filter((text) => !isRrwebWorkerViolation(text))).toEqual([]);
	});

	it("blocks and masks the elements the repository lists", async () => {
		const { origin } = await app();
		const { text } = await visitTable(origin, {
			mask: [".card"],
			block: [".secret-note"],
		});
		expect(text).not.toContain("Card number 4111");
		expect(text).not.toContain("Block me");
		expect(text).toContain("Table page");
	});

	it("leaves window.fetch and XMLHttpRequest native", async () => {
		const { origin } = await app();
		let natives: boolean[] = [];
		await visitTable(origin, {}, async (tab) => {
			natives = await tab.evaluate(() =>
				[
					window.fetch,
					XMLHttpRequest.prototype.open,
					XMLHttpRequest.prototype.send,
				].map((fn) =>
					/\[native code\]/.test(Function.prototype.toString.call(fn)),
				),
			);
		});
		expect(natives).toEqual([true, true, true]);
	});

	it("writes the recording as gzipped NDJSON next to its metadata", async () => {
		const { origin } = await app();
		const { metadata, events, recordingPath, metadataPath } = await visitTable(
			origin,
			{},
		);
		expect(recordingPath.endsWith("journey.rrweb.ndjson.gz")).toBe(true);
		expect(JSON.parse(await readFile(metadataPath, "utf8"))).toEqual(metadata);
		expect(metadata.eventCount).toBe(events.length);
		const installedPackageJson = join(
			dirname(createRequire(import.meta.url).resolve("@rrweb/record")),
			"..",
			"package.json",
		);
		expect(metadata.rrwebVersion).toBe(
			JSON.parse(await readFile(installedPackageJson, "utf8")).version,
		);
		expect(metadata.tooLarge).toBe(false);
		const times = events.map(
			(event) => (event as unknown as { timestamp: number }).timestamp,
		);
		expect(metadata.startedAt).toBe(new Date(Math.min(...times)).toISOString());
		expect(metadata.endedAt).toBe(new Date(Math.max(...times)).toISOString());
		expect(metadata.notRecorded).toEqual(["canvas", "cross_origin_iframe"]);
	});

	const versionEvents = (events: { type: number; data: unknown }[]) =>
		events.filter(
			(event) => (event.data as { tag?: string }).tag === RRWEB_VERSION_TAG,
		);

	it("starts the recording with one event that names the rrweb version, however many pages it has", async () => {
		const { origin } = await app();
		const { events, metadata } = await record({}, async (context) => {
			await (await context.newPage()).goto(`${origin}/signin`);
			await (await context.newPage()).goto(`${origin}/detail`);
		});
		const times = events.map(
			(event) => (event as unknown as { timestamp: number }).timestamp,
		);

		expect(events[0]).toEqual({
			type: 5,
			data: {
				tag: "harnessforce:rrweb-version",
				payload: { version: metadata.rrwebVersion },
			},
			timestamp: Math.min(...times),
		});
		expect(versionEvents(events)).toHaveLength(1);
	});

	it("names the rrweb version in a recording of a journey that loaded no page", async () => {
		const { events, metadata } = await record({}, async () => {});

		expect(versionEvents(events)).toHaveLength(1);
		expect(events).toHaveLength(1);
		expect(metadata.eventCount).toBe(1);
		expect(metadata.startedAt).toBe(metadata.endedAt);
		expect(events[0]).toHaveProperty(
			"timestamp",
			Date.parse(metadata.startedAt),
		);
	});
});

const PLUGIN = 6;
const CONSOLE = "rrweb/console@1";
const NETWORK = "rrweb/network@1";

type ConsoleLog = { level: string; trace: string[]; payload: string[] };
type NetworkData = { requests: Record<string, unknown>[] };

function pluginPayloads<T>(
	events: { type: number; data: unknown }[],
	name: string,
): T[] {
	return events
		.filter((event) => event.type === PLUGIN)
		.map((event) => event.data as { plugin: string; payload: T })
		.filter((data) => data.plugin === name)
		.map((data) => data.payload);
}

const requestsOf = (events: { type: number; data: unknown }[]) =>
	pluginPayloads<NetworkData>(events, NETWORK).flatMap((data) => data.requests);

const script = (body: string): Route => ({
	contentType: "text/javascript",
	body,
});

describe("console and requests", () => {
	async function visit(
		routes: (origin: string) => Record<string, Route>,
		config: Partial<RecordingConfig> = {},
	) {
		const fixture = await serve(routes);
		fixtures.push(fixture);
		return record(config, async (context) => {
			const tab = await context.newPage();
			await tab.goto(`${fixture.origin}/`);
			await tab.waitForFunction("window.done === true");
			// PerformanceObserverは、requestの完了より後の別のtaskで届ける。
			await tab.waitForTimeout(300);
		});
	}

	it("records the console and the uncaught errors of the page's first script with its trace", async () => {
		const { events } = await visit(() => ({
			"/": { body: page("Logs", `<script src="/first.js"></script>`) },
			"/first.js": script(`console.log("first log");
				console.warn("first warning");
				console.error("first error");
				Promise.reject(new Error("first rejection"));
				setTimeout(() => { window.done = true; }, 50);
				throw new Error("first exception");`),
		}));
		const logs = pluginPayloads<ConsoleLog>(events, CONSOLE);

		for (const [level, message] of [
			["log", "first log"],
			["warn", "first warning"],
			["error", "first error"],
			["error", "first exception"],
			["error", "first rejection"],
		] as const) {
			const log = logs.find((entry) => entry.payload.join().includes(message));
			expect(log?.level).toBe(level);
			expect(log?.trace[0]).toMatch(/\/first\.js:\d+:\d+/);
		}
		expect(logs).toHaveLength(5);
	});

	it("records requests without their query, fragment, headers or bodies", async () => {
		const { events, text } = await visit(() => ({
			"/": { body: page("Requests", `<script src="/send.js"></script>`) },
			"/send.js": script(`const secret = ["sent", "secret", "8d2f"].join("-");
				const options = { method: "POST", headers: { "x-token": secret }, body: secret };
				const xhr = new XMLHttpRequest();
				const sent = new Promise((resolve) => xhr.addEventListener("loadend", resolve));
				xhr.open("POST", "/api/xhr?token=" + secret + "#" + secret);
				xhr.setRequestHeader("x-token", secret);
				xhr.send(secret);
				Promise.all([
					fetch("/api/fetch?token=" + secret + "#" + secret, options).then((r) => r.text()),
					sent,
				]).then(() => { window.done = true; });`),
			"/api/fetch": { body: "ok" },
			"/api/xhr": { body: "ok" },
		}));
		const requests = requestsOf(events).filter((request) =>
			String(request.name).includes("/api/"),
		);

		expect(requests.map((request) => request.name)).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/\/api\/fetch$/),
				expect.stringMatching(/\/api\/xhr$/),
			]),
		);
		for (const request of requests)
			expect(
				Object.keys(request).filter((key) => /headers|body/i.test(key)),
			).toEqual([]);
		expect(text).not.toContain("sent-secret-8d2f");
	});

	it("records the status of a request that fails with 404", async () => {
		const { events } = await visit(() => ({
			"/": { body: page("Missing", `<script src="/send.js"></script>`) },
			"/send.js": script(
				`fetch("/missing").then(() => { window.done = true; });`,
			),
		}));
		expect(requestsOf(events)).toContainEqual(
			expect.objectContaining({
				name: expect.stringMatching(/\/missing$/),
				status: 404,
			}),
		);
	});

	it("cuts a console value at the limit and stops after the limit of one page, errors included", async () => {
		const { events } = await visit(() => ({
			"/": { body: page("Flood", `<script src="/flood.js"></script>`) },
			"/flood.js": script(`console.log("x".repeat(5000));
				for (let i = 0; i < 1100; i++) console.log("line " + i);
				setTimeout(() => { window.done = true; }, 50);
				throw new Error("after the limit");`),
		}));
		const logs = pluginPayloads<ConsoleLog>(events, CONSOLE);

		expect(logs).toHaveLength(MAX_CONSOLE_EVENTS);
		expect(logs[0]?.payload[0]).toHaveLength(MAX_CONSOLE_VALUE_LENGTH);
		expect(JSON.stringify(logs.at(-1))).toContain("reached the threshold");
		expect(JSON.stringify(logs)).not.toContain("after the limit");
	});

	it("tells that the limit is reached when errors fill part of it", async () => {
		const { events } = await visit(() => ({
			"/": { body: page("Mixed", `<script src="/mixed.js"></script>`) },
			"/mixed.js": script(`Promise.reject(new Error("early rejection"));
				setTimeout(() => {
					for (let i = 0; i < 1100; i++) console.log("line " + i);
					window.done = true;
				}, 50);
				throw new Error("early exception");`),
		}));
		const logs = pluginPayloads<ConsoleLog>(events, CONSOLE);

		expect(logs).toHaveLength(MAX_CONSOLE_EVENTS);
		expect(JSON.stringify(logs.at(-1))).toContain("reached the threshold");
	});

	it("records a console call and a rejection whose value cannot be serialized", async () => {
		const { events } = await visit(() => ({
			"/": { body: page("Symbols", `<script src="/symbol.js"></script>`) },
			"/symbol.js": script(`console.log("with symbol", Symbol("id"));
				Promise.reject(Symbol("reason"));
				setTimeout(() => { window.done = true; }, 50);`),
		}));
		const logs = pluginPayloads<ConsoleLog>(events, CONSOLE);

		expect(logs.map((log) => [log.level, ...log.payload])).toEqual([
			["log", '"with symbol"', "[unserializable]"],
			["error", '"Uncaught (in promise)"', "[unserializable]"],
		]);
	});

	it("records no console or request of an iframe, even of a listed origin", async () => {
		const framed = await serve(() => ({
			"/outer": {
				body: page(
					"Framed",
					`<p>Listed frame</p><script src="/in.js"></script>`,
				),
			},
			"/in.js": script(`console.log("inside cross-origin frame");
				fetch("/from-cross-origin-frame");`),
		}));
		fixtures.push(framed);
		const { events, text } = await visit(
			() => ({
				"/": {
					body: page("Parent", `<script src="/parent.js"></script>`),
				},
				// 親のloadの後にiframeを足す。子が親より先に録り始めると、子の中身が録画に入らないことがある。
				"/parent.js":
					script(`window.addEventListener("load", () => setTimeout(async () => {
					for (const src of ["/same", "${framed.origin}/outer"]) {
						const frame = document.createElement("iframe");
						frame.src = src;
						const loaded = new Promise((resolve) => frame.addEventListener("load", resolve));
						document.body.append(frame);
						await loaded;
					}
					setTimeout(() => { window.done = true; }, 200);
				}, 100));`),
				"/same": {
					body: page("Same", `<script src="/same.js"></script>`),
				},
				"/same.js": script(`console.log("inside same-origin frame");
					fetch("/from-same-origin-frame");`),
			}),
			{ crossOriginFrames: [framed.origin] },
		);

		expect(text).toContain("Listed frame");
		expect(pluginPayloads<ConsoleLog>(events, CONSOLE)).toEqual([]);
		const names = requestsOf(events).map((request) => String(request.name));
		expect(names.filter((name) => name.includes("/from-"))).toEqual([]);
	});
});
