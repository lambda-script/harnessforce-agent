import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	acquireLock,
	health,
	IS_WINDOWS,
	log,
	paths,
	readConfig,
	spawnForwarder,
} from "./lib/common.mjs";
import { createCa, createServerCertificate } from "./lib/x509.mjs";

// 試作の`harnessforce login`の転送口の部分: CAと証明書とtokenを置き、`config.toml`の`[otel]`とhookを書き、
// launchModeが`hook`（Windows）なら転送口を起動する。`--spawn-only`は起動だけを行う（Codexのtoolとして実行する場面）。

const [stateDir, ...rest] = process.argv.slice(2);
const option = (name) => {
	const index = rest.indexOf(`--${name}`);
	return index < 0 ? undefined : rest[index + 1];
};
const p = paths(stateDir);
const script = (name) => fileURLToPath(new URL(name, import.meta.url));

async function launch() {
	if (readConfig(stateDir).launchMode !== "hook") return;
	if ((await health(stateDir, undefined)).kind !== "absent") return;
	const release = await acquireLock(stateDir, 3_000);
	if (!release) return;
	try {
		if ((await health(stateDir, undefined)).kind !== "absent") return;
		log(stateDir, "login", `started the forwarder ${await spawnForwarder(stateDir, "login")}`);
	} finally {
		release();
	}
}

if (!rest.includes("--spawn-only")) {
	mkdirSync(stateDir, { recursive: true, mode: 0o700 });
	if (IS_WINDOWS)
		// 継承を切り、利用者だけにfull controlを与える。
		execFileSync("icacls", [
			stateDir,
			"/inheritance:r",
			"/grant:r",
			`${process.env.USERDOMAIN}\\${process.env.USERNAME}:(OI)(CI)F`,
		]);
	else chmodSync(stateDir, 0o700);
	const ca = createCa("Harnessforce local forwarder CA (probe)");
	const server = createServerCertificate(ca);
	const secret = (path, content) => writeFileSync(path, content, { mode: 0o600 });
	secret(p.caCert, ca.cert);
	secret(p.caKey, ca.key);
	secret(p.cert, server.cert);
	secret(p.key, server.key);
	secret(p.token, `${randomBytes(32).toString("base64url")}\n`);
	const port = Number(option("port"));
	writeFileSync(
		p.config,
		JSON.stringify({
			port,
			sinkUrl: option("sink"),
			allowedRoot: option("allowed"),
			idleMs: Number(option("idle-ms") ?? 300_000),
			launchMode: option("launch-mode") ?? (IS_WINDOWS ? "hook" : "helper"),
		}),
	);
	const exporter = (path) =>
		`{ otlp-http = { endpoint = "https://127.0.0.1:${port}/v1/${path}", protocol = "json", tls = { ca-certificate = '${p.caCert}' } } }`;
	const hooks = [
		["SessionStart", false],
		["UserPromptSubmit", true],
		["SubagentStart", true],
		["PostToolUse", true],
		["Stop", true],
	]
		.map(
			([event, isAsync]) => `[[hooks.${event}]]
[[hooks.${event}.hooks]]
type = "command"
command = 'node ${script("hook.mjs")} ${stateDir} ${event}'
timeout = ${Number(option("hook-timeout") ?? 10)}
${isAsync ? "async = true\n" : ""}`,
		)
		.join("\n");
	const codexHome = option("codex-home");
	mkdirSync(codexHome, { recursive: true });
	writeFileSync(
		join(codexHome, "config.toml"),
		`${
			option("model-url")
				? `model = "gpt-5.1-codex"
model_provider = "probe"

[model_providers.probe]
name = "probe"
base_url = "${option("model-url")}/v1"
wire_api = "responses"
env_key = "PROBE_MODEL_KEY"

`
				: ""
		}[otel]
log_user_prompt = false
log_agent_responses = false
headers_helper = 'node ${script("helper.mjs")} ${stateDir}'
headers_helper_refresh_interval_ms = 60000
exporter = ${exporter("logs")}
trace_exporter = ${exporter("traces")}
metrics_exporter = ${exporter("metrics")}

${hooks}`,
	);
}
await launch();
