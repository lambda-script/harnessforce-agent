import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { afterEach, describe, expect, it } from "vitest";
import { pointFixedCliAt } from "../src/cli-location.js";
import {
	isTelemetryConfigured,
	otelHeadersHelperState,
} from "../src/telemetry-settings.js";

// `harnessforce login`の手順6が書くテレメトリの設定（correlation.md「CLI」）。送信間隔の3つは除く。
// 無くてもテレメトリは届き、送信の健全性の判定に含めないため（correlation.md「CLI」の手順6の送信間隔）。
const LOGIN_ENV = {
	CLAUDE_CODE_ENABLE_TELEMETRY: "1",
	OTEL_METRICS_EXPORTER: "otlp",
	OTEL_LOGS_EXPORTER: "otlp",
	OTEL_TRACES_EXPORTER: "otlp",
	OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
};

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});

async function homeWith(settings: unknown): Promise<string> {
	const home = await mkdtemp(join(tmpdir(), "hf-telemetry-settings-"));
	dirs.push(home);
	await writeFile(
		join(home, "settings.json"),
		typeof settings === "string" ? settings : JSON.stringify(settings),
	);
	return home;
}

const check = (configDir: string, managed: Record<string, string> | null) =>
	isTelemetryConfigured({
		userSettingsPath: join(configDir, "settings.json"),
		managedDir: managedDir(managed === null ? null : { env: managed }),
	});

describe("telemetry settings (correlation.md「送信の健全性」)", () => {
	it("is configured when user settings hold what harnessforce login writes, even without the export intervals", async () =>
		expect(
			await check(
				await homeWith({
					env: LOGIN_ENV,
					otelHeadersHelper: "harnessforce otel-headers",
				}),
				null,
			),
		).toBe(true));

	it("accepts an exporter list that includes otlp", async () =>
		expect(
			await check(
				await homeWith({
					env: { ...LOGIN_ENV, OTEL_LOGS_EXPORTER: "console,otlp" },
					otelHeadersHelper: "harnessforce otel-headers",
				}),
				null,
			),
		).toBe(true));

	it.each([
		["CLAUDE_CODE_ENABLE_TELEMETRY", "0"],
		["OTEL_TRACES_EXPORTER", "none"],
		["OTEL_EXPORTER_OTLP_PROTOCOL", "grpc"],
	])("is missing when %s is %s", async (name, value) =>
		expect(
			await check(
				await homeWith({
					env: { ...LOGIN_ENV, [name]: value },
					otelHeadersHelper: "harnessforce otel-headers",
				}),
				null,
			),
		).toBe(false),
	);

	it("is missing when the telemetry variable was removed", async () => {
		const { CLAUDE_CODE_ENABLE_TELEMETRY: _, ...rest } = LOGIN_ENV;
		expect(
			await check(await homeWith({ env: rest, otelHeadersHelper: "x" }), null),
		).toBe(false);
	});

	it("is missing without otelHeadersHelper in user settings", async () =>
		expect(await check(await homeWith({ env: LOGIN_ENV }), null)).toBe(false));

	it("is missing when the user settings file is absent or not JSON", async () => {
		expect(await check("/nonexistent/hf-config", null)).toBe(false);
		expect(await check(await homeWith("{"), null)).toBe(false);
	});

	// managed settingsのfileの値が、user settingsの値より優先される。
	it("prefers the managed settings file value for each variable", async () => {
		const home = await homeWith({
			env: LOGIN_ENV,
			otelHeadersHelper: "harnessforce otel-headers",
		});
		expect(await check(home, { CLAUDE_CODE_ENABLE_TELEMETRY: "0" })).toBe(
			false,
		);
		const partial = await homeWith({
			env: { OTEL_LOGS_EXPORTER: "otlp" },
			otelHeadersHelper: "harnessforce otel-headers",
		});
		expect(await check(partial, LOGIN_ENV)).toBe(true);
	});
});

// correlation.md「送信の健全性」の`otelHeadersHelper`の起動。
describe("otelHeadersHelperState", () => {
	const LAUNCHER = ".local/share/harnessforce/bin/harnessforce";
	async function stateFor(
		home: string,
		path = "",
	): Promise<string | undefined> {
		return otelHeadersHelperState({
			userSettingsPath: join(home, "settings.json"),
			context: { platform: "linux", env: {}, homeDir: home },
			lookup: { platform: "linux", env: { PATH: path }, bases: [home] },
		});
	}
	async function pointAtEntry(home: string): Promise<string> {
		const entry = join(home, "bin.js");
		await writeFile(entry, "");
		await pointFixedCliAt(entry, { platform: "linux", env: {}, homeDir: home });
		return entry;
	}

	it.skipIf(process.platform === "win32")(
		"is fixed while the launcher points at an existing entry",
		async () => {
			const home = await homeWith({});
			await writeFile(
				join(home, "settings.json"),
				JSON.stringify({
					otelHeadersHelper: `${join(home, LAUNCHER)} otel-headers`,
				}),
			);
			await pointAtEntry(home);
			expect(await stateFor(home)).toBe("fixed");
		},
	);

	it.skipIf(process.platform === "win32")(
		"is unresolved once the entry is removed",
		async () => {
			const home = await homeWith({});
			await writeFile(
				join(home, "settings.json"),
				JSON.stringify({
					otelHeadersHelper: `${join(home, LAUNCHER)} otel-headers`,
				}),
			);
			await rm(await pointAtEntry(home));
			expect(await stateFor(home)).toBe("unresolved");
		},
	);

	it.skipIf(process.platform === "win32")(
		"is unresolved when the launcher points at another entry than cli.json",
		async () => {
			const home = await homeWith({});
			await writeFile(
				join(home, "settings.json"),
				JSON.stringify({
					otelHeadersHelper: `${join(home, LAUNCHER)} otel-headers`,
				}),
			);
			await pointAtEntry(home);
			await writeFile(join(home, LAUNCHER), '#!/bin/sh\nexec node /x "$@"\n');
			expect(await stateFor(home)).toBe("unresolved");
		},
	);

	it.skipIf(process.platform === "win32")(
		"is name while harnessforce is on PATH, and unresolved without it",
		async () => {
			const home = await homeWith({
				otelHeadersHelper: "harnessforce otel-headers",
			});
			const bin = join(home, "bin");
			await mkdir(bin);
			await writeFile(join(bin, "harnessforce"), "");
			await chmod(join(bin, "harnessforce"), 0o755);
			expect(await stateFor(home, bin)).toBe("name");
			expect(await stateFor(home)).toBe("unresolved");
		},
	);

	it("is undefined for a helper login did not write", async () => {
		const home = await homeWith({ otelHeadersHelper: "/usr/bin/my-helper" });
		expect(await stateFor(home)).toBeUndefined();
	});
});
