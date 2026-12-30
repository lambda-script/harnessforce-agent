import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixedCliDir } from "@harnessforce/agent-core/cli-location";
import type { LookupFileSystem } from "@harnessforce/agent-core/process/lookup";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import {
	createAllowReader,
	createCliVersionReader,
	createRulesBuildStarter,
	createWorkDeliverer,
	type ExecHf,
	execHf,
} from "../src/user-key.js";

type Call = { file: string; args: readonly string[]; verbatim: boolean };

// `harnessforce allow`が、送るsessionで出力する形。
const header = (key: string) =>
	JSON.stringify({
		authorization: `Bearer ${key}`,
		omit_config_and_usage: false,
		repositories: [],
	});
const found = (key: string) => ({
	kind: "found",
	key,
	omitsConfigAndUsage: false,
	repositories: [],
});
const PLUGIN_VERSION = "1.2.3";
// sessionの開始の判定の引数。
const startArgs = (cwd = "/work/web") => [
	"allow",
	"--agent",
	"claude_code",
	"--session-start",
	"--session-id",
	"s-1",
	"--cwd",
	cwd,
];

type ExecResult = Awaited<ReturnType<ExecHf>>;

function fakeExec(result: ExecResult) {
	const calls: Call[] = [];
	const envs: Record<string, string | undefined>[] = [];
	const exec: ExecHf = async (file, args, options) => {
		calls.push({ file, args, verbatim: options.windowsVerbatimArguments });
		envs.push(options.env);
		// correlation.md「実行環境」: sessionの開始の判定だけは、最初の許可の写しを待てる長さにする。
		expect(options.timeoutMs).toBe(
			args.join(" ").includes("--session-start") ? 7000 : 1000,
		);
		return result;
	};
	return { exec, calls, envs };
}

// memory上のfile。Windowsのfile systemと同じく大文字と小文字を区別しない。
function memoryFs(
	files: Record<string, string>,
	gitMarkers: string[] = [],
): LookupFileSystem {
	const lower = (path: string) => path.toLowerCase();
	const contents = new Map(
		Object.entries(files).map(([path, text]) => [lower(path), text]),
	);
	return {
		isFile: async (path) => contents.has(lower(path)),
		isExecutable: async () => true,
		exists: async (path) => gitMarkers.map(lower).includes(lower(path)),
		readSmallText: async (path) => contents.get(lower(path)),
		readHead: async (path) => contents.get(lower(path)),
	};
}

// cmd.exeへ渡す形。値が空白や`&`で分かれないよう、引数を1つずつ引用符で囲む。
const quotedStartArgs = (cwd: string) =>
	startArgs(cwd)
		.map((word) => `"${word}"`)
		.join(" ");

// CLIの固定の場所に何も無い端末。
const NO_FIXED_CLI = { homeDir: "/nonexistent-home", execPath: "/hook/node" };

const startReader =
	(options: Parameters<typeof createAllowReader>[0]) => (cwd: string) =>
		createAllowReader(options)({ cwd, sessionId: "s-1", starts: true });
const reader = (
	options: Omit<
		Parameters<typeof createAllowReader>[0],
		"processCwd" | "homeDir" | "execPath" | "pluginVersion"
	>,
	processCwd = "/claude-cwd",
) =>
	startReader({
		processCwd,
		pluginVersion: PLUGIN_VERSION,
		...NO_FIXED_CLI,
		...options,
	});

// catch-layers.md「規則を作る処理」
describe("starting the rules build", () => {
	it("passes the agent and the repository of the session to the CLI", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: "" });
		await createRulesBuildStarter({
			...NO_FIXED_CLI,
			processCwd: "/claude-cwd",
			pluginVersion: PLUGIN_VERSION,
			platform: "linux",
			env: { PATH: "/usr/local/bin" },
			fs: memoryFs({ "/usr/local/bin/harnessforce": "" }),
			exec,
		})("/work/web");
		expect(calls.map((call) => call.args)).toEqual([
			["rules", "build", "--agent", "claude_code", "--cwd", "/work/web"],
		]);
	});
});

