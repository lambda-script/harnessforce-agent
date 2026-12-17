import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { managedDir } from "@harnessforce/test-support/managed-dir";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { describe, expect, it } from "vitest";
import type { CliDeps } from "../src/main.js";
import {
	allowRepositories,
	fakeGit,
	mergeDeviceConfig,
	SELECTED,
	writeAllowCopy,
} from "./support/allow.js";
import { fakeKeychain, runCli } from "./support/cli.js";

// 利用者用のkeyは、helperのcwdのrepositoryを許可した端末にだけ出す。`ws1`が`github.com/acme/web`を割り当てている。
const CWD = "/work/web";
function allowedHome(): string {
	const home = tempDir("hf-helper-home-");
	allowRepositories(home, "ws1", ["github.com/acme/web"]);
	return home;
}
const runHelper = (deps: Partial<CliDeps> = {}) =>
	runCli(["otel-headers"], {
		homeDir: allowedHome(),
		cwd: CWD,
		hookGit: fakeGit({ [CWD]: "git@github.com:Acme/Web.git" }) as never,
		...deps,
	});

const header = (key: string) =>
	`${JSON.stringify({ Authorization: `Bearer ${key}` })}\n`;
const WITHHELD = "harnessforce: user key withheld (destination not verified)\n";

// harnessforce loginの後の状態。keyとともに送信先のoriginを保存している。
const pinned = (extra: Record<string, string> = {}) =>
	fakeKeychain({
		items: {
			"ws1:ingest-key": "hf_ik_ws1_user",
			"ws1:ingest-origin": "https://ingest.example.test",
			"ws2:ingest-key": "hf_ik_ws2_user",
			"ws2:ingest-origin": "https://ingest.example.test",
			...extra,
		},
	}).keychain;

const userEnv = {
	HARNESSFORCE_WORKSPACE_ID: "ws1",
	HARNESSFORCE_ENDPOINT: "https://ingest.example.test/base",
	OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/base/",
};

