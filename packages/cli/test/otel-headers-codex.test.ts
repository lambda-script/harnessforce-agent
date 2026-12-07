import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import { allowRepositories, fakeGit } from "./support/allow.js";
import { fakeKeychain, runCli } from "./support/cli.js";

// correlation.md「Codexのheaders helper」。Codexが`CODEX_HOME`を現在のdirectoryとして起動する。

const header = (key: string, sendContent: "on" | "off" = "on") =>
	`${JSON.stringify({
		Authorization: `Bearer ${key}`,
		"Harnessforce-Send-Content": sendContent,
	})}\n`;
const WITHHELD = "harnessforce: user key withheld (destination not verified)\n";
const ARGS = ["otel-headers", "--agent", "codex"];

const pinned = () =>
	fakeKeychain({
		items: {
			"ws1:ingest-key": "hf_ik_ws1_user",
			"ws1:ingest-origin": "https://ingest.example.test",
			"ws2:ingest-key": "hf_ik_ws2_user",
			"ws2:ingest-origin": "https://ingest.example.test",
		},
	});

// `harnessforce login`が書く形の`[otel]`。
const LOGIN_OTEL = `[otel]
headers_helper = "harnessforce otel-headers --agent codex"

[otel.exporter.otlp-http]
endpoint = "https://ingest.example.test/v1/logs"
protocol = "binary"

[otel.trace_exporter.otlp-http]
endpoint = "https://ingest.example.test/v1/traces"
protocol = "binary"
`;

// nullはconfig.tomlの無いdirectory。
const codexHome = (text: string | null = LOGIN_OTEL) => {
	const dir = tempDir("hf-codex-home-");
	if (text !== null) writeFileSync(join(dir, "config.toml"), text);
	return dir;
};

// Claude Codeのuser settingsの`env`にWorkspaceを持つhome directory。nullはWorkspaceを持たない。
// deviceSettingsは`~/.harnessforce/config.json`の内容で、undefinedはfileの無い端末。
const home = (workspaceId: string | null = "ws1", deviceSettings?: string) => {
	const dir = tempDir("hf-home-");
	mkdirSync(join(dir, ".claude"));
	if (deviceSettings !== undefined) {
		mkdirSync(join(dir, ".harnessforce"));
		writeFileSync(join(dir, ".harnessforce", "config.json"), deviceSettings);
	}
	writeFileSync(
		join(dir, ".claude", "settings.json"),
		JSON.stringify({
			env:
				workspaceId === null ? {} : { HARNESSFORCE_WORKSPACE_ID: workspaceId },
		}),
	);
	return dir;
};

const exporter = (name: string, endpoint: string) =>
	`[otel.${name}.otlp-http]\nendpoint = "${endpoint}"\nprotocol = "binary"\n`;