describe("resolving harnessforce on PATH", () => {
	it("starts npm's harnessforce with the hook's node instead of env searching PATH", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = reader({
			platform: "linux",
			env: { PATH: ":/usr/local/bin" },
			fs: memoryFs({ "/usr/local/bin/harnessforce": "#!/usr/bin/env node\n" }),
			exec,
		});
		expect(await read("/work/web")).toEqual(found("k"));
		expect(calls).toEqual([
			{
				file: process.execPath,
				args: ["/usr/local/bin/harnessforce", ...startArgs()],
				verbatim: false,
			},
		]);
	});

	it("runs harnessforce from the first absolute PATH directory that has it", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = reader({
			platform: "darwin",
			env: { PATH: "/usr/bin:relative/bin:/opt/hf/bin:/other/bin" },
			fs: memoryFs({
				"relative/bin/harnessforce": "",
				"/opt/hf/bin/harnessforce": "",
				"/other/bin/harnessforce": "",
			}),
			exec,
		});
		expect(await read("/work/web")).toEqual(found("k"));
		// 相対pathのdirectoryはcwdで解決されるため探さない。
		expect(calls).toEqual([
			{
				file: "/opt/hf/bin/harnessforce",
				args: [...startArgs()],
				verbatim: false,
			},
		]);
	});

	it("skips the session's repository and the hook's own directory", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = reader(
			{
				platform: "linux",
				env: { PATH: "/work/web/bin:/claude-cwd:/usr/local/bin" },
				fs: memoryFs(
					{
						"/work/web/bin/harnessforce": "",
						"/claude-cwd/harnessforce": "",
						"/usr/local/bin/harnessforce": "",
					},
					["/work/web/.git"],
				),
				exec,
			},
			"/claude-cwd",
		);
		await read("/work/web/packages/app");
		expect(calls.map((call) => call.file)).toEqual([
			"/usr/local/bin/harnessforce",
		]);
	});

	it("treats harnessforce missing from PATH as missing without starting anything", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = reader({
			platform: "linux",
			env: { PATH: "/usr/bin" },
			fs: memoryFs({}),
			exec,
		});
		expect(await read("/work/web")).toEqual({ kind: "missing" });
		expect(calls).toEqual([]);
	});

	// correlation.md「コマンド名」: `hf`はHugging Face CLIの名前であり、公開するpackageは持たないため解決しない。
	it("does not resolve hf, which belongs to the Hugging Face CLI", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = reader({
			platform: "linux",
			env: { PATH: "/usr/local/bin" },
			fs: memoryFs({ "/usr/local/bin/hf": "#!/usr/bin/env node\n" }),
			exec,
		});
		expect(await read("/work/web")).toEqual({ kind: "missing" });
		expect(calls).toEqual([]);
	});

	describe("on Windows", () => {
		const npmDir = "C:\\Users\\John Doe\\AppData\\Roaming\\npm";
		const env = {
			PATH: `C:\\Windows;${npmDir}`,
			PATHEXT: ".COM;.EXE;.BAT;.CMD",
			ComSpec: "C:\\Windows\\system32\\cmd.exe",
			SystemRoot: "C:\\Windows",
		};
		const shim = [
			"@ECHO off",
			'IF EXIST "%dp0%\\node.exe" (',
			'  SET "_prog=%dp0%\\node.exe"',
			") ELSE (",
			'  SET "_prog=node"',
			")",
			'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\@harnessforce\\cli\\dist\\bin.js" %*',
		].join("\r\n");

		it("starts an .exe directly, trying PATHEXT in order", async () => {
			const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
			const read = reader({
				platform: "win32",
				env,
				fs: memoryFs({
					[`${npmDir}\\harnessforce.exe`]: "",
					[`${npmDir}\\harnessforce.cmd`]: "",
				}),
				exec,
			});
			expect(await read("C:\\work")).toEqual(found("k"));
			expect(calls).toEqual([
				{
					file: `${npmDir}\\harnessforce.EXE`,
					args: [...startArgs("C:\\work")],
					verbatim: false,
				},
			]);
		});

		it("starts npm's harnessforce.cmd with the hook's node instead of cmd.exe or node on PATH", async () => {
			const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
			const read = reader({
				platform: "win32",
				env: { ...env, PATH: `C:\\repo;C:\\nodejs;${npmDir}` },
				fs: memoryFs(
					{
						[`${npmDir}\\harnessforce.cmd`]: shim,
						"C:\\repo\\node.exe": "",
						"C:\\nodejs\\node.exe": "",
					},
					["C:\\repo\\.git"],
				),
				exec,
			});
			expect(await read("C:\\repo")).toEqual(found("k"));
			expect(calls).toEqual([
				{
					file: process.execPath,
					args: [
						`${npmDir}\\node_modules\\@harnessforce\\cli\\dist\\bin.js`,
						...startArgs("C:\\repo"),
					],
					verbatim: false,
				},
			]);
		});

		it("starts another harnessforce.cmd through cmd.exe with the path quoted twice", async () => {
			const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
			const read = reader({
				platform: "win32",
				env,
				fs: memoryFs({
					[`${npmDir}\\harnessforce.cmd`]: "@echo off\r\nnode x.js %*\r\n",
				}),
				exec,
			});
			expect(await read("C:\\work")).toEqual(found("k"));
			expect(calls).toEqual([
				{
					file: "C:\\Windows\\system32\\cmd.exe",
					args: [
						"/d",
						"/s",
						"/c",
						`""${npmDir}\\harnessforce.CMD" ${quotedStartArgs("C:\\work")}"`,
					],
					verbatim: true,
				},
			]);
		});

		it("uses SystemRoot's cmd.exe without ComSpec or with a relative one", async () => {
			for (const comSpec of [{}, { ComSpec: "cmd.exe" }]) {
				const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
				const read = reader({
					platform: "win32",
					env: {
						PATH: "C:\\tools",
						PATHEXT: ".BAT",
						SystemRoot: "C:\\Windows",
						...comSpec,
					},
					fs: memoryFs({ "C:\\tools\\harnessforce.bat": "" }),
					exec,
				});
				await read("C:\\work");
				expect(calls[0]?.file).toBe("C:\\Windows\\System32\\cmd.exe");
				expect(calls[0]?.args.at(-1)).toBe(
					`""C:\\tools\\harnessforce.BAT" ${quotedStartArgs("C:\\work")}"`,
				);
			}
		});

		// 引用符で囲んでも、cmd.exeは%と!を展開する。sessionのdirectoryの名前でcommandを組み立てさせない。
		it.each(["%", "!"])(
			"does not start a .cmd for a session directory whose path contains %s",
			async (mark) => {
				const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
				const read = reader({
					platform: "win32",
					env,
					fs: memoryFs({
						[`${npmDir}\\harnessforce.cmd`]: "@echo off\r\nnode x.js %*\r\n",
					}),
					exec,
				});
				expect(await read(`C:\\work${mark}calc`)).toEqual({ kind: "missing" });
				expect(calls).toEqual([]);
			},
		);

		it.each(["%", "!"])(
			"does not start a .cmd whose path contains %s",
			async (mark) => {
				const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
				const dir = `C:\\a${mark}b\\npm`;
				const read = reader({
					platform: "win32",
					env: { PATH: dir, PATHEXT: ".CMD", SystemRoot: "C:\\Windows" },
					fs: memoryFs({ [`${dir}\\harnessforce.cmd`]: "" }),
					exec,
				});
				expect(await read("C:\\work")).toEqual({ kind: "missing" });
				expect(calls).toEqual([]);
			},
		);
	});
});

