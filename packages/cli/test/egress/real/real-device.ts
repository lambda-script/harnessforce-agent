import { spawn } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CapturedRequest } from "@harnessforce/test-support/egress/receiver";
import type { EgressScenario } from "@harnessforce/test-support/egress/scenarios";
import { tempDir } from "@harnessforce/test-support/temp-dir";
import { onTestFinished } from "vitest";
import {
	CONTEXT,
	dropPresetAfterLogin,
	type EgressFixture,
	egressFixture,
} from "../fixture.js";

// 送信の実物の回帰test: 実物のagentを動かす端末。一時のhomeと、`harnessforce`（保存先だけを差し替えたCLI）と
// ブラウザの代わりを置いたPATHで、`harnessforce login`を手元の受け口へ行う。利用者のhomeとkeychainには触れない。

const CLI_BIN = fileURLToPath(
	new URL("../../../egress-dist/bin.js", import.meta.url),
);

// `harnessforce login`が開くブラウザの代わり。authorizationのURLを受け、loopbackへauthorization codeを返す。
const OPENER = `#!/usr/bin/env node
const authorization = new URL(process.argv[2]);
const callback = new URL(authorization.searchParams.get("redirect_uri"));
callback.searchParams.set("code", process.env.EGRESS_LOGIN_CODE);
callback.searchParams.set("state", authorization.searchParams.get("state"));
await fetch(callback, { redirect: "manual" });
`;

type Finished = { code: number | null; stdout: string; stderr: string };

export type RealDevice = EgressFixture & {
	// agentとCLIへ渡す環境変数。この端末の環境変数は、PATHのほかは引き継がない。
	env: Record<string, string>;
	spawn(
		command: string,
		args: readonly string[],
		options?: {
			cwd?: string;
			env?: Record<string, string>;
			timeoutMs?: number;
		},
	): Promise<Finished>;
	// 手元の受け口のWorkspaceへloginする。
	login(workspaceId: string): Promise<void>;
	// loginの後に、Harnessforceのingestへ届いた要求。
	ingestRequests(): CapturedRequest[];
	sessionRequests(): CapturedRequest[];
};

// この端末のhomeで起動した転送口（Codexのhelperかhookが起動し、接続元が終わった後も5分残る）を止める。
// 環境変数を読めるLinuxだけで探す。ほかのOSでは、転送口が自分で終了するのを待つ。
function stopForwarders(home: string, cliBin: string) {
	let pids: string[] = [];
	try {
		pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
	} catch {
		return;
	}
	for (const pid of pids) {
		try {
			const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
			const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
			if (
				args.includes(cliBin) &&
				args.includes("forward") &&
				env.includes(`HOME=${home}`)
			)
				process.kill(Number(pid), "SIGTERM");
		} catch {}
	}
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise((resolve) => server.close(resolve));
	return port;
}

function executable(dir: string, name: string, content: string) {
	const path = join(dir, name);
	writeFileSync(path, content);
	chmodSync(path, 0o755);
}

export async function realDevice(
	scenario: EgressScenario,
	// 既定のWorkspaceに足すものと、loginするWorkspaceの順。既定は、足したWorkspace、既定のWorkspaceの順。
	options: Parameters<typeof egressFixture>[1] & {
		logins?: readonly string[];
		// 動かすCLIのbin.js。既定は、保存先だけを差し替えたCLIである。
		cliBin?: string;
	} = {},
): Promise<RealDevice> {
	const { logins, cliBin = CLI_BIN, ...extra } = options;
	const fixture = await egressFixture(scenario, extra);
	onTestFinished(() => stopForwarders(fixture.home, cliBin));
	const bin = tempDir("hf-egress-bin-");
	executable(
		bin,
		"harnessforce",
		`#!/bin/sh\nexec "${process.execPath}" "${cliBin}" "$@"\n`,
	);
	for (const opener of ["xdg-open", "open"]) executable(bin, opener, OPENER);
	const env = {
		HOME: fixture.home,
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		TMPDIR: tempDir("hf-egress-tmp-"),
		LANG: "C.UTF-8",
		TERM: "xterm-256color",
		HARNESSFORCE_EGRESS_KEYCHAIN: join(fixture.home, "egress-keychain.json"),
	};
	const run: RealDevice["spawn"] = (command, args, options = {}) =>
		new Promise((resolve, reject) => {
			const child = spawn(command, args, {
				cwd: options.cwd ?? fixture.sessionCwd,
				env: { ...env, ...options.env },
				stdio: ["ignore", "pipe", "pipe"],
				timeout: options.timeoutMs ?? 120_000,
				killSignal: "SIGKILL",
			});
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
			child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
			child.on("error", reject);
			child.on("close", (code) =>
				resolve({
					code,
					stdout: Buffer.concat(out).toString("utf8"),
					stderr: Buffer.concat(err).toString("utf8"),
				}),
			);
		});

	const login: RealDevice["login"] = async (workspaceId) => {
		const result = await run(
			"harnessforce",
			[
				"login",
				"--url",
				fixture.hf.url,
				// 既定のport（8080）がこの端末で使われていても動くよう、空いたportで待ち受ける。
				"--port",
				String(await freePort()),
			],
			{ env: { EGRESS_LOGIN_CODE: fixture.hf.loginCode(workspaceId) } },
		);
		if (result.code !== 0)
			throw new Error(
				`login to the fake Harnessforce failed: ${result.stdout}${result.stderr}`,
			);
	};
	for (const workspaceId of logins ?? [
		...(extra.workspaces ?? []).map((workspace) => workspace.id),
		CONTEXT.workspaceId,
	])
		await login(workspaceId);
	dropPresetAfterLogin(scenario, fixture.home);
	// loginを自分で行う場面は、login自体は`/v1/`へ送らないため、ingestへ届いた要求をそのまま数えられる。
	const before = fixture.hf.receiver.requests.length;
	const sessionRequests = () => fixture.hf.receiver.requests.slice(before);
	return {
		...fixture,
		env,
		spawn: run,
		login,
		sessionRequests,
		ingestRequests: () =>
			sessionRequests().filter(
				(request) =>
					request.path.startsWith("/v1/") &&
					!request.path.startsWith("/v1/client-status"),
			),
	};
}