describe("harnessforce otel-headers --agent codex", () => {
	it("prints the user key of the Workspace in the Claude Code user settings when the process has no Workspace", async () =>
		expect(
			await runCli(ARGS, {
				homeDir: home(),
				cwd: codexHome(),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it("prefers the Workspace in the process environment", async () =>
		expect(
			await runCli(ARGS, {
				env: { HARNESSFORCE_WORKSPACE_ID: "ws2" },
				homeDir: home("ws1"),
				cwd: codexHome(),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws2_user"), err: "" }));

	it("bounds each keychain operation by 1 second", async () => {
		const { keychain, timeouts } = pinned();
		await runCli(ARGS, { homeDir: home(), cwd: codexHome(), keychain });
		expect(timeouts).toEqual([1_000]);
	});

	it("exits 3 when neither the process nor the user settings name a Workspace", async () =>
		expect(
			await runCli(ARGS, {
				homeDir: home(null),
				cwd: codexHome(),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 3, out: "", err: "" }));

	// Codexへ組織でkeyを配る経路は別のspecで扱い、managed settingsのWorkspace用のkeyは使わない。
	it("does not use the Workspace key of the Claude Code managed settings", async () =>
		expect(
			await runCli(ARGS, {
				homeDir: home(null),
				cwd: codexHome(),
				managedDir: managedDir({
					env: { HARNESSFORCE_INGEST_KEY: "hf_ik_ws9_managed" },
				}),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 3, out: "", err: "" }));

	it.each([
		["there is no config.toml in the current directory", null],
		["config.toml cannot be parsed", "[otel"],
		["there is no OTLP/HTTP exporter", '[otel]\nexporter = "none"\n'],
		[
			"the trace exporter points at another origin",
			exporter("exporter", "https://ingest.example.test/v1/logs") +
				exporter("trace_exporter", "https://collector.example.test/v1/traces"),
		],
		[
			"an OTLP/HTTP metrics exporter points at another origin",
			LOGIN_OTEL +
				exporter(
					"metrics_exporter",
					"https://collector.example.test/v1/metrics",
				),
		],
		[
			"an endpoint is empty and no environment variable gives it",
			exporter("exporter", ""),
		],
		[
			"an endpoint is not a string",
			'[otel.exporter.otlp-http]\nendpoint = 1\nprotocol = "binary"\n',
		],
		[
			"an endpoint is not a URL it accepts",
			exporter("exporter", "http://ingest.example.test/v1/logs"),
		],
	])("withholds the key and exits 4 when %s", async (_, text) =>
		expect(
			await runCli(ARGS, {
				homeDir: home(),
				cwd: codexHome(text),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 4, out: "", err: WITHHELD }),
	);

	it("withholds the key and exits 4 when the keychain has no pinned origin", async () =>
		expect(
			await runCli(ARGS, {
				homeDir: home(),
				cwd: codexHome(),
				keychain: fakeKeychain({
					items: { "ws1:ingest-key": "hf_ik_ws1_user" },
				}).keychain,
			}),
		).toEqual({ code: 4, out: "", err: WITHHELD }));

	it.each([
		["the built-in Statsig", 'metrics_exporter = "statsig"'],
		[
			"OTLP/gRPC",
			'metrics_exporter = { otlp-grpc = { endpoint = "https://collector.example.test:4317" } }',
		],
	])(
		"does not check a metrics exporter that is %s, which gets no helper header",
		async (_, line) =>
			expect(
				await runCli(ARGS, {
					homeDir: home(),
					cwd: codexHome(LOGIN_OTEL.replace("[otel]\n", `[otel]\n${line}\n`)),
					keychain: pinned().keychain,
				}),
			).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }),
	);

	// Codexは`endpoint`が空のexporterでだけ、signal別の変数、無ければ汎用の変数を使う。
	describe("an exporter with an empty endpoint", () => {
		const emptyLogs =
			exporter("exporter", "") +
			exporter("trace_exporter", "https://ingest.example.test/v1/traces");

		it.each([
			[
				"the logs variable matches the pinned origin",
				{
					OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:
						"https://ingest.example.test/v1/logs",
				},
				0,
			],
			[
				"the logs variable differs, even when the general one matches",
				{
					OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:
						"https://collector.example.test/v1/logs",
					OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test",
				},
				4,
			],
			[
				"only the general variable is set and matches",
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test" },
				0,
			],
			[
				"only the general variable is set and differs",
				{ OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.test" },
				4,
			],
		])("decides by the variables when %s", async (_, env, code) =>
			expect(
				(
					await runCli(ARGS, {
						env,
						homeDir: home(),
						cwd: codexHome(emptyLogs),
						keychain: pinned().keychain,
					})
				).code,
			).toBe(code),
		);
	});

	// `endpoint`が空でないexporterでは、Codexは環境変数を使わない。
	it("ignores the environment variables when every endpoint is set", async () =>
		expect(
			await runCli(ARGS, {
				env: {
					OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.test",
					OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:
						"https://collector.example.test/v1/logs",
				},
				homeDir: home(),
				cwd: codexHome(),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	// correlation.md「Codexのheaders helper」: `harnessforce config get send-content`と同じ規則で読み、読めなければ`off`。
	it.each([
		["the file is missing", undefined, "on"],
		["send_content is on", '{"send_content":true}', "on"],
		["the file has no send_content", '{"other":1}', "on"],
		["send_content is off", '{"send_content":false}', "off"],
		["the file is not JSON", "{", "off"],
		["the file is not a JSON object", "[]", "off"],
		["send_content is not a boolean", '{"send_content":"off"}', "off"],
	] as const)(
		"tells whether this machine sends content when %s",
		async (_, deviceSettings, sendContent) =>
			expect(
				await runCli(ARGS, {
					homeDir: home("ws1", deviceSettings),
					cwd: codexHome(),
					keychain: pinned().keychain,
				}),
			).toEqual({
				code: 0,
				out: header("hf_ik_ws1_user", sendContent),
				err: "",
			}),
	);

	it("prints off when the device settings file cannot be read", async () => {
		const homeDir = home("ws1");
		mkdirSync(join(homeDir, ".harnessforce", "config.json"), {
			recursive: true,
		});
		expect(
			await runCli(ARGS, {
				homeDir,
				cwd: codexHome(),
				keychain: pinned().keychain,
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user", "off"), err: "" });
	});

	// Claude Codeの`otelHeadersHelper`の出力は変えない。
	it("leaves the header out of harnessforce otel-headers without --agent codex", async () => {
		const allowedHome = home("ws1", '{"send_content":false}');
		allowRepositories(allowedHome, "ws1", ["github.com/acme/web"]);
		expect(
			await runCli(["otel-headers"], {
				env: { HARNESSFORCE_WORKSPACE_ID: "ws1" },
				homeDir: allowedHome,
				cwd: "/work/web",
				hookGit: fakeGit({
					"/work/web": "git@github.com:Acme/Web.git",
				}) as never,
				keychain: pinned().keychain,
			}),
		).toEqual({
			code: 0,
			out: `${JSON.stringify({ Authorization: "Bearer hf_ik_ws1_user" })}\n`,
			err: "",
		});
	});

	// correlation.md「CLI」の`harnessforce otel-headers`と同じに、kernelのkeyringからSecret Serviceへ移す。
	it("moves the kernel keyring items after closing stdout", async () => {
		const { keychain, migrations } = pinned();
		const order: string[] = [];
		const moving = keychain.migrateFromKernel;
		keychain.migrateFromKernel = async (workspaceId) => {
			order.push("migrate");
			await moving?.(workspaceId);
		};
		await runCli(ARGS, {
			homeDir: home(),
			cwd: codexHome(),
			keychain,
			endStdout: async () => {
				order.push("end stdout");
			},
		});
		expect(order).toEqual(["end stdout", "migrate"]);
		expect(migrations).toEqual(["ws1"]);
	});

	it.each([
		[["otel-headers", "--agent"]],
		[["otel-headers", "--agent", "claude"]],
		[["otel-headers", "--agent", "codex", "extra"]],
		[["otel-headers", "--agent", "codex", "--agent", "codex"]],
	])("rejects %j with exit 1", async (argv) => {
		const result = await runCli(argv, {
			homeDir: home(),
			cwd: codexHome(),
			keychain: pinned().keychain,
		});
		expect(result.code).toBe(1);
		expect(result.out).toBe("");
	});
});