describe("reading the harnessforce allow output", () => {
	const readWith = (result: ExecResult) =>
		reader({
			platform: "linux",
			env: { PATH: "/bin" },
			fs: memoryFs({ "/bin/harnessforce": "" }),
			exec: fakeExec(result).exec,
		})("/work/web");

	// correlation.md「CLI」の`harnessforce otel-headers`の終了コード。hookは表示する文言をこれで選ぶ。
	it("reports exit code 3 as a missing key", async () =>
		expect(await readWith({ ok: false, stdout: "", exitCode: 3 })).toEqual({
			kind: "absent",
		}));

	it("reports exit code 4 as a withheld key", async () =>
		expect(await readWith({ ok: false, stdout: "", exitCode: 4 })).toEqual({
			kind: "withheld",
		}));

	// client-updates.md「送信の停止」: CLIの版が対応外のとき、keyを出さずに終了コード5で終える。
	it("reports exit code 5 as an unsupported CLI version", async () =>
		expect(await readWith({ ok: false, stdout: "", exitCode: 5 })).toEqual({
			kind: "cliUnsupported",
		}));

	it.each([
		["another non-zero exit", { ok: false, stdout: "", exitCode: 1 }],
		["a timeout", { ok: false, stdout: header("k") }],
		["output that is not JSON", { ok: true, stdout: "Bearer k" }],
		["a JSON array", { ok: true, stdout: "[]" }],
		["another field", { ok: true, stdout: '{"x-key":"Bearer k"}' }],
		["a non-Bearer value", { ok: true, stdout: '{"authorization":"Basic k"}' }],
		["an empty key", { ok: true, stdout: '{"authorization":"Bearer "}' }],
	])("reports %s as an unreadable key", async (_, result) =>
		expect(await readWith(result)).toEqual({ kind: "unreadable" }),
	);

	// hookの1秒の上限を、kernelのkeyringからSecret Serviceへ移す処理で使わせない。
	it("starts harnessforce with HARNESSFORCE_NO_MIGRATE", async () => {
		const { exec, envs } = fakeExec({ ok: true, stdout: header("k") });
		await reader({
			platform: "linux",
			env: { PATH: "/bin", HARNESSFORCE_WORKSPACE_ID: "ws1" },
			fs: memoryFs({ "/bin/harnessforce": "" }),
			exec,
		})("/work/web");
		expect(envs).toEqual([
			{
				PATH: "/bin",
				HARNESSFORCE_WORKSPACE_ID: "ws1",
				HARNESSFORCE_NO_MIGRATE: "1",
				HARNESSFORCE_PLUGIN_VERSION: PLUGIN_VERSION,
			},
		]);
	});

	// client-collection-control.md「hookの送信」: 送らない結果は専用の終了コード6で、理由の1行をJSONで受け取る。
	it("reports exit code 6 as a session that is not allowed, with the line to show", async () =>
		expect(
			await readWith({
				ok: false,
				stdout: JSON.stringify({ result: "not_assigned", message: "why" }),
				exitCode: 6,
			}),
		).toEqual({ kind: "notAllowed", message: "why" }));

	it("reports exit code 6 without a message as not allowed with nothing to show", async () =>
		expect(
			await readWith({
				ok: false,
				stdout: JSON.stringify({ result: "agent_not_selected" }),
				exitCode: 6,
			}),
		).toEqual({ kind: "notAllowed" }));

	it("reports exit code 3 with not_logged_in as a machine that is not logged in", async () =>
		expect(
			await readWith({
				ok: false,
				stdout: JSON.stringify({ result: "not_logged_in" }),
				exitCode: 3,
			}),
		).toEqual({ kind: "notLoggedIn" }));

	it("reads the repositories the CLI allows and whether config and usage are omitted", async () =>
		expect(
			await readWith({
				ok: true,
				stdout: JSON.stringify({
					authorization: "Bearer k",
					omit_config_and_usage: true,
					repositories: ["github.com/acme/web", 1],
				}),
			}),
		).toEqual({
			kind: "found",
			key: "k",
			omitsConfigAndUsage: true,
			repositories: ["github.com/acme/web"],
		}));

	// client-collection-control.md「metadataだけの構成」: sessionの開始では、registrationに載せる送信の構成と、
	// この仕様より前の端末へ1回だけ示す1行を読む。
	it("reads the send configuration and the one-time notice of the session start", async () => {
		const sendConfiguration = {
			otlp: { logs: true, traces: true, metrics: true },
			content: { prompts: false, model_and_tools: false },
			config_and_usage: false,
		};
		expect(
			await readWith({
				ok: true,
				stdout: JSON.stringify({
					authorization: "Bearer k",
					omit_config_and_usage: true,
					repositories: [],
					send_configuration: sendConfiguration,
					notice: "choose again",
				}),
			}),
		).toEqual({
			kind: "found",
			key: "k",
			omitsConfigAndUsage: true,
			repositories: [],
			sendConfiguration,
			notice: "choose again",
		});
	});

	// client-collection-control.md「session contextの量」。
	it.each([
		[
			{ session_context: "minimal", status_line: "line" },
			{ level: "minimal", statusLine: "line" },
		],
		[{ session_context: "none", status_line: "line" }, { level: "none" }],
		[{ session_context: "unknown" }, { level: "full" }],
	])("reads the amount of session context %j", async (fields, context) =>
		expect(
			await readWith({
				ok: true,
				stdout: JSON.stringify({ authorization: "Bearer k", ...fields }),
			}),
		).toMatchObject({ kind: "found", context }),
	);

	it("reads the amount of session context of a session that is not sent", async () =>
		expect(
			await readWith({
				ok: false,
				stdout: JSON.stringify({
					result: "not_assigned",
					message: "why",
					session_context: "minimal",
					status_line: "why",
				}),
				exitCode: 6,
			}),
		).toEqual({
			kind: "notAllowed",
			message: "why",
			context: { level: "minimal", statusLine: "why" },
		}));

	it("drops a send configuration whose shape it does not know", async () =>
		expect(
			await readWith({
				ok: true,
				stdout: JSON.stringify({
					authorization: "Bearer k",
					send_configuration: { otlp: { logs: "yes" } },
				}),
			}),
		).not.toHaveProperty("sendConfiguration"));

	// 欄を読めない出力は、送らない側で読む。
	it("omits config and usage when the output does not say", async () =>
		expect(
			await readWith({ ok: true, stdout: '{"authorization":"Bearer k"}' }),
		).toMatchObject({ kind: "found", omitsConfigAndUsage: true }));

	it("reads the record of a started session and asks about each working tree's repository", async () => {
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		await createAllowReader({
			platform: "linux",
			env: { PATH: "/bin" },
			fs: memoryFs({ "/bin/harnessforce": "" }),
			exec,
			processCwd: "/claude-cwd",
			pluginVersion: PLUGIN_VERSION,
			...NO_FIXED_CLI,
		})({
			cwd: "/work/web",
			sessionId: "s-1",
			starts: false,
			repositories: ["github.com/acme/web", "github.com/acme/api"],
		});
		expect(calls.map((call) => call.args)).toEqual([
			[
				"allow",
				"--agent",
				"claude_code",
				"--session-id",
				"s-1",
				"--repository",
				"github.com/acme/web",
				"--repository",
				"github.com/acme/api",
			],
		]);
	});
});