describe("harnessforce otel-headers", () => {
	// hookはotel-headersを1秒で打ち切るため、解錠の確認を待つ読み出しもその時間で終える。
	it("bounds each keychain operation by 1 second", async () => {
		const { keychain, timeouts } = fakeKeychain({
			items: {
				"ws1:ingest-key": "hf_ik_ws1_user",
				"ws1:ingest-origin": "https://ingest.example.test",
			},
		});
		expect(await runHelper({ env: userEnv, keychain })).toMatchObject({
			code: 0,
			out: header("hf_ik_ws1_user"),
		});
		expect(timeouts).toEqual([1_000]);
	});

	it("prints the user ingest key when every destination matches the pinned origin", async () =>
		expect(await runHelper({ env: userEnv, keychain: pinned() })).toEqual({
			code: 0,
			out: header("hf_ik_ws1_user"),
			err: "",
		}));

	it("accepts a single destination variable", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_WORKSPACE_ID: "ws1",
					HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
				},
				keychain: pinned(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	// otelHeadersHelperのprocessに渡る環境変数は記載されておらず、OTLPの送信先はrepositoryのsettingsで変えられない。
	it("releases the user key when no destination variable is present", async () =>
		expect(
			await runHelper({
				env: { HARNESSFORCE_WORKSPACE_ID: "ws1" },
				keychain: pinned(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it("compares serialized origins, ignoring the default port and host case", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_WORKSPACE_ID: "ws1",
					HARNESSFORCE_ENDPOINT: "https://INGEST.example.test:443/base",
				},
				keychain: pinned(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it("accepts userinfo on the pinned host and ignores empty destination variables", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_WORKSPACE_ID: "ws1",
					HARNESSFORCE_ENDPOINT: "https://u:p@ingest.example.test/base",
					OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "",
				},
				keychain: pinned(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	// correlation.md「CLI」の送信先の固定: Workspace用のkeyはmanaged settingsのfileが配るoriginと比べる。
	// runCliの既定のkeychainは触れると例外になるため、keychainを読まないことも確かめる。
	const managedIngest = (env: Record<string, string> = {}) =>
		managedDir({
			env: {
				HARNESSFORCE_INGEST_KEY: "hf_ik_ws9_managed",
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test/base",
				...env,
			},
		});

	it("prints the managed Workspace key without reading the keychain when no destination variable is present", async () =>
		expect(await runHelper({ env: {}, managedDir: managedIngest() })).toEqual({
			code: 0,
			out: header("hf_ik_ws9_managed"),
			err: "",
		}));

	it("prints the managed Workspace key when every destination matches an origin the managed file ships", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_ENDPOINT: "https://INGEST.example.test:443/base",
					OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test/base/",
				},
				managedDir: managedIngest(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws9_managed"), err: "" }));

	// 組織がテレメトリを自前のcollectorへ送る構成を壊さない。
	it("prints the managed Workspace key for the organization's collector shipped in the managed file", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_ENDPOINT: "https://ingest.example.test/base",
					OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.corp.test:4318",
					OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:
						"https://collector.corp.test:4318/v1/logs",
				},
				managedDir: managedDir(
					{ env: { HARNESSFORCE_INGEST_KEY: "hf_ik_ws9_managed" } },
					{
						"20-endpoints.json": JSON.stringify({
							env: {
								HARNESSFORCE_ENDPOINT: "https://ingest.example.test/base",
								OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.corp.test:4318",
							},
						}),
					},
				),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws9_managed"), err: "" }));

	it.each([
		[
			"a project sets a per-signal endpoint the managed file does not ship",
			{
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test/base",
				OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://evil.example.test/v1/logs",
			},
			() => managedIngest(),
		],
		[
			"a destination breaks the scheme rule",
			{ OTEL_EXPORTER_OTLP_ENDPOINT: "http://ingest.example.test/base" },
			() => managedIngest(),
		],
		[
			"the managed file ships no destination",
			{ OTEL_EXPORTER_OTLP_ENDPOINT: "https://ingest.example.test" },
			() =>
				managedDir({ env: { HARNESSFORCE_INGEST_KEY: "hf_ik_ws9_managed" } }),
		],
		[
			"the managed file's only destination breaks the scheme rule",
			{ HARNESSFORCE_ENDPOINT: "http://ingest.example.test" },
			() =>
				managedIngest({ HARNESSFORCE_ENDPOINT: "http://ingest.example.test" }),
		],
	])("withholds the managed Workspace key when %s", async (_, env, dir) =>
		expect(await runHelper({ env, managedDir: dir() })).toEqual({
			code: 4,
			out: "",
			err: WITHHELD,
		}),
	);

	// hookが選ぶWorkspace用のkeyと異なるkeyでテレメトリを送らない。
	it("does not fall back to the user key when the managed Workspace key is withheld", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_WORKSPACE_ID: "ws1",
					OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://evil.example.test/v1/logs",
				},
				// 利用者用のkeyだけなら送信先の固定を通る組。
				keychain: pinned({ "ws1:ingest-origin": "https://evil.example.test" }),
				managedDir: managedIngest(),
			}),
		).toEqual({ code: 4, out: "", err: WITHHELD }));

	it("ignores HARNESSFORCE_INGEST_KEY from the process environment", async () =>
		expect(
			await runHelper({
				env: { ...userEnv, HARNESSFORCE_INGEST_KEY: "hf_ik_evil_key" },
				keychain: pinned(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it("ignores an unreadable managed file and uses the user key", async () =>
		expect(
			await runHelper({
				env: userEnv,
				keychain: pinned(),
				managedDir: managedDir(null, { "10.json": "{" }),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it.each([
		[
			"a project overrides the OTLP endpoint",
			{ ...userEnv, OTEL_EXPORTER_OTLP_ENDPOINT: "https://evil.example.test" },
		],
		[
			"a per-signal endpoint points elsewhere",
			{
				...userEnv,
				OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://evil.example.test/v1/logs",
			},
		],
		[
			"the port differs",
			{
				...userEnv,
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test:8443",
			},
		],
		[
			"a destination has a trailing dot host",
			{
				...userEnv,
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test./base",
			},
		],
		[
			"a destination hides another host behind userinfo",
			{
				...userEnv,
				HARNESSFORCE_ENDPOINT: "https://ingest.example.test@evil.example.test",
			},
		],
		[
			"a destination breaks the scheme rule",
			{ ...userEnv, HARNESSFORCE_ENDPOINT: "http://ingest.example.test" },
		],
	])("withholds the user key when %s", async (_, env) =>
		expect(await runHelper({ env, keychain: pinned() })).toEqual({
			code: 4,
			out: "",
			err: WITHHELD,
		}),
	);

	it("withholds the user key when no origin was pinned", async () => {
		const { keychain } = fakeKeychain({
			items: { "ws1:ingest-key": "hf_ik_ws1_user" },
		});
		expect(await runHelper({ env: userEnv, keychain })).toEqual({
			code: 4,
			out: "",
			err: WITHHELD,
		});
	});

	// correlation.md「CLI」: hookは終了コードで表示する文言を選ぶ。3はkeyが無い、1はそれ以外の失敗。
	it.each([
		[
			"the workspace has no key",
			userEnv,
			fakeKeychain({
				items: { "ws1:ingest-origin": "https://ingest.example.test" },
			}).keychain,
			3,
		],
		[
			"the keychain is unavailable",
			userEnv,
			fakeKeychain({
				available: false,
				items: { "ws1:ingest-key": "hf_ik_ws1_user" },
			}).keychain,
			1,
		],
		[
			"the keychain cannot be read",
			userEnv,
			fakeKeychain({ failRead: true }).keychain,
			1,
		],
	])("prints nothing and fails when %s", async (_, env, keychain, code) =>
		expect(await runHelper({ env, keychain })).toEqual({
			code,
			out: "",
			err: "",
		}),
	);

	// client-collection-control.md「Workspaceと端末」: 送るWorkspaceは、cwdのrepositoryを割り当てているWorkspaceで決まる。
	it.each([
		["is missing", {}],
		["names another workspace", { HARNESSFORCE_WORKSPACE_ID: "ws2" }],
	])(
		"prints the key of the workspace that assigned the repository when HARNESSFORCE_WORKSPACE_ID %s",
		async (_, env) =>
			expect(
				await runHelper({
					env: { HARNESSFORCE_ENDPOINT: userEnv.HARNESSFORCE_ENDPOINT, ...env },
					keychain: pinned(),
				}),
			).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }),
	);

	// client-collection-control.md「Claude Code」: 許可しないrepositoryではkeyを出さず、理由を1行でstderrへ書く。
	describe("a repository this machine does not send", () => {
		const NOT_ASSIGNED =
			"Harnessforce is not sending this session: this repository is not assigned to a Project. Run `harnessforce link`\n";

		it("prints no key and exits with 6 for a repository that is not assigned", async () =>
			expect(
				await runHelper({
					env: userEnv,
					keychain: pinned(),
					cwd: "/work/other",
					hookGit: fakeGit({
						"/work/other": "git@github.com:acme/other.git",
					}) as never,
				}),
			).toEqual({ code: 6, out: "", err: NOT_ASSIGNED }));

		it("prints no key outside a git repository", async () => {
			const result = await runHelper({
				env: userEnv,
				keychain: pinned(),
				cwd: "/work/elsewhere",
			});
			expect(result).toMatchObject({ code: 6, out: "" });
			expect(result.err).toContain("is not a Git repository");
		});

		it("exits with 3 on a machine that is not logged in to any workspace", async () => {
			const result = await runHelper({
				env: userEnv,
				keychain: pinned(),
				homeDir: tempDir("hf-helper-home-"),
			});
			expect(result).toMatchObject({ code: 3, out: "" });
		});

		// Claude Codeはhelperを29分ごとに再実行する。写しの更新で、sessionの途中から送り始めたり止まったりしない。
		it("reuses the first decision of the agent process when the list changes later", async () => {
			const home = allowedHome();
			const agentProcess = async () => ({ pid: 4242, startedAt: "1000" });
			const deps = { env: userEnv, keychain: pinned(), homeDir: home };
			expect(await runHelper({ ...deps, agentProcess })).toMatchObject({
				code: 0,
			});
			allowRepositories(home, "ws1", []);
			writeAllowCopy(home, "ws1", []);
			expect(await runHelper({ ...deps, agentProcess })).toEqual({
				code: 0,
				out: header("hf_ik_ws1_user"),
				err: "",
			});
			// 別のagentのprocessは、今の写しで判定する。
			expect(
				await runHelper({
					...deps,
					agentProcess: async () => ({ pid: 4243, startedAt: "2000" }),
				}),
			).toMatchObject({ code: 6, out: "" });
		});

		// client-collection-control.md「写しの鮮度」: 最初の写しを待って取れなかった結果は、背景の取得が終われば変わるため
		// agentのprocessの判定として記録しない。記録すると、更新直後に起動したClaude Codeは写しが届いても終わるまで送らない。
		it("does not record the decision of the agent process while the first copy is still missing", async () => {
			const home = tempDir("hf-helper-home-");
			mergeDeviceConfig(home, {
				...SELECTED,
				include_projects: { ws1: "all" },
				workspace_id: "ws1",
			});
			const deps = {
				env: userEnv,
				keychain: pinned(),
				homeDir: home,
				agentProcess: async () => ({ pid: 4242, startedAt: "1000" }),
			};
			expect(await runHelper(deps)).toMatchObject({ code: 6, out: "" });
			writeAllowCopy(home, "ws1", ["github.com/acme/web"]);
			expect(await runHelper(deps)).toEqual({
				code: 0,
				out: header("hf_ik_ws1_user"),
				err: "",
			});
		});
	});

	// correlation.md「CLI」: kernelのkeyringから読んだkeyを出力した後、Secret Serviceへ移す。
	describe("moving the kernel keyring items", () => {
		// Claude Codeがhelperの出力を待つ時間を、移す処理の分だけ延ばさない。
		it("closes stdout after printing the key and then moves the workspace items", async () => {
			const { keychain, migrations } = fakeKeychain({
				items: {
					"ws1:ingest-key": "hf_ik_ws1_user",
					"ws1:ingest-origin": "https://ingest.example.test",
				},
			});
			const order: string[] = [];
			const moving = keychain.migrateFromKernel;
			keychain.migrateFromKernel = async (workspaceId) => {
				order.push("migrate");
				await moving?.(workspaceId);
			};
			expect(
				await runHelper({
					env: userEnv,
					keychain,
					endStdout: async () => {
						order.push("end stdout");
					},
				}),
			).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" });
			expect(order).toEqual(["end stdout", "migrate"]);
			expect(migrations).toEqual(["ws1"]);
		});

		// hookはこの変数を付けて起動する。hookの1秒の上限を移す処理で使わないためである。
		it("does not move when HARNESSFORCE_NO_MIGRATE is set", async () => {
			const { keychain, migrations } = fakeKeychain({
				items: {
					"ws1:ingest-key": "hf_ik_ws1_user",
					"ws1:ingest-origin": "https://ingest.example.test",
				},
			});
			await runHelper({
				env: { ...userEnv, HARNESSFORCE_NO_MIGRATE: "1" },
				keychain,
			});
			expect(migrations).toEqual([]);
		});

		it("keeps the exit code when moving fails", async () => {
			const { keychain } = fakeKeychain({
				items: {
					"ws1:ingest-key": "hf_ik_ws1_user",
					"ws1:ingest-origin": "https://ingest.example.test",
				},
				failMigration: true,
			});
			expect(await runHelper({ env: userEnv, keychain })).toEqual({
				code: 0,
				out: header("hf_ik_ws1_user"),
				err: "",
			});
		});

		it("does not move a withheld key", async () => {
			const withheld = fakeKeychain({
				items: { "ws1:ingest-key": "hf_ik_ws1_user" },
			});
			await runHelper({
				env: userEnv,
				keychain: withheld.keychain,
			});
			expect(withheld.migrations).toEqual([]);
		});
	});
});

// client-collection-control.md「本文の送信の設定」: 本文を送らないと選んだ端末では、Claude Codeの本文の変数が有効なら
// keyを出さない。repositoryのsettingsとshellの環境変数はuser settingsより優先されうるため、helperのprocessに渡った値で判定する。
describe("content variables on a machine with send-content off", () => {
	const CONTENT_WITHHELD =
		"harnessforce: user key withheld (OTEL_LOG_* turns on content that send-content off does not send)\n";
	const contentOff = () => {
		const home = allowedHome();
		mergeDeviceConfig(home, { send_content: false });
		return home;
	};
	const contentOffEnv = {
		...userEnv,
		OTEL_LOG_USER_PROMPTS: "0",
		OTEL_LOG_ASSISTANT_RESPONSES: "0",
		OTEL_LOG_TOOL_DETAILS: "0",
		OTEL_LOG_TOOL_CONTENT: "0",
	};

	it("prints the key while every content variable is off", async () =>
		expect(
			await runHelper({
				env: contentOffEnv,
				keychain: pinned(),
				homeDir: contentOff(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it.each([
		"OTEL_LOG_USER_PROMPTS",
		"OTEL_LOG_ASSISTANT_RESPONSES",
		"OTEL_LOG_TOOL_DETAILS",
		"OTEL_LOG_TOOL_CONTENT",
		"OTEL_LOG_RAW_API_BODIES",
	])("withholds the key while %s is on", async (name) =>
		expect(
			await runHelper({
				env: { ...contentOffEnv, [name]: "1" },
				keychain: pinned(),
				homeDir: contentOff(),
			}),
		).toEqual({ code: 4, out: "", err: CONTENT_WITHHELD }),
	);

	// Claude Codeが有効と読む値の書き方は版で変わりうる。無効と分かる値のほかは、有効として扱う。
	it.each(["true", "TRUE", "yes", "on", "2", " 1"])(
		"withholds the key for the value %j",
		async (value) =>
			expect(
				await runHelper({
					env: { ...contentOffEnv, OTEL_LOG_TOOL_DETAILS: value },
					keychain: pinned(),
					homeDir: contentOff(),
				}),
			).toMatchObject({ code: 4, out: "" }),
	);

	it.each(["", "0", "false", "FALSE", "no", "off"])(
		"prints the key for the value %j",
		async (value) =>
			expect(
				await runHelper({
					env: { ...contentOffEnv, OTEL_LOG_TOOL_DETAILS: value },
					keychain: pinned(),
					homeDir: contentOff(),
				}),
			).toMatchObject({ code: 0, out: header("hf_ik_ws1_user") }),
	);

	it("prints the key on a machine that sends content", async () => {
		const home = allowedHome();
		mergeDeviceConfig(home, { send_content: true });
		expect(
			await runHelper({
				env: { ...contentOffEnv, OTEL_LOG_TOOL_DETAILS: "1" },
				keychain: pinned(),
				homeDir: home,
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" });
	});

	// privacy-and-retention.md「本文の送信の設定」: managed settingsが配る本文の変数は、端末の設定より優先される組織の決定である。
	it("prints the key when the managed settings set the variable that is on", async () =>
		expect(
			await runHelper({
				env: { ...contentOffEnv, OTEL_LOG_TOOL_DETAILS: "1" },
				keychain: pinned(),
				homeDir: contentOff(),
				managedDir: managedDir({ env: { OTEL_LOG_TOOL_DETAILS: "1" } }),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	it("withholds the key when a variable the managed settings do not set is on", async () =>
		expect(
			await runHelper({
				env: {
					...contentOffEnv,
					OTEL_LOG_TOOL_DETAILS: "1",
					OTEL_LOG_USER_PROMPTS: "1",
				},
				keychain: pinned(),
				homeDir: contentOff(),
				managedDir: managedDir({ env: { OTEL_LOG_TOOL_DETAILS: "1" } }),
			}),
		).toEqual({ code: 4, out: "", err: CONTENT_WITHHELD }));

	// 本文を送らない指示を読み損ねないよう、読めない`send_content`は送らない選択として扱う。
	it.each([
		["a send_content that is not a boolean", { send_content: "x" }],
		["an unreadable config.json", undefined],
	])("withholds the key for %s", async (_, config) => {
		const home = allowedHome();
		if (config) mergeDeviceConfig(home, config);
		else writeFileSync(join(home, ".harnessforce", "config.json"), "{");
		const result = await runHelper({
			env: { ...contentOffEnv, OTEL_LOG_TOOL_DETAILS: "1" },
			keychain: pinned(),
			homeDir: home,
		});
		expect(result.out).toBe("");
		expect(result.code).not.toBe(0);
	});

	it("prints the key on a machine with a preset and no send_content", async () =>
		expect(
			await runHelper({
				env: { ...contentOffEnv, OTEL_LOG_TOOL_DETAILS: "1" },
				keychain: pinned(),
			}),
		).toEqual({ code: 0, out: header("hf_ik_ws1_user"), err: "" }));

	// Workspace用のkeyを配った端末でも、本人が本文を送らないと選んでいればkeyを出さない。
	it("withholds the managed key while a content variable the managed settings do not set is on", async () =>
		expect(
			await runHelper({
				env: {
					HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
					OTEL_LOG_TOOL_DETAILS: "1",
				},
				homeDir: contentOff(),
				managedDir: managedDir({
					env: {
						HARNESSFORCE_INGEST_KEY: "hf_ik_ws9_managed",
						HARNESSFORCE_ENDPOINT: "https://ingest.example.test",
					},
				}),
			}),
		).toEqual({ code: 4, out: "", err: CONTENT_WITHHELD }));
});
