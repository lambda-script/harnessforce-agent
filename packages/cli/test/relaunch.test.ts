import { type ChildProcess, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { relaunchHf } from "../src/relaunch.js";

// 起動し直したprocessの代わりに、終了コードを返すだけのNode.jsを起動する。
const exitingWith =
	(code: number, seen: Record<string, string>[] = []) =>
	(env: Record<string, string>): ChildProcess => {
		seen.push(env);
		return spawn(process.execPath, ["-e", `process.exit(${code})`], { env });
	};

describe("relaunching harnessforce without Node runtime variables", () => {
	// `config set`は、`off`とログイン済みでない場合も、値とログインの状態による分岐の前に起動し直す。
	it.each([
		["login"],
		["logout"],
		["run"],
		["import"],
		["hook"],
		["recordings", "upload", "a.rrweb.ndjson.gz"],
		["config", "set", "send-content", "on"],
		["config", "set", "send-content", "off"],
	])(
		"relaunches harnessforce %j and ends with the relaunched exit code",
		async (...argv) => {
			const seen: Record<string, string>[] = [];
			const err: string[] = [];
			const out: string[] = [];
			const code = await relaunchHf(argv, {
				platform: "linux",
				isCodexCloud: () => false,
				env: { HTTPS_PROXY: "http://p", PATH: "/usr/bin" },
				spawnSelf: exitingWith(7, seen),
				stdout: (text) => out.push(text),
				stderr: (text) => err.push(text),
			});
			expect(code).toBe(7);
			expect(seen[0]?.HTTPS_PROXY).toBeUndefined();
			expect(JSON.parse(seen[0]?.HARNESSFORCE_RUNTIME_ENV ?? "")).toEqual({
				HTTPS_PROXY: "http://p",
			});
			expect(err).toEqual([]);
		},
	);

	it.each([
		["insights"],
		["insights", "--json"],
		["insights", "--all", "--show-report"],
		["insights", "--quiet"],
	])("relaunches harnessforce %j", async (...argv) => {
		const seen: Record<string, string>[] = [];
		const code = await relaunchHf(argv, {
			platform: "linux",
			isCodexCloud: () => false,
			env: { NODE_OPTIONS: "--x" },
			spawnSelf: exitingWith(0, seen),
			stdout: () => {},
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(seen[0]?.NODE_OPTIONS).toBeUndefined();
	});

	// tokenやkeyを送るcommandを足したとき、起動し直す集合へ入れ忘れると、TLSとproxyの変数を受け継いだまま送る。
	const src = fileURLToPath(new URL("../src/", import.meta.url));
	const sendingDirs = readdirSync(src, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && entry.name !== "credentials")
		.map((entry) => entry.name)
		.filter((dir) =>
			readdirSync(join(src, dir), { recursive: true, encoding: "utf8" })
				.filter((file) => file.endsWith(".ts"))
				.some((file) =>
					/\b(verifyCliAccess|createApiTokenSession)\b/.test(
						readFileSync(join(src, dir, file), "utf8"),
					),
				),
		);
	it("finds the commands that send an ApiToken", () => {
		expect(sendingDirs.sort()).toEqual([
			"allow",
			"config",
			"import",
			"insights",
			"link",
			"login",
			"logout",
			"run",
			"session",
			"status",
		]);
	});
	// ApiTokenを送る呼び出し。`config`は`set`だけが、`allow`は写しを取得する`--refresh`だけが送りうる。
	const sendingArgv = (dir: string) =>
		dir === "config"
			? ["config", "set", "send-content", "on"]
			: dir === "allow"
				? ["allow", "--refresh"]
				: dir === "login"
					? ["login", "--preset", "metadata"]
					: [dir];
	it.each(sendingDirs)(
		"relaunches harnessforce %s, which sends an ApiToken",
		async (command) => {
			expect(
				await relaunchHf(sendingArgv(command), {
					platform: "linux",
					isCodexCloud: () => false,
					env: { NODE_OPTIONS: "--x" },
					spawnSelf: exitingWith(0),
					stdout: () => {},
					stderr: () => {},
				}),
			).toBe(0);
		},
	);

	it("relaunches harnessforce check --issue, which sends an ApiToken to resolve the Issue", async () => {
		expect(
			await relaunchHf(["check", "--issue", "ENG-42"], {
				platform: "linux",
				isCodexCloud: () => false,
				env: { NODE_OPTIONS: "--x" },
				spawnSelf: exitingWith(0),
				stdout: () => {},
				stderr: () => {},
			}),
		).toBe(0);
	});

	// insightsの`record`、`clear`、`--no-send`を付けた分析、誤った引数は通信を行わない。
	// `config get`は通信を行わない。
	it.each([
		["otel-headers"],
		["config", "get", "send-content"],
		["insights", "record"],
		["insights", "clear"],
		["insights", "schedule"],
		["insights", "--no-send"],
		["insights", "--json", "--no-send"],
		["insights", "--unknown"],
		// 写しと端末の記録だけで決める判定は、通信を行わない。
		["allow", "--agent", "claude_code", "--session-start"],
		["check"],
		["check", "--json"],
		["--version"],
		[],
	])("does not relaunch %j", async (...argv) => {
		expect(
			await relaunchHf(argv.flat(), {
				platform: "linux",
				isCodexCloud: () => false,
				env: { NODE_OPTIONS: "--x" },
				spawnSelf: () => {
					throw new Error("must not relaunch");
				},
				stdout: () => {},
				stderr: () => {},
			}),
		).toBeUndefined();
	});

	it("continues in the same process without runtime variables", async () => {
		expect(
			await relaunchHf(["login"], {
				platform: "linux",
				isCodexCloud: () => false,
				env: { PATH: "/usr/bin" },
				spawnSelf: () => {
					throw new Error("must not relaunch");
				},
				stdout: () => {},
				stderr: () => {},
			}),
		).toBeUndefined();
	});

	it("ends with the restart message when the relaunch fails", async () => {
		const err: string[] = [];
		const out: string[] = [];
		const code = await relaunchHf(["import"], {
			platform: "linux",
			isCodexCloud: () => false,
			env: { NODE_EXTRA_CA_CERTS: "/x.pem" },
			spawnSelf: () => {
				throw new Error("EAGAIN");
			},
			stdout: (text) => out.push(text),
			stderr: (text) => err.push(text),
		});
		expect(code).toBe(1);
		expect(err).toEqual(["Could not restart harnessforce\n"]);
	});

	// correlation.md「hook」: hookはどの失敗でもsessionを止めず、常にexit 0で終える。
	it("lets the hook skip with exit 0 when the relaunch fails", async () => {
		const err: string[] = [];
		const out: string[] = [];
		const code = await relaunchHf(["hook", "session-start"], {
			platform: "linux",
			isCodexCloud: () => false,
			env: { NODE_EXTRA_CA_CERTS: "/x.pem" },
			spawnSelf: () => {
				throw new Error("EAGAIN");
			},
			stdout: (text) => out.push(text),
			stderr: (text) => err.push(text),
		});
		expect(code).toBe(0);
		expect(err).toEqual([
			"harnessforce: session registration skipped (restart failed)\n",
		]);
		// correlation.md「hookの警告」: Codexのhookは平文の警告1行だけを出す。
		expect(out).toEqual(["Could not restart the Harnessforce hook\n"]);
	});
});

describe("relaunching harnessforce collect in a Codex cloud VM", () => {
	const proxied = {
		HTTPS_PROXY: "http://proxy.internal:8080",
		NODE_EXTRA_CA_CERTS: "/etc/ssl/proxy-ca.crt",
		HARNESSFORCE_INGEST_KEY: "placeholder",
	};

	it("keeps the proxy, CA, and key variables and turns on NODE_USE_ENV_PROXY", async () => {
		const seen: Record<string, string>[] = [];
		const code = await relaunchHf(["collect"], {
			platform: "linux",
			isCodexCloud: () => true,
			env: proxied,
			spawnSelf: exitingWith(0, seen),
			stdout: () => {},
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(seen[0]).toMatchObject({ ...proxied, NODE_USE_ENV_PROXY: "1" });
		expect(seen[0]?.HARNESSFORCE_RUNTIME_ENV).toBeUndefined();
	});

	it.each([
		["a machine without the cloud marker", ["collect"], false],
		["setup, which sends nothing", ["collect", "setup", "codex"], true],
	])("does not relaunch on %s", async (_name, argv, isCloud) => {
		const code = await relaunchHf(argv, {
			platform: "linux",
			isCodexCloud: () => isCloud,
			env: proxied,
			spawnSelf: () => {
				throw new Error("must not relaunch");
			},
			stdout: () => {},
			stderr: () => {},
		});
		expect(code).toBeUndefined();
	});

	it("ends with 0 so the task goes on when the relaunch fails", async () => {
		const err: string[] = [];
		const code = await relaunchHf(["collect", "--watch"], {
			platform: "linux",
			isCodexCloud: () => true,
			env: proxied,
			spawnSelf: () => {
				throw new Error("spawn failed");
			},
			stdout: () => {},
			stderr: (text) => err.push(text),
		});
		expect(code).toBe(0);
		expect(err).toEqual([]);
	});
});

describe("relaunching harnessforce recordings upload in a Claude Code cloud VM", () => {
	const argv = ["recordings", "upload", "a.rrweb.ndjson.gz"];
	const cloud = {
		CLAUDE_CODE_REMOTE: "true",
		HTTPS_PROXY: "http://proxy.internal:8080",
		NODE_EXTRA_CA_CERTS: "/etc/ssl/proxy-ca.crt",
	};

	// network secretはproxyを通る要求にだけ付くため、proxyとCAの変数を残して起動し直す。
	it("keeps the proxy and CA variables and turns on NODE_USE_ENV_PROXY", async () => {
		const seen: Record<string, string>[] = [];
		const code = await relaunchHf(argv, {
			platform: "linux",
			isCodexCloud: () => false,
			env: cloud,
			spawnSelf: exitingWith(0, seen),
			stdout: () => {},
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(seen[0]).toMatchObject({ ...cloud, NODE_USE_ENV_PROXY: "1" });
	});

	it("ends with 0 and says why when the relaunch fails", async () => {
		const out: string[] = [];
		const code = await relaunchHf(argv, {
			platform: "linux",
			isCodexCloud: () => false,
			env: cloud,
			spawnSelf: () => {
				throw new Error("spawn failed");
			},
			stdout: (text) => out.push(text),
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(out).toEqual([
			"Recording not uploaded: could not restart harnessforce\n",
		]);
	});
});