// client-updates.md「pluginが必要とするCLIの版」: 見つけ方と子プロセスの環境は`harnessforce allow`と同じとする。
describe("reading the harnessforce --version output", () => {
	const versionReader = (
		exec: ExecHf,
		options: { platform?: NodeJS.Platform; dir?: string; name?: string } = {},
	) => {
		const dir = options.dir ?? "/bin";
		return createCliVersionReader({
			pluginVersion: PLUGIN_VERSION,
			platform: options.platform ?? "linux",
			env: { PATH: dir, PATHEXT: ".CMD", SystemRoot: "C:\\Windows" },
			fs: memoryFs({
				[`${dir}${options.platform === "win32" ? "\\" : "/"}${options.name ?? "harnessforce"}`]:
					"",
			}),
			exec,
			processCwd: "/claude-cwd",
			...NO_FIXED_CLI,
		});
	};

	it("runs harnessforce --version within 1 second with the environment of harnessforce allow", async () => {
		const { exec, calls, envs } = fakeExec({ ok: true, stdout: "0.3.0\n" });
		expect(await versionReader(exec)("/work/web")).toBe("0.3.0\n");
		expect(calls).toEqual([
			{ file: "/bin/harnessforce", args: ["--version"], verbatim: false },
		]);
		expect(envs).toEqual([
			{
				PATH: "/bin",
				PATHEXT: ".CMD",
				SystemRoot: "C:\\Windows",
				HARNESSFORCE_NO_MIGRATE: "1",
				HARNESSFORCE_PLUGIN_VERSION: PLUGIN_VERSION,
			},
		]);
	});

	it.each([
		["a non-zero exit", { ok: false, stdout: "0.3.0\n", exitCode: 1 }],
		["a timeout", { ok: false, stdout: "0.3.0\n" }],
	])("reads nothing after %s", async (_, result) =>
		expect(
			await versionReader(fakeExec(result).exec)("/work/web"),
		).toBeUndefined(),
	);

	it("starts nothing when harnessforce is not on PATH or its .cmd path has % or !", async () => {
		for (const options of [
			{ name: "other" },
			{
				platform: "win32" as const,
				dir: "C:\\a%b\\npm",
				name: "harnessforce.cmd",
			},
			{
				platform: "win32" as const,
				dir: "C:\\a!b\\npm",
				name: "harnessforce.cmd",
			},
		]) {
			const { exec, calls } = fakeExec({ ok: true, stdout: "0.3.0\n" });
			expect(await versionReader(exec, options)("/work/web")).toBeUndefined();
			expect(calls).toEqual([]);
		}
	});
});

describe.skipIf(process.platform === "win32")(
	"starting a real harnessforce",
	() => {
		function writeHf(body: string): string {
			const dir = tempDir("hf-bin-");
			const hf = join(dir, "harnessforce");
			writeFileSync(hf, `#!/bin/sh\n${body}\n`);
			chmodSync(hf, 0o755);
			return dir;
		}

		const realReader = (dir: string) => {
			const read = startReader({
				pluginVersion: PLUGIN_VERSION,
				platform: process.platform,
				env: { PATH: dir, HARNESSFORCE_WORKSPACE_ID: "ws1" },
				exec: execHf,
				processCwd: "/nonexistent-cwd",
				...NO_FIXED_CLI,
			});
			return () => read("/nonexistent-session");
		};

		it("passes the environment and reads the key", async () => {
			const dir = writeHf(
				'[ "$1" = allow ] && printf \'{"authorization":"Bearer hf_ik_%s_user","omit_config_and_usage":false,"repositories":[]}\' "$HARNESSFORCE_PLUGIN_VERSION"',
			);
			expect(await realReader(dir)()).toEqual(found("hf_ik_1.2.3_user"));
		});

		it.each([
			["3", "absent"],
			["4", "withheld"],
			["1", "unreadable"],
		])("reads exit code %s as %s", async (code, kind) =>
			expect(await realReader(writeHf(`exit ${code}`))()).toEqual({ kind }),
		);

		it("gives up after 1 second", async () => {
			const dir = writeHf("sleep 5");
			const began = Date.now();
			expect(await realReader(dir)()).toEqual({ kind: "unreadable" });
			expect(Date.now() - began).toBeLessThan(3000);
		});

		// Windowsのcmd.exe経由と同じく、止めたprocessの子がstdoutを持ったまま残っても待たない。
		it("does not wait for a child that keeps stdout open after the limit", async () => {
			const dir = writeHf("sleep 5 &\nsleep 5");
			const began = Date.now();
			expect(await realReader(dir)()).toEqual({ kind: "unreadable" });
			expect(Date.now() - began).toBeLessThan(3000);
		});

		it("ignores a non-executable harnessforce", async () => {
			const dir = tempDir("hf-bin-");
			writeFileSync(join(dir, "harnessforce"), "#!/bin/sh\n");
			expect(await realReader(dir)()).toEqual({ kind: "missing" });
		});
	},
);

describe("falling back to the fixed location (correlation.md「実行環境」)", () => {
	async function homeWithFixedCli(entryExists = true) {
		const homeDir = await tempDir("hf-fixed-cli-");
		const entry = join(homeDir, "node-22.21.1", "bin.js");
		if (entryExists) {
			mkdirSync(dirname(entry), { recursive: true });
			writeFileSync(entry, "");
		}
		const dir = fixedCliDir({ platform: process.platform, env: {}, homeDir });
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "cli.json"), JSON.stringify({ entry }));
		return { homeDir, entry };
	}

	it("runs the CLI in cli.json with the hook's node when PATH has no harnessforce", async () => {
		const { homeDir, entry } = await homeWithFixedCli();
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = startReader({
			pluginVersion: PLUGIN_VERSION,
			platform: process.platform,
			env: { PATH: join(homeDir, "nonexistent-bin") },
			exec,
			processCwd: "/claude-cwd",
			homeDir,
			execPath: "/hook/node",
		});

		expect(await read("/work")).toEqual(found("k"));
		expect(calls).toEqual([
			{
				file: "/hook/node",
				args: [entry, ...startArgs("/work")],
				verbatim: false,
			},
		]);
	});

	it("does not find the CLI when cli.json points at a removed Node.js version", async () => {
		const { homeDir } = await homeWithFixedCli(false);
		const { exec, calls } = fakeExec({ ok: true, stdout: header("k") });
		const read = startReader({
			pluginVersion: PLUGIN_VERSION,
			platform: process.platform,
			env: { PATH: join(homeDir, "nonexistent-bin") },
			exec,
			processCwd: "/claude-cwd",
			homeDir,
			execPath: "/hook/node",
		});

		expect(await read("/work")).toEqual({ kind: "missing" });
		expect(calls).toEqual([]);
	});

	it("prefers the CLI on PATH over the fixed location", async () => {
		const { homeDir } = await homeWithFixedCli();
		const { exec, calls } = fakeExec({ ok: true, stdout: "0.8.0\n" });
		const read = createCliVersionReader({
			pluginVersion: PLUGIN_VERSION,
			platform: "linux",
			env: { PATH: "/bin" },
			fs: memoryFs({ "/bin/harnessforce": "" }),
			exec,
			processCwd: "/claude-cwd",
			homeDir,
			execPath: "/hook/node",
		});

		expect(await read("/work")).toBe("0.8.0\n");
		expect(calls[0]?.file).toBe("/bin/harnessforce");
	});
});

// correlation.md「実行環境」: PATHのharnessforceがNode.jsのscriptでなく（miseのshimなど）、起動に失敗するか、0、3〜6以外で
// 終わったら、`cli.json`のentryを同じ引数で1回だけ起動し直す。
describe.skipIf(process.platform === "win32")(
	"retrying with the fixed location after a non-Node.js harnessforce fails",
	() => {
		const SHIM_FAILURE =
			'echo "mise ERROR No version is set for shim: harnessforce" >&2\nexit 1';

		function pathWith(script: string): string {
			const dir = tempDir("hf-shim-");
			const hf = join(dir, "harnessforce");
			writeFileSync(hf, script);
			chmodSync(hf, 0o755);
			return dir;
		}
		const shimDir = (body: string) => pathWith(`#!/bin/sh\n${body}\n`);

		// cli.jsonと、受けた引数を鍵に入れて返すNode.jsのentry。entryExistsが偽なら、entryを消した後の状態にする。
		function homeWithFixedCli({ entryExists = true } = {}) {
			const homeDir = tempDir("hf-home-");
			const entry = join(homeDir, "cli", "bin.js");
			if (entryExists) {
				mkdirSync(dirname(entry), { recursive: true });
				writeFileSync(
					entry,
					`const args = process.argv.slice(2);
if (args[0] === "--version") { process.stdout.write("9.9.9\\n"); process.exit(0); }
if (args.includes("--work-state")) { process.stdout.write(JSON.stringify({ result: "sent" })); process.exit(0); }
const key = "fixed_" + (args.includes("--session-start") ? "start" : "later");
process.stdout.write(JSON.stringify({ authorization: "Bearer " + key, omit_config_and_usage: false, repositories: [] }));
`,
				);
			}
			const dir = fixedCliDir({ platform: process.platform, env: {}, homeDir });
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "cli.json"), JSON.stringify({ entry }));
			return homeDir;
		}

		const options = (pathDir: string, homeDir: string) => ({
			pluginVersion: PLUGIN_VERSION,
			platform: process.platform,
			env: { PATH: pathDir },
			exec: execHf,
			processCwd: "/nonexistent-cwd",
			homeDir,
			execPath: process.execPath,
		});
		const allow = (pathDir: string, homeDir: string, starts: boolean) =>
			createAllowReader(options(pathDir, homeDir))({
				cwd: "/nonexistent-session",
				sessionId: "s-1",
				starts,
			});

		it.each([
			[true, "fixed_start"],
			[false, "fixed_later"],
		])(
			"uses the CLI in cli.json when the shim on PATH fails (session start: %s)",
			async (starts, key) =>
				expect(
					await allow(shimDir(SHIM_FAILURE), homeWithFixedCli(), starts),
				).toEqual(found(key)),
		);

		it("uses the CLI in cli.json when the harnessforce on PATH cannot start", async () =>
			expect(
				await allow(
					pathWith("#!/nonexistent/interpreter\n"),
					homeWithFixedCli(),
					true,
				),
			).toEqual(found("fixed_start")));

		it("delivers the work and reads the version through the same retry", async () => {
			const pathDir = shimDir(SHIM_FAILURE);
			const homeDir = homeWithFixedCli();
			expect(
				await createWorkDeliverer(options(pathDir, homeDir))({
					cwd: "/nonexistent-session",
					sessionId: "s-1",
					statePath: "/nonexistent-state",
				}),
			).toBe("sent");
			expect(
				await createCliVersionReader(options(pathDir, homeDir))(
					"/nonexistent-session",
				),
			).toBe("9.9.9\n");
		});

		it("keeps the first result when there is no cli.json", async () =>
			expect(
				await allow(shimDir(SHIM_FAILURE), tempDir("hf-home-"), true),
			).toEqual({ kind: "unreadable" }));

		it("keeps the first result when the entry in cli.json was removed", async () =>
			expect(
				await allow(
					shimDir(SHIM_FAILURE),
					homeWithFixedCli({ entryExists: false }),
					true,
				),
			).toEqual({ kind: "unreadable" }));

		it.each([
			["0", "unreadable"],
			["3", "absent"],
			["4", "withheld"],
			["5", "cliUnsupported"],
			["6", "notAllowed"],
		])("does not retry after exit code %s", async (code, kind) =>
			expect(
				await allow(shimDir(`exit ${code}`), homeWithFixedCli(), true),
			).toEqual({ kind }),
		);

		it("does not retry when the harnessforce on PATH is a Node.js script", async () =>
			expect(
				await allow(
					pathWith("#!/usr/bin/env node\nprocess.exit(1);\n"),
					homeWithFixedCli(),
					true,
				),
			).toEqual({ kind: "unreadable" }));

		// 上限時間で止めた起動をやり直すと、SessionStartのhookの上限時間を超える。
		it("does not retry after the time limit", async () => {
			const began = Date.now();
			expect(
				await allow(shimDir("/bin/sleep 5"), homeWithFixedCli(), false),
			).toEqual({ kind: "unreadable" });
			expect(Date.now() - began).toBeLessThan(3000);
		});
	},
);
