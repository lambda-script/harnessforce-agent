let node_child_process = require("node:child_process");
let node_os = require("node:os");
let node_path = require("node:path");
let node_perf_hooks = require("node:perf_hooks");
let node_crypto = require("node:crypto");
let node_fs_promises = require("node:fs/promises");
let node_fs = require("node:fs");
let node_readline = require("node:readline");
let node_timers_promises = require("node:timers/promises");
// ../../packages/agent-core/src/object.ts
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
// ../../packages/agent-core/src/url.ts
const LOOPBACK_HOSTS = /* @__PURE__ */ new Set([
	"localhost",
	"127.0.0.1",
	"[::1]"
]);
function parseAllowedUrl(value) {
	if (!value) return void 0;
	let url;
	try {
		url = new URL(value);
	} catch {
		return;
	}
	return url.protocol === "https:" || url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) ? url : void 0;
}
function underBase(base, path) {
	const url = new URL(base.origin);
	url.pathname = `${base.pathname.replace(/\/+$/, "")}/${path}`;
	return url;
}
// ../../packages/agent-core/src/cloud.ts
const isClaudeCodeCloud = (env) => env.CLAUDE_CODE_REMOTE === "true";
const PRODUCTION_HOST = "harnessforce.dev";
/**
* environments.md「接続先」: buildの接続先（`apps/web`）から、同じ環境の`apps/ingest`のbaseを導く。productionは
* `harnessforce.dev`と`ingest.harnessforce.dev`、他の環境は`<環境>.harnessforce.dev`と`<環境>-ingest.harnessforce.dev`である。
* cloudのsessionはこのbaseにだけ送る。導けない接続先（localhostなど、cloudのVMから届かないもの）ではundefined。
*/
function cloudIngestBaseFor(webUrl) {
	const url = parseAllowedUrl(webUrl);
	if (url?.protocol !== "https:") return void 0;
	if (url.hostname === PRODUCTION_HOST) return new URL(`https://ingest.${PRODUCTION_HOST}`);
	const environment = url.hostname.slice(0, -`.${PRODUCTION_HOST}`.length);
	return url.hostname.endsWith(`.${PRODUCTION_HOST}`) && /^[a-z0-9-]+$/.test(environment) ? new URL(`https://${environment}-ingest.${PRODUCTION_HOST}`) : void 0;
}
const KEY_CONFIGURATION_TIMEOUT_MS = 2e3;
/**
* cli-collection.md「cloudでの構成」: proxyが付けるkeyの構成をingestから読む。読めなければundefinedで、呼び出し側は
* `metadata`として扱う。`Authorization`は付けず、redirectは追わない。
*/
async function readKeyConfiguration(ingestBase, fetchImpl) {
	try {
		const response = await fetchImpl(underBase(ingestBase, "v1/key-configuration"), {
			method: "GET",
			redirect: "error",
			signal: AbortSignal.timeout(KEY_CONFIGURATION_TIMEOUT_MS)
		});
		if (!response.ok) {
			await response.body?.cancel();
			return;
		}
		const body = await response.json();
		if (!isObject(body)) return void 0;
		const { preset, send_content } = body;
		return preset === "metadata" || preset === "team" ? {
			preset,
			sendContent: send_content === true
		} : void 0;
	} catch {
		return;
	}
}
const NO_WHITE_SPACE = new RegExp(`^[^\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+$`);
const isToken$1 = (value, maxLength = 256) => {
	const length = [...value].length;
	return length >= 1 && length <= maxLength && NO_WHITE_SPACE.test(value);
};
const INSTANT_YEAR = "(?:1(?:6(?:7[7-9]|[89]\\d)|[7-9]\\d\\d)|2(?:[01]\\d\\d|2(?:[0-5]\\d|6[0-2])))";
const instantPattern = (seconds) => `^${INSTANT_YEAR}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:${seconds}(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$`;
const INSTANT_PATTERN = instantPattern("\\d{2}(?:\\.\\d+)?");
const INSTANT_PARTS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const INSTANT$1 = new RegExp(INSTANT_PATTERN);
const MIN_INSTANT_MS = Date.UTC(1677, 8, 21, 0, 12, 44);
const MAX_INSTANT_MS = Date.UTC(2262, 3, 11, 23, 47, 16);
function isInstant(value) {
	const parts = INSTANT$1.test(value) ? INSTANT_PARTS.exec(value) : null;
	if (!parts) return false;
	const [, ...fields] = parts;
	const [year, month, day, hour, minute, second] = fields.slice(0, 6).map(Number);
	const [fraction = "", sign, offsetHours = "0", offsetMinutes = "0"] = fields.slice(6);
	const localMs = Date.UTC(year, month - 1, day, hour, minute, second);
	const local = new Date(localMs);
	if (!(local.getUTCFullYear() === year && local.getUTCMonth() === month - 1 && local.getUTCDate() === day && local.getUTCHours() === hour && local.getUTCMinutes() === minute && local.getUTCSeconds() === second)) return false;
	const secondMs = localMs - (sign === "-" ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes)) * 6e4;
	const nanos = Number(fraction.slice(0, 9) || "0");
	return secondMs >= MIN_INSTANT_MS && !(secondMs > MAX_INSTANT_MS || secondMs === MAX_INSTANT_MS && nanos > 0);
}
// ../../packages/semconv/dist/repository.js
const SCHEME_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_LIKE = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/;
const HOST = /^[a-z0-9.-]+$/;
const SEGMENT = /^[A-Za-z0-9_.-]+$/;
function splitRemote(remote) {
	if (SCHEME_URL.test(remote)) {
		let url;
		try {
			url = new URL(remote);
		} catch {
			return;
		}
		return url.protocol === "file:" ? void 0 : {
			host: url.hostname,
			path: url.pathname
		};
	}
	const scp = SCP_LIKE.exec(remote);
	return scp?.[1] && scp[2] ? {
		host: scp[1],
		path: scp[2]
	} : void 0;
}
function normalizeRepository(remoteUrl) {
	const location = splitRemote(remoteUrl.trim());
	if (!location) return void 0;
	const lowerHost = location.host.toLowerCase();
	const host = lowerHost === "ssh.github.com" ? "github.com" : lowerHost;
	const segments = location.path.replace(/\/+$/, "").replace(/\.git$/, "").replace(/^\/+/, "").split("/");
	if (segments.length !== 2 || !HOST.test(host) || !segments.every((segment) => SEGMENT.test(segment))) return void 0;
	const [owner, name] = host === "github.com" ? segments.map((segment) => segment.toLowerCase()) : segments;
	return `${host}/${owner}/${name}`;
}
// ../../packages/agent-core/src/config/canonical.ts
const byCodeUnit$1 = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function canonicalJson(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (typeof value === "object" && value !== null) return `{${Object.keys(value).sort(byCodeUnit$1).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
	return JSON.stringify(value);
}
const sha256 = (data) => (0, node_crypto.createHash)("sha256").update(data).digest("hex");
const hashValue = (value) => sha256(Buffer.from(canonicalJson(value), "utf8"));
function hashFileContent(content) {
	const normalized = content.includes("\r\n") ? Buffer.from(content.toString("latin1").replace(/\r\n/g, "\n"), "latin1") : content;
	return sha256(normalized);
}
function sortComponents(components) {
	return [...components].sort((a, b) => byCodeUnit$1(a.kind, b.kind) || byCodeUnit$1(a.source, b.source) || byCodeUnit$1(a.id, b.id));
}
// ../../packages/agent-core/src/config/files.ts
const MAX_DEPTH = 8;
const MAX_FILE_BYTES$1 = 1048576;
var CollectionExpired = class extends Error {};
async function readFileIfExists(path, guard) {
	guard();
	const info = await (0, node_fs_promises.stat)(path).catch(() => void 0);
	if (!info?.isFile() || info.size > MAX_FILE_BYTES$1) return void 0;
	return readAtMost(path, MAX_FILE_BYTES$1).catch(() => void 0);
}
async function readAtMost(path, maxBytes) {
	const handle = await (0, node_fs_promises.open)(path, "r");
	try {
		const buffer = Buffer.allocUnsafe(maxBytes + 1);
		let length = 0;
		while (length < buffer.length) {
			const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
			if (bytesRead === 0) break;
			length += bytesRead;
		}
		return length > maxBytes ? void 0 : Buffer.from(buffer.subarray(0, length));
	} finally {
		await handle.close();
	}
}
async function exists(path, guard) {
	guard();
	return (0, node_fs_promises.stat)(path).then(() => true, () => false);
}
async function readJsonObjectFile(path, guard) {
	const content = await readFileIfExists(path, guard);
	if (!content) return void 0;
	try {
		const value = JSON.parse(content.toString("utf8"));
		return isObject(value) ? value : void 0;
	} catch {
		return;
	}
}
async function entries(dir, guard) {
	guard();
	return (await (0, node_fs_promises.readdir)(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => !entry.name.startsWith("."));
}
async function kindOf(dir, entry, guard) {
	if (entry.isFile()) return "file";
	if (entry.isDirectory()) return "directory";
	if (!entry.isSymbolicLink()) return void 0;
	guard();
	const target = await (0, node_fs_promises.stat)((0, node_path.join)(dir, entry.name)).catch(() => void 0);
	if (target?.isFile()) return "file";
	return target?.isDirectory() ? "directory" : void 0;
}
async function listFiles(dir, ext, recursive, guard) {
	const found = [];
	const visited = /* @__PURE__ */ new Set();
	const walk = async (relative, depth) => {
		const current = relative ? (0, node_path.join)(dir, relative) : dir;
		guard();
		const real = await (0, node_fs_promises.realpath)(current).catch(() => void 0);
		if (real === void 0 || visited.has(real)) return;
		visited.add(real);
		for (const entry of await entries(current, guard)) {
			const path = relative ? `${relative}/${entry.name}` : entry.name;
			const kind = await kindOf(current, entry, guard);
			if (kind === "file" && entry.name.endsWith(ext)) found.push(path);
			if (kind === "directory" && recursive && depth < MAX_DEPTH) await walk(path, depth + 1);
		}
	};
	await walk("", 0);
	return found;
}
async function listDirectories(dir, guard) {
	const names = [];
	for (const entry of await entries(dir, guard)) if (await kindOf(dir, entry, guard) === "directory") names.push(entry.name);
	return names;
}
// ../../packages/agent-core/src/config/hash-input.ts
function withoutSecrets(entry) {
	const { env, headers, url, args: _args, ...rest } = entry;
	const result = rest;
	if (isObject(env)) result.env = Object.keys(env).sort(byCodeUnit$1);
	if (isObject(headers)) result.headers = Object.keys(headers).sort(byCodeUnit$1);
	const strippedUrl = typeof url === "string" ? withoutCredentials(url) : void 0;
	if (strippedUrl !== void 0) result.url = strippedUrl;
	return result;
}
function withoutCredentials(url) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		return;
	}
	parsed.username = "";
	parsed.password = "";
	parsed.search = "";
	parsed.hash = "";
	return parsed.href;
}
const reduceHookGroup = (group) => isObject(group) && Array.isArray(group.hooks) ? {
	...group,
	hooks: group.hooks.map((handler) => isObject(handler) ? withoutSecrets(handler) : handler)
} : group;
function hashInput(kind, value) {
	if (kind === "mcp_server" && isObject(value)) return withoutSecrets(value);
	if (kind === "hook" && Array.isArray(value)) return value.map(reduceHookGroup);
	return value;
}
// ../../packages/agent-core/src/config/scope.ts
const MAX_COMPONENTS = 1e3;
var TooManyComponents = class extends Error {};
var Sink = class {
	guard;
	components = [];
	constructor(guard) {
		this.guard = guard;
	}
	add(component) {
		if (!isToken$1(component.id)) return;
		if (this.components.length >= MAX_COMPONENTS) throw new TooManyComponents();
		this.components.push(component);
	}
	hasDuplicates() {
		return new Set(this.components.map((c) => `${c.kind}\0${c.source}\0${c.id}`)).size !== this.components.length;
	}
	scope = (source, idPrefix = "", version) => {
		const add = (kind, id, hash) => this.add({
			kind,
			source,
			id: `${idPrefix}${id}`,
			...version === void 0 ? {} : { version },
			hash
		});
		return {
			guard: this.guard,
			addValue: (kind, id, value) => add(kind, id, hashValue(hashInput(kind, value))),
			addFile: async (kind, id, path) => {
				const content = await readFileIfExists(path, this.guard);
				if (content) add(kind, id, hashFileContent(content));
			}
		};
	};
};
const absoluteEnv = (value) => value && (0, node_path.isAbsolute)(value) ? value : void 0;
const withoutExt = (path, ext) => path.slice(0, -ext.length);
const colonName = (path) => withoutExt(path, ".md").replace(/\//g, ":");
async function collectLayout(s, layout) {
	if (layout.skills) for (const name of await listDirectories(layout.skills, s.guard)) await s.addFile("skill", name, (0, node_path.join)(layout.skills, name, "SKILL.md"));
	if (layout.agents) for (const path of await listFiles(layout.agents, ".md", true, s.guard)) await s.addFile("agent", colonName(path), (0, node_path.join)(layout.agents, path));
	if (layout.commands) for (const path of await listFiles(layout.commands, ".md", true, s.guard)) await s.addFile("command", colonName(path), (0, node_path.join)(layout.commands, path));
	if (layout.workflows) for (const path of await listFiles(layout.workflows, ".js", false, s.guard)) await s.addFile("workflow", withoutExt(path, ".js"), (0, node_path.join)(layout.workflows, path));
}
async function collectRules(s, base, names, rulesDir) {
	for (const name of names) await s.addFile("rule", name, (0, node_path.join)(base, name));
	if (rulesDir) for (const path of await listFiles(rulesDir, ".md", true, s.guard)) await s.addFile("rule", `rules/${path}`, (0, node_path.join)(rulesDir, path));
}
function collectHooks(s, hooks) {
	if (!isObject(hooks)) return;
	for (const [event, value] of Object.entries(hooks)) s.addValue("hook", event, value);
}
function collectMcpServers(s, servers) {
	if (!isObject(servers)) return;
	for (const [name, value] of Object.entries(servers)) if (isObject(value)) s.addValue("mcp_server", name, value);
}
// ../../packages/agent-core/src/hook-warning.ts
const RESTART_FAILED_WARNING = "Could not restart the Harnessforce hook";
const INVALID_ENDPOINT_WARNING = "The Harnessforce destination is invalid. Run `harnessforce login` again";
const REGISTRATION_FAILED_WARNING = "Harnessforce session registration failed. Check your network connection";
const REVOKED_KEY_MESSAGES = {
	user: "Your ingest key has been revoked. Run `harnessforce login`",
	workspace: "The Workspace's ingest key has been revoked. Contact a Workspace administrator",
	plugin: "The ingest key in the harnessforce plugin settings has been revoked. Set a new one with `claude plugin configure harnessforce@harnessforce-agent --values-stdin`"
};
const CLOUD_NETWORK_SECRET_MISSING_WARNING = "Harnessforce did not record this cloud session because its environment has no network secret for the Harnessforce ingest. Add one in the environment settings";
const CLOUD_INGEST_UNREACHABLE_WARNING = "Harnessforce could not reach its ingest from this cloud session. Add a network secret for the Harnessforce ingest in the environment settings";
const CLOUD_INGEST_TIMED_OUT_WARNING = "Harnessforce's ingest did not answer in time at the start of this cloud session. The hooks send the session again with the first prompt";
const CLOUD_URL_NOT_HARNESSFORCE_WARNING = "Harnessforce did not record this cloud session because HARNESSFORCE_URL in its environment is not a Harnessforce address. Fix it in the environment settings";
const notConfiguredWarning = (agent) => agent === "claude_code" ? "Harnessforce sending is not configured. Run `/harnessforce:setup`" : "Harnessforce sending is not configured. Run `harnessforce login`";
const stopped = (agent) => agent === "claude_code" ? "telemetry is not being sent" : "sessions are not being registered and telemetry is not being sent";
const keyMissingWarning = (agent) => `Harnessforce cannot find your ingest key, so ${stopped(agent)}. Run \`harnessforce login\``;
const keyUnreadableWarning = (agent) => `Harnessforce could not read your ingest key from the OS keychain, so ${agent === "claude_code" ? "telemetry may not be sent" : "sessions may not be registered and telemetry may not be sent"}. Unlock the keychain or run \`harnessforce login\``;
const DESTINATION_MISMATCH_WARNING = {
	claude_code: "Telemetry is not being sent because the Harnessforce destination differs from the one saved by `harnessforce login`. Check this repository's settings or run `harnessforce login` again",
	codex: "Sessions are not being registered because the Harnessforce destination differs from the one saved by `harnessforce login`. Run `harnessforce login` again"
};
const CLI_NOT_FOUND_WARNING = "Harnessforce cannot find its CLI (command not found), so telemetry is not being sent. If you changed your Node.js version, run `/harnessforce:setup` again";
const OTEL_HEADERS_HELPER_UNRUNNABLE_WARNING = "Claude Code cannot run the Harnessforce otelHeadersHelper (command not found), so telemetry is not being sent. If you changed your Node.js version, run `/harnessforce:setup` again";
const TELEMETRY_NOT_CONFIGURED_WARNING = "Claude Code telemetry for Harnessforce is not configured. Run `harnessforce login`";
const warningOnlyOutput = (message) => `${JSON.stringify({ systemMessage: message })}\n`;
// ../../packages/agent-core/src/managed.ts
const MANAGED_DIRS = {
	darwin: "/Library/Application Support/ClaudeCode",
	win32: "C:\\Program Files\\ClaudeCode"
};
const managedDirFor = (platform) => MANAGED_DIRS[platform] ?? "/etc/claude-code";
const noGuard$3 = () => {};
async function readManagedEnv(managedDir, names) {
	const dropInDir = (0, node_path.join)(managedDir, "managed-settings.d");
	const dropIns = (await listFiles(dropInDir, ".json", false, noGuard$3)).sort(byCodeUnit$1);
	const files = [(0, node_path.join)(managedDir, "managed-settings.json"), ...dropIns.map((name) => (0, node_path.join)(dropInDir, name))];
	const values = Object.fromEntries(names.map((name) => [name, void 0]));
	for (const file of files) {
		const env = (await readJsonObjectFile(file, noGuard$3))?.env;
		if (!isObject(env)) continue;
		for (const name of names) if (typeof env[name] === "string") values[name] = env[name];
	}
	return values;
}
const MCP_PLUGIN_ID = "harnessforce-mcp@harnessforce-agent";
/**
* client-collection-control.md「既存の端末の更新」: `harnessforce`のpluginを有効にしていたこの仕様より前の端末では、
* `harnessforce-mcp`も有効にする。自動更新でpluginが分かれた時点で、MCP serverが消えないためである。
* 鍵が既にある（利用者が`false`にした場合を含む）なら変えない。書く必要が無ければundefined。
*/
function withLegacyMcpPlugin(settings) {
	const plugins = settings.enabledPlugins;
	if (!isObject(plugins) || plugins["harnessforce@harnessforce-agent"] !== true) return void 0;
	if (Object.hasOwn(plugins, "harnessforce-mcp@harnessforce-agent")) return void 0;
	return {
		...settings,
		enabledPlugins: {
			...plugins,
			[MCP_PLUGIN_ID]: true
		}
	};
}
/**
* この仕様より前の端末: `config.json`が形の版を持たず、user settingsに以前のloginの痕跡
* （`env`の`HARNESSFORCE_WORKSPACE_ID`）がある（client-collection-control.md「既存の端末の更新」）。
*/
function isLegacyDevice(deviceSettings, settings) {
	if (Number.isInteger(deviceSettings?.format_version)) return false;
	const env = settings.env;
	return isObject(env) && typeof env.HARNESSFORCE_WORKSPACE_ID === "string";
}
const readJsonObject = async (path) => {
	const text = await (0, node_fs_promises.readFile)(path, "utf8").catch(() => void 0);
	if (text === void 0) return void 0;
	try {
		const value = JSON.parse(text);
		return isObject(value) ? value : void 0;
	} catch {
		return;
	}
};
const isMissing = (path) => (0, node_fs_promises.stat)(path).then(() => false, (error) => error.code === "ENOENT");
/**
* 新しいpluginのSessionStartが行う、この仕様より前の端末の`harnessforce-mcp`の有効化。CLIが`config.json`を
* 今の形へ移した後は、CLIの最初の実行が同じことを済ませているため、形の版の無い端末だけを対象にする。
* Claude Codeも同じfileを書くため、一時fileからrenameで置き換える。書けなくても何もしない。
*/
async function enableLegacyMcpPlugin(options) {
	const deviceSettingsPath = (0, node_path.join)(options.homeDir, ".harnessforce", "config.json");
	const device = await readJsonObject(deviceSettingsPath);
	if (device === void 0 && !await isMissing(deviceSettingsPath)) return false;
	const settings = await readJsonObject(options.userSettingsPath);
	if (settings === void 0 || !isLegacyDevice(device, settings)) return false;
	const next = withLegacyMcpPlugin(settings);
	if (next === void 0) return false;
	const mode = await (0, node_fs_promises.stat)(options.userSettingsPath).then((found) => found.mode & 511, () => 384);
	const temporary = `${options.userSettingsPath}.${(0, node_crypto.randomUUID)()}.tmp`;
	try {
		await (0, node_fs_promises.writeFile)(temporary, `${JSON.stringify(next, null, 2)}\n`, {
			mode,
			flag: "wx"
		});
		await (0, node_fs_promises.rename)(temporary, options.userSettingsPath);
		return true;
	} catch {
		return false;
	} finally {
		await (0, node_fs_promises.rm)(temporary, { force: true }).catch(() => void 0);
	}
}
// ../../packages/agent-core/src/plugin-auto-update.ts
const MARKETPLACE_NAME = "harnessforce-agent";
const MARKETPLACE_KEYS = ["extraKnownMarketplaces", "additionalMarketplaces"];
const DISABLING_VARIABLES = [
	"DISABLE_UPDATES",
	"DISABLE_AUTOUPDATER",
	"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"
];
const noGuard$2 = () => {};
function marketplacesOf(settings) {
	const key = MARKETPLACE_KEYS.find((name) => settings?.[name] !== void 0);
	const value = key === void 0 ? void 0 : settings?.[key];
	return isObject(value) ? value : void 0;
}
const declaresEntry = (settings) => MARKETPLACE_KEYS.some((key) => {
	const value = settings?.[key];
	return isObject(value) && value["harnessforce-agent"] !== void 0;
});
async function managedFiles(managedDir) {
	const dropInDir = (0, node_path.join)(managedDir, "managed-settings.d");
	const dropIns = (await listFiles(dropInDir, ".json", false, noGuard$2)).sort(byCodeUnit$1);
	return [(0, node_path.join)(managedDir, "managed-settings.json"), ...dropIns.map((name) => (0, node_path.join)(dropInDir, name))];
}
/**
* user settingsのentryがpluginを版に固定しているか（client-collection-control.md「版の固定」）。`source.ref`を持つentryを
* 固定とみなす。固定はloginと`harnessforce config set plugin-auto-update off`が`source.ref`を書いて行うためである。
*/
async function isPluginPinned(userSettingsPath) {
	const entry = marketplacesOf(await readJsonObjectFile(userSettingsPath, noGuard$2))?.[MARKETPLACE_NAME];
	return isObject(entry) && isObject(entry.source) && typeof entry.source.ref === "string";
}
/**
* Claude Codeがpluginを自動更新するとみなせるか（client-updates.md「表示」）。確かめられない場合は偽とし、outdatedを表示する。
* user settingsのentryが真で、優先度の高いfileが同じ名前のentryを持たず、自動更新を止める変数が無い場合だけ真とする。
*/
async function isPluginAutoUpdateEffective(options) {
	const { env } = options;
	if (DISABLING_VARIABLES.some((name) => env[name] === "1") && env.FORCE_AUTOUPDATE_PLUGINS !== "1") return false;
	const higher = [
		...await managedFiles(options.managedDir),
		(0, node_path.join)(options.projectDir, ".claude", "settings.json"),
		(0, node_path.join)(options.projectDir, ".claude", "settings.local.json")
	];
	for (const file of higher) {
		if (!await (0, node_fs_promises.access)(file).then(() => true, () => false)) continue;
		const settings = await readJsonObjectFile(file, noGuard$2);
		if (!settings || declaresEntry(settings)) return false;
	}
	const entry = marketplacesOf(await readJsonObjectFile(options.userSettingsPath, noGuard$2))?.[MARKETPLACE_NAME];
	return isObject(entry) && entry.autoUpdate === true;
}
// ../../packages/agent-core/src/process/lookup.ts
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const NPM_SHIM_MAX_BYTES = 65536;
const SHEBANG_MAX_BYTES = 256;
const CMD_UNSAFE$1 = /["%!\r\n]/;
const NPM_SHIM_PROG_LINE = "SET \"_prog=%dp0%\\node.exe\"";
const NPM_SHIM_LAUNCH_LINE = /"%_prog%"[ \t]+"%dp0%\\([^"]+)"[ \t]+%\*$/;
const pathFor$1 = (platform) => platform === "win32" ? node_path.win32 : node_path.posix;
const isBatch = (file) => /\.(cmd|bat)$/i.test(file);
function envValue$1(env, name, platform) {
	if (platform !== "win32") return env[name];
	const upper = name.toUpperCase();
	const key = Object.keys(env).find((k) => k.toUpperCase() === upper);
	return key === void 0 ? void 0 : env[key];
}
async function readBytes(path, length) {
	try {
		const handle = await (0, node_fs_promises.open)(path, "r");
		try {
			const buffer = Buffer.alloc(length);
			const { bytesRead } = await handle.read(buffer, 0, length, 0);
			return buffer.subarray(0, bytesRead);
		} finally {
			await handle.close();
		}
	} catch {
		return;
	}
}
const defaultFs = {
	isFile: async (path) => {
		try {
			return (await (0, node_fs_promises.stat)(path)).isFile();
		} catch {
			return false;
		}
	},
	isExecutable: async (path) => {
		try {
			await (0, node_fs_promises.access)(path, node_fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	},
	exists: async (path) => {
		try {
			await (0, node_fs_promises.stat)(path);
			return true;
		} catch {
			return false;
		}
	},
	readSmallText: async (path, maxBytes) => {
		const bytes = await readBytes(path, maxBytes + 1);
		return bytes === void 0 || bytes.length > maxBytes ? void 0 : bytes.toString("utf8");
	},
	readHead: async (path, maxBytes) => (await readBytes(path, maxBytes))?.toString("utf8")
};
async function excludedDirectories(context) {
	const path = pathFor$1(context.platform);
	const fs = context.fs ?? defaultFs;
	const key = (dir) => {
		const resolved = path.resolve(dir);
		return context.platform === "win32" ? resolved.toLowerCase() : resolved;
	};
	const exact = new Set(context.bases.map(key));
	const roots = [];
	for (const base of context.bases) {
		let dir = path.resolve(base);
		for (;;) {
			if (await fs.exists(path.join(dir, ".git"))) {
				roots.push(key(dir));
				break;
			}
			const parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	return (dir) => {
		const candidate = key(dir);
		if (exact.has(candidate)) return true;
		return roots.some((root) => {
			const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
			return candidate === root || candidate.startsWith(prefix);
		});
	};
}
function candidateNames(name, context) {
	if (context.platform !== "win32") return [name];
	const extensions = (envValue$1(context.env, "PATHEXT", "win32") ?? DEFAULT_PATHEXT).split(";").filter(Boolean);
	const extension = node_path.win32.extname(name).toLowerCase();
	if (extension && extensions.some((e) => e.toLowerCase() === extension)) return [name];
	return extensions.map((e) => `${name}${e}`);
}
async function isRunnable(file, context) {
	const fs = context.fs ?? defaultFs;
	if (!await fs.isFile(file)) return false;
	return context.platform === "win32" || fs.isExecutable(file);
}
async function findIn(name, context, excluded) {
	const path = pathFor$1(context.platform);
	const dirs = (envValue$1(context.env, "PATH", context.platform) ?? "").split(path.delimiter).filter((dir) => dir !== "" && path.isAbsolute(dir) && !excluded(dir));
	for (const dir of dirs) for (const candidate of candidateNames(name, context)) {
		const file = path.join(dir, candidate);
		if (await isRunnable(file, context)) return file;
	}
}
async function findCommand(name, context) {
	return findIn(name, context, await excludedDirectories(context));
}
async function findProgram(name, context) {
	const file = await findCommand(name, context);
	return file === void 0 || context.platform === "win32" && isBatch(file) ? void 0 : file;
}
async function npmShimScript(file, fs) {
	if (!/\.cmd$/i.test(file)) return void 0;
	const text = await fs.readSmallText(file, NPM_SHIM_MAX_BYTES);
	if (text === void 0) return void 0;
	const lines = text.split(/\r?\n/);
	if (!lines.some((line) => line.trim() === NPM_SHIM_PROG_LINE)) return void 0;
	const launches = lines.flatMap((line) => {
		const match = NPM_SHIM_LAUNCH_LINE.exec(line);
		return match?.[1] === void 0 ? [] : [match[1]];
	});
	const [script] = launches;
	if (launches.length !== 1 || script === void 0 || CMD_UNSAFE$1.test(script)) return void 0;
	return node_path.win32.join(node_path.win32.dirname(file), script);
}
async function isEnvNodeScript(file, fs) {
	const head = await fs.readHead(file, SHEBANG_MAX_BYTES);
	const end = head?.indexOf("\n") ?? -1;
	if (head === void 0 || end < 0) return false;
	const line = head.slice(0, end).replace(/\r$/, "");
	if (!line.startsWith("#!")) return false;
	const words = line.slice(2).split(/[ \t]+/).filter(Boolean);
	const [interpreter, program] = words;
	return words.length === 2 && interpreter !== void 0 && node_path.posix.isAbsolute(interpreter) && node_path.posix.basename(interpreter) === "env" && program === "node";
}
async function nodeScriptFor(file, context) {
	const fs = context.fs ?? defaultFs;
	if (context.platform === "win32") return npmShimScript(file, fs);
	return await isEnvNodeScript(file, fs) ? file : void 0;
}
function cmdExe(context, excluded) {
	const usable = (file) => node_path.win32.isAbsolute(file) && !excluded(node_path.win32.dirname(file));
	const comSpec = envValue$1(context.env, "ComSpec", "win32");
	if (comSpec !== void 0 && usable(comSpec)) return comSpec;
	const systemRoot = envValue$1(context.env, "SystemRoot", "win32");
	if (systemRoot === void 0 || !node_path.win32.isAbsolute(systemRoot)) return void 0;
	if (excluded(systemRoot)) return void 0;
	const file = node_path.win32.join(systemRoot, "System32", "cmd.exe");
	return usable(file) ? file : void 0;
}
async function commandLineFor(file, args, context, { quoteArgs = true } = {}) {
	const script = await nodeScriptFor(file, context);
	if (script !== void 0) return {
		file: context.execPath ?? process.execPath,
		args: [script, ...args],
		verbatim: false
	};
	if (context.platform !== "win32" || !isBatch(file)) return {
		file,
		args: [...args],
		verbatim: false
	};
	if ([file, ...args].some((word) => CMD_UNSAFE$1.test(word))) return void 0;
	const shell = cmdExe(context, await excludedDirectories(context));
	if (shell === void 0) return void 0;
	return {
		file: shell,
		args: [
			"/d",
			"/s",
			"/c",
			`"${quoteArgs ? [file, ...args].map((word) => `"${word}"`).join(" ") : [`"${file}"`, ...args].join(" ")}"`
		],
		verbatim: true
	};
}
// ../../packages/agent-core/src/process/git.ts
const GIT_TIMEOUT_MS = 1e3;
const execGit = (file, args, env, timeoutMs) => new Promise((resolve) => {
	(0, node_child_process.execFile)(file, args, {
		encoding: "utf8",
		env,
		timeout: timeoutMs,
		windowsHide: true
	}, (error, stdout) => resolve(error ? void 0 : stdout.trim() || void 0));
});
function createGitRunner({ platform, env, processCwd, excludeTarget, timeoutMs = GIT_TIMEOUT_MS, fs, exec = execGit }) {
	const isGitVariable = (name) => (platform === "win32" ? name.toUpperCase() : name).startsWith("GIT_");
	const gitEnv = Object.fromEntries(Object.entries(env).filter((entry) => entry[1] !== void 0 && !isGitVariable(entry[0])));
	const resolved = /* @__PURE__ */ new Map();
	const gitFor = (cwd) => {
		const bases = excludeTarget ? [processCwd, cwd] : [processCwd];
		const key = bases.join("\0");
		let file = resolved.get(key);
		if (!file) {
			file = findProgram("git", {
				platform,
				env,
				bases,
				...fs ? { fs } : {}
			});
			resolved.set(key, file);
		}
		return file;
	};
	return async (cwd, args) => {
		const file = await gitFor(cwd);
		return file === void 0 ? void 0 : exec(file, [
			"-C",
			cwd,
			...args
		], gitEnv, timeoutMs);
	};
}
// ../../packages/agent-core/src/process/runtime-env.ts
const RUNTIME_VARIABLES = [
	"NODE_TLS_REJECT_UNAUTHORIZED",
	"NODE_EXTRA_CA_CERTS",
	"NODE_OPTIONS",
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"no_proxy",
	"OPENSSL_CONF",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR"
];
const STASH = "HARNESSFORCE_RUNTIME_ENV";
const IGNORED_WHILE_WAITING = ["SIGINT", "SIGQUIT"];
const FORWARDED = ["SIGTERM", "SIGHUP"];
const isRuntimeVariable = (name, platform) => platform === "win32" ? RUNTIME_VARIABLES.some((v) => v.toUpperCase() === name.toUpperCase()) : RUNTIME_VARIABLES.includes(name);
function splitRuntimeEnv(env, platform) {
	const clean = {};
	const removed = {};
	for (const [name, value] of Object.entries(env)) {
		if (value === void 0) continue;
		if (isRuntimeVariable(name, platform)) removed[name] = value;
		else clean[name] = value;
	}
	return {
		clean,
		removed
	};
}
const spawnSelf = (env) => (0, node_child_process.spawn)(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
	env,
	stdio: "inherit"
});
function relaunchWithoutRuntimeVariables({ platform, env, stash, spawnSelf: start }) {
	const { clean, removed } = splitRuntimeEnv(env, platform);
	if (Object.keys(removed).length === 0) return Promise.resolve({ kind: "not-needed" });
	const childEnv = Object.fromEntries(Object.entries(clean).filter(([name]) => name !== STASH));
	if (stash) childEnv[STASH] = JSON.stringify(removed);
	return runSelf(childEnv, start);
}
function runSelf(childEnv, start) {
	return new Promise((resolve) => {
		let child;
		try {
			child = start(childEnv);
		} catch {
			return resolve({ kind: "failed" });
		}
		const ignore = () => {};
		const forward = (signal) => child.kill(signal);
		for (const signal of IGNORED_WHILE_WAITING) process.on(signal, ignore);
		for (const signal of FORWARDED) process.on(signal, forward);
		const finish = (outcome) => {
			for (const signal of IGNORED_WHILE_WAITING) process.off(signal, ignore);
			for (const signal of FORWARDED) process.off(signal, forward);
			resolve(outcome);
		};
		child.once("error", () => finish({ kind: "failed" }));
		child.once("exit", (code, signal) => finish({
			kind: "exited",
			code: code ?? 128 + (signal ? node_os.constants.signals[signal] : 0)
		}));
	});
}
const PROXY_VARIABLES = [
	"HTTPS_PROXY",
	"https_proxy",
	"HTTP_PROXY",
	"http_proxy"
];
/**
* agent-coverage.md「cloudの動作」: cloudのVMでは、proxyとCAの変数を残す。外への通信は環境のproxyしか通らず、network secretは
* proxyを通る要求にだけ付くためである。Node.jsの`fetch`は既定でproxyの変数に従わないため、`NODE_USE_ENV_PROXY=1`で起動し直す。
* `NODE_USE_ENV_PROXY`は起動時にだけ読まれる。
*/
function relaunchThroughEnvProxy({ env, spawnSelf: start }) {
	if (env.NODE_USE_ENV_PROXY === "1" || !PROXY_VARIABLES.some((name) => env[name])) return Promise.resolve({ kind: "not-needed" });
	return runSelf({
		...Object.fromEntries(Object.entries(env).filter((entry) => entry[1] !== void 0)),
		NODE_USE_ENV_PROXY: "1"
	}, start);
}
// ../../packages/agent-core/src/repository-rules/switch.ts
const organizationFileFor = (platform) => platform === "win32" ? void 0 : "/etc/harnessforce/managed.json";
async function readObject(path) {
	if (path === void 0) return {};
	try {
		const value = JSON.parse(await (0, node_fs_promises.readFile)(path, "utf8"));
		return isObject(value) ? value : void 0;
	} catch (error) {
		return error.code === "ENOENT" ? {} : void 0;
	}
}
/**
* catch-layers.md「規則を作る処理」の止め方。組織の値が端末の設定に勝つ。設定が無ければ、`metadata`の構成と
* config snapshotを送らない端末では動かさない。読めないfileは、利用者の利用枠を使わない側の`off`と読む。
*/
async function isRepositoryRulesOn({ homeDir, organizationFile, configDir }) {
	const [organization, device] = await Promise.all([readObject(organizationFile), readObject((0, node_path.join)(homeDir, ".harnessforce", "config.json"))]);
	if (!organization || !device) return false;
	if ("repository_rules" in organization) return organization.repository_rules === true;
	const scopes = isObject(device.scopes) ? device.scopes : {};
	const scope = configDir === void 0 ? void 0 : scopes[configDir];
	if (isObject(scope) && (scope.preset === "metadata" || scope.omit_config_and_usage === true)) return false;
	if (device.omit_config_and_usage === true) return false;
	if ("repository_rules" in device) return device.repository_rules === true;
	return device.preset !== "metadata";
}
// ../../packages/agent-core/src/self-count-guard.ts
/** `off`にすると、この守りだけを止める。他の値と未設定は、守る。 */
const SELF_COUNT_GUARD_ENV = "HARNESSFORCE_SELF_COUNT_GUARD";
const isSelfCountGuardOff = (env) => env[SELF_COUNT_GUARD_ENV]?.trim().toLowerCase() === "off";
const CONNECT = {
	claude_code: "run /mcp and choose harnessforce",
	codex: "run `codex mcp login harnessforce` in a terminal"
};
/** Harnessforceの道具を示す。接続の操作は、接続の状態を読めないagentのために、拒む文言と開始の1行の両方に載せる。 */
const TOOLS = "aggregate_sessions (cost and token totals), list_sessions (sessions), search_logs (failures and stops), list_evaluations (quality), search_artifacts (merged pull requests, how long they take, and their cost), get_metric_catalog and get_metric_series (trends; take metric names from the catalog)";
function selfCountDenial(agent, reason) {
	return [
		`Do not count past work yourself (${reason}).`,
		"Harnessforce holds the same values (sessions, cost, tokens, failures, merges and how long they take).",
		`Use its MCP tools: ${TOOLS}. If they are not in the tool list, search for harnessforce with ToolSearch.`,
		`If the MCP server is not connected, ask the user to connect it: ${CONNECT[agent]}.`,
		"When a value you need is not in Harnessforce, do not count it yourself: report that the value is not there, and treat it as something to add to Harnessforce.",
		"If you are not counting, narrow the command: a --limit under 100, no date fields, open pull requests only, or the one record file."
	].join(" ");
}
/** PreToolUseのhookがstdoutへ書く、toolの実行を拒む出力。Claude CodeとCodexで同じ形である。 */
const preToolUseDeny = (reason) => `${JSON.stringify({ hookSpecificOutput: {
	hookEventName: "PreToolUse",
	permissionDecision: "deny",
	permissionDecisionReason: reason
} })}\n`;
function segmentsOf(command) {
	const segments = [];
	let words = [];
	let word = "";
	let hasWord = false;
	let quote;
	const endWord = () => {
		if (hasWord) words.push(word);
		word = "";
		hasWord = false;
	};
	const endSegment = () => {
		endWord();
		if (words.length > 0) segments.push(words);
		words = [];
	};
	for (let i = 0; i < command.length; i++) {
		const char = command.charAt(i);
		if (quote === "'") {
			if (char === "'") quote = void 0;
			else word += char;
		} else if (quote === "\"") {
			if (char === "\"") quote = void 0;
			else if (char === "\\" && i + 1 < command.length) word += command.charAt(++i);
			else word += char;
		} else if (char === "'" || char === "\"") {
			quote = char;
			hasWord = true;
		} else if (char === "\\" && i + 1 < command.length) {
			word += command.charAt(++i);
			hasWord = true;
		} else if (/[;&|()`\n]/.test(char)) endSegment();
		else if (/\s/.test(char)) endWord();
		else {
			word += char;
			hasWord = true;
		}
	}
	endSegment();
	return segments;
}
const GH_VALUE_FLAGS = /* @__PURE__ */ new Set([
	"-R",
	"--repo",
	"--hostname"
]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
function ghKindOf(words) {
	const start = words.findIndex((word) => !ENV_ASSIGNMENT.test(word));
	const first = words[start];
	if (first === void 0 || first.split("/").pop() !== "gh") return void 0;
	const positionals = [];
	for (let i = start + 1; i < words.length && positionals.length < 2; i++) {
		const word = words[i];
		if (GH_VALUE_FLAGS.has(word)) i++;
		else if (!word.startsWith("-")) positionals.push(word);
	}
	const [group, action] = positionals;
	if (group === "pr" && (action === "list" || action === "ls")) return "pr-list";
	if (group === "search" && action === "prs") return "search-prs";
}
function optionOf(words, long, short) {
	let found;
	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		if (word === long || short !== void 0 && word === short) found = words[i + 1] ?? found;
		else if (word.startsWith(`${long}=`)) found = word.slice(long.length + 1);
		else if (short !== void 0 && word.startsWith(short) && !word.startsWith("--") && word.length > short.length) found = word.slice(short.length);
	}
	return found;
}
const DEFAULT_LIMIT = 30;
const BULK_LIMIT = 100;
const DATE_FIELDS = /* @__PURE__ */ new Set([
	"mergedat",
	"createdat",
	"closedat"
]);
function isBulkMergedListing(kind, words) {
	const state = (optionOf(words, "--state", "-s") ?? "").toLowerCase();
	const search = optionOf(words, "--search", "-S") ?? "";
	const isMerged = words.includes("--merged") || /is:merged|merged:/.test(search) || kind === "search-prs" && words.some((word) => /is:merged|merged:/.test(word)) || state === "merged" || state === "all" || kind === "search-prs" && state !== "open";
	const parsed = Number(optionOf(words, "--limit", "-L"));
	const limit = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_LIMIT;
	const fields = (optionOf(words, "--json", void 0) ?? "").toLowerCase().split(",");
	return isMerged && limit >= BULK_LIMIT && fields.some((field) => DATE_FIELDS.has(field));
}
const SESSION_RECORDS = /\.claude\/projects|\.codex\/sessions|CLAUDE_CONFIG_DIR[^\s]*\/projects|CODEX_HOME[^\s]*\/sessions/;
const READS_MANY = /(projects|sessions)\/(\*|\.\*|[^\s]*\/\*)|\*\.jsonl|rglob|glob\(|os\.walk|listdir|scandir|iterdir|(^|[^\w-])(find|rg|xargs)\s|grep\s+(-[A-Za-z]*[rR]|--recursive)/;
const COUNTS = /(^|[^\w-])(wc|uniq|sort|awk|jq|perl|ruby|node)(\s|$)|python[\d.]*|grep\s+(-[A-Za-z]*c|--count)|Counter|sum\(|len\(/;
/**
* 過去の仕事を一括で数えるcommandなら、その理由。scriptの内側、`bash -c`の内側、`gh api`、100件ずつの複数回の取得は読まない。
* 確実な歯止めではなく、2026-12-18に実際に打たれた形を止める。
*/
function selfCountReason(command) {
	for (const words of segmentsOf(command)) {
		const kind = ghKindOf(words);
		if (kind !== void 0 && isBulkMergedListing(kind, words)) return kind === "pr-list" ? "gh pr list takes 100 or more pull requests that include merged ones, with dates" : "gh search prs takes 100 or more pull requests that include merged ones, with dates";
	}
	if (SESSION_RECORDS.test(command) && READS_MANY.test(command) && COUNTS.test(command)) return "it reads the session records of Claude Code or Codex in bulk and counts them";
}
/** Claude Codeがpluginのserverに付ける名前。 */
const CLAUDE_MCP_SERVER = "plugin:harnessforce-mcp:harnessforce";
/** `claude mcp get <name>`の出力の`Status:`の行。接続できないか、認証が要るならtrue。読めない出力はfalse。 */
const isClaudeMcpNotReady = (output) => /^\s*Status:.*(Needs authentication|Failed to connect)/m.test(output);
/** SessionStartのcontextへ足す1行。MCP serverが設定されているのに、使えない状態のときだけ示す。 */
const mcpNotReadyLine = (agent) => `The Harnessforce MCP server is configured but not connected, so its tools (${TOOLS}) are not available yet. In your first reply, ask the user to connect it (${CONNECT[agent]}). Do not count past work yourself with gh or session files until it is connected.`;
// ../../packages/agent-core/src/cli-location.ts
const CLI_JSON = "cli.json";
const NAME_HELPER = "harnessforce otel-headers";
const OTEL_HEADERS = "otel-headers";
const SAFE_COMMAND = /^[A-Za-z0-9._/:-]+$/;
const CMD_UNSAFE = /["%!\r\n]/;
const pathFor = (platform) => platform === "win32" ? node_path.win32 : node_path.posix;
function envValue(env, name, platform) {
	if (platform !== "win32") return env[name];
	const key = Object.keys(env).find((k) => k.toUpperCase() === name);
	return key === void 0 ? void 0 : env[key];
}
const absoluteFor = (value, platform) => value && pathFor(platform).isAbsolute(value) ? value : void 0;
function fixedCliDir({ platform, env, homeDir }) {
	if (platform === "win32") {
		const base = absoluteFor(envValue(env, "LOCALAPPDATA", platform), platform) ?? node_path.win32.join(homeDir, "AppData", "Local");
		return node_path.win32.join(base, "harnessforce", "bin");
	}
	const base = absoluteFor(env.XDG_DATA_HOME, platform) ?? node_path.posix.join(homeDir, ".local", "share");
	return node_path.posix.join(base, "harnessforce", "bin");
}
function launcherPath(context) {
	const name = context.platform === "win32" ? "harnessforce.cmd" : "harnessforce";
	return pathFor(context.platform).join(fixedCliDir(context), name);
}
const cliJsonPath = (context) => pathFor(context.platform).join(fixedCliDir(context), CLI_JSON);
function launcherCommand(context) {
	const path = launcherPath(context);
	const command = context.platform === "win32" ? path.replaceAll("\\", "/") : path;
	return SAFE_COMMAND.test(command) ? command : void 0;
}
function launcherScript(entry, platform) {
	if (platform === "win32") return CMD_UNSAFE.test(entry) ? void 0 : `@setlocal\r\n@set NoDefaultCurrentDirectoryInExePath=1\r\n@node "${entry}" %*\r\n`;
	return `#!/bin/sh\nexec node '${entry.replaceAll("'", "'\\''")}' "$@"\n`;
}
async function isFile(path) {
	try {
		return (await (0, node_fs_promises.stat)(path)).isFile();
	} catch {
		return false;
	}
}
async function readText$1(path) {
	try {
		return await (0, node_fs_promises.readFile)(path, "utf8");
	} catch {
		return;
	}
}
async function readCliJsonEntry(context) {
	try {
		const text = await readText$1(cliJsonPath(context));
		if (text === void 0) return void 0;
		const value = JSON.parse(text);
		if (!isObject(value) || typeof value.entry !== "string") return void 0;
		return pathFor(context.platform).isAbsolute(value.entry) ? value.entry : void 0;
	} catch {
		return;
	}
}
async function readFixedEntry(context) {
	const entry = await readCliJsonEntry(context);
	return entry !== void 0 && await isFile(entry) ? entry : void 0;
}
const otelHeadersHelperFor = (command) => command === void 0 ? NAME_HELPER : `${command} ${OTEL_HEADERS}`;
function helperFormOf(value, context) {
	if (value === NAME_HELPER) return "name";
	const command = launcherCommand(context);
	return command !== void 0 && value === otelHeadersHelperFor(command) ? "fixed" : void 0;
}
async function isFixedLauncherRunnable(context) {
	const entry = await readFixedEntry(context);
	if (entry === void 0) return false;
	const script = launcherScript(entry, context.platform);
	return script !== void 0 && await isFile(launcherPath(context)) && await readText$1(launcherPath(context)) === script;
}
// ../../packages/agent-core/src/telemetry-settings.ts
const EXPECTED = {
	CLAUDE_CODE_ENABLE_TELEMETRY: (value) => value === "1",
	OTEL_LOGS_EXPORTER: (value) => includesOtlp(value),
	OTEL_METRICS_EXPORTER: (value) => includesOtlp(value),
	OTEL_TRACES_EXPORTER: (value) => includesOtlp(value),
	OTEL_EXPORTER_OTLP_PROTOCOL: (value) => value === "http/protobuf"
};
const NAMES = Object.keys(EXPECTED);
const includesOtlp = (value) => value.split(",").some((exporter) => exporter.trim() === "otlp");
const noGuard$1 = () => {};
async function isTelemetryConfigured(options) {
	const managed = await readManagedEnv(options.managedDir, NAMES);
	const settings = await readJsonObjectFile(options.userSettingsPath, noGuard$1).catch(() => void 0);
	const userEnv = isObject(settings?.env) ? settings.env : {};
	return NAMES.every((name) => {
		const value = managed[name] ?? userEnv[name];
		return typeof value === "string" && EXPECTED[name](value);
	}) && typeof settings?.otelHeadersHelper === "string";
}
async function otelHeadersHelperState(options) {
	const form = helperFormOf((await readJsonObjectFile(options.userSettingsPath, noGuard$1).catch(() => void 0))?.otelHeadersHelper, options.context);
	if (form === void 0) return void 0;
	return (form === "fixed" ? await isFixedLauncherRunnable(options.context) : await findCommand("harnessforce", options.lookup) !== void 0) ? form : "unresolved";
}
// src/cloud-cli.ts
const CLI_PACKAGE = "@harnessforce/cli";
const REGISTRY = "https://registry.npmjs.org/";
const withoutNpmSettings = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_config_/i.test(name)));
const INSTALL_DEADLINE_MS = 3e5;
const RECORD_EXIT = `const { spawnSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const [result, verbatim, file, ...args] = process.argv.slice(1);
const run = spawnSync(file, args, { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: verbatim === "true" });
writeFileSync(result, String(run.status ?? 1));`;
function createCliInstaller({ platform, env, processCwd, homeDir, execPath }) {
	return async ({ cwd, version, resultFile }) => {
		const context = {
			platform,
			env,
			bases: [processCwd, cwd]
		};
		const npm = await findCommand("npm", context);
		const command = npm === void 0 ? void 0 : await commandLineFor(npm, [
			"install",
			"--global",
			`--registry=${REGISTRY}`,
			`--@harnessforce:registry=${REGISTRY}`,
			`--userconfig=${(0, node_path.join)((0, node_path.dirname)(resultFile), "no-user-npmrc")}`,
			`--globalconfig=${(0, node_path.join)((0, node_path.dirname)(resultFile), "no-global-npmrc")}`,
			`${CLI_PACKAGE}@>=${version}`
		], context, { quoteArgs: true });
		if (!command) {
			await (0, node_fs_promises.writeFile)(resultFile, "1");
			return;
		}
		(0, node_child_process.spawn)(execPath, [
			"-e",
			RECORD_EXIT,
			resultFile,
			String(command.verbatim),
			command.file,
			...command.args
		], {
			cwd: homeDir,
			env: withoutNpmSettings(env),
			detached: true,
			stdio: "ignore",
			windowsHide: true
		}).on("error", () => {}).unref();
	};
}
const startedFile = (pad) => (0, node_path.join)(pad.dir, `cli-install-${pad.sessionId}.json`);
const installResultFile = (pad) => (0, node_path.join)(pad.dir, `cli-install-${pad.sessionId}.exit`);
const toldMark = (pad) => (0, node_path.join)(pad.dir, `cli-install-told-${pad.sessionId}`);
const readText = (path) => (0, node_fs_promises.readFile)(path, "utf8").catch(() => void 0);
const claimInstall = (pad, now) => (0, node_fs_promises.writeFile)(startedFile(pad), JSON.stringify({ startedAt: now.toISOString() }), { flag: "wx" }).then(() => true, () => false);
async function isInstallFailed(pad, now) {
	const started = await readText(startedFile(pad));
	if (started === void 0) return false;
	if (await readText(installResultFile(pad)) !== void 0) return true;
	let value;
	try {
		value = JSON.parse(started);
	} catch {
		return false;
	}
	const startedAt = isObject(value) && typeof value.startedAt === "string" ? Date.parse(value.startedAt) : NaN;
	return now.getTime() - startedAt > INSTALL_DEADLINE_MS;
}
const claimInstallNotice = (pad) => (0, node_fs_promises.writeFile)(toldMark(pad), "", { flag: "wx" }).then(() => true, () => false);
// src/grok.ts
/**
* Grok BuildのTerminal UIのhookか。`GROK_SESSION_ID`はGrok Buildのshellの中で起動したClaude Codeにも引き継がれうるため、
* 入力がGrok Buildの形（`hookEventName`）であることも確かめる。
*/
const isGrokHook = (fields, env) => Boolean(env.GROK_SESSION_ID) && typeof fields.hookEventName === "string";
/**
* Claude Codeは`settings.json`の`env`をhookへ渡すが、Grok Buildはtoolのshellにだけ渡す。`harnessforce login`が書く送信先を
* ここで読み、hookとCLIの両方の環境にする。CLIは、環境の送信先がkeyを発行した送信先と同じことを確かめてkeyを返すためである。
* repositoryの`.claude/settings.json`は読まない。repositoryが送信先を変えられないようにする。
* Antigravityのhookも、Claude Codeの`env`を受け取らないため同じに読む。
*/
async function grokHookEnv(env, { userSettingsPath, managedDir }) {
	const name = "HARNESSFORCE_ENDPOINT";
	const managed = await readManagedEnv(managedDir, [name]);
	const settings = await readJsonObjectFile(userSettingsPath, () => {}).catch(() => void 0);
	const user = isObject(settings?.env) ? settings.env[name] : void 0;
	const endpoint = managed[name] ?? (typeof user === "string" ? user : void 0);
	return endpoint ? {
		...env,
		[name]: endpoint
	} : env;
}
const TOOL_NAMES$1 = {
	run_terminal_command: "Bash",
	search_replace: "Edit",
	hashline_edit: "Edit",
	write: "Write",
	spawn_subagent: "Agent"
};
function toolNameOf$1(name) {
	if (typeof name !== "string") return void 0;
	return (Object.hasOwn(TOOL_NAMES$1, name) ? TOOL_NAMES$1[name] : void 0) ?? (name.includes("__") ? `mcp__${name}` : name);
}
const sourceOf = (source) => source === "load" ? "resume" : source === "new" ? "startup" : source;
/**
* Claude Codeの形の入力。作業位置と数えるhookが読む項目だけを写し、`user_email`、prompt、toolの引数と結果の本文は
* 持ち込まない。fileの相対pathは`cwd`を基点にする（Grok Buildの`file_path`は相対でもよい）。
*/
function claudeFieldsOfGrok(fields) {
	const input = isObject(fields.toolInput) ? fields.toolInput : {};
	const { cwd } = fields;
	const filePath = typeof input.file_path === "string" && typeof cwd === "string" ? (0, node_path.resolve)(cwd, input.file_path) : void 0;
	return {
		session_id: fields.sessionId,
		cwd,
		prompt_id: fields.promptId,
		source: sourceOf(fields.source),
		trigger: fields.trigger,
		tool_name: toolNameOf$1(fields.toolName),
		tool_input: {
			command: input.command,
			file_path: filePath,
			subagent_type: input.subagent_type
		}
	};
}
// ../../packages/agent-core/src/claude-rate-limits.ts
const SESSION_ID = /^[A-Za-z0-9_-]+$/;
const directory = (homeDir) => (0, node_path.join)(homeDir, ".harnessforce", "claude-rate-limits");
const isFileName = (sessionId) => typeof sessionId === "string" && SESSION_ID.test(sessionId) && isToken$1(sessionId);
const isAhead = (limit, now) => Date.parse(limit.resets_at) > now.getTime();
/** sessionの、まだresetしていない窓。保存が無い、読めない場合は空。 */
async function readClaudeRateLimits(homeDir, sessionId, now) {
	if (!isFileName(sessionId)) return [];
	try {
		return JSON.parse(await (0, node_fs_promises.readFile)((0, node_path.join)(directory(homeDir), `${sessionId}.json`), "utf8")).filter((limit) => isAhead(limit, now));
	} catch {
		return [];
	}
}
// ../../packages/agent-core/src/client-update.ts
const CLIENT_UPDATE_HEADER = "harnessforce-client-update";
const pinnedPluginUpdateCommand = (latest) => `harnessforce login --plugin-version ${latest ?? "<version>"}`;
const pluginUpdateStep = (latest, isPinned) => `Update it: \`${isPinned ? pinnedPluginUpdateCommand(latest) : "claude plugin update harnessforce@harnessforce-agent"}\``;
const DISPLAY_NAMES = {
	cli: "CLI",
	"claude-code-plugin": "plugin"
};
const DAY_MS = 864e5;
const RECHECK_TIMEOUT_MS = 2e3;
const userAgentOf = (client) => `harnessforce-${client.component}${client.dev ? "-dev" : ""}/${client.version}`;
const STATUSES = /* @__PURE__ */ new Set([
	"current",
	"outdated",
	"deprecated",
	"unsupported"
]);
const REASONS = /* @__PURE__ */ new Set(["security", "compatibility"]);
function parseClientUpdateHeader(value) {
	if (!value) return void 0;
	const members = /* @__PURE__ */ new Map();
	for (const member of value.split(",")) {
		const [key, raw] = member.trim().split("=", 2);
		if (key && raw !== void 0) members.set(key, raw);
	}
	const status = members.get("status");
	if (!status || !STATUSES.has(status)) return void 0;
	const update = { status };
	const latest = /^"([^"\\]*)"$/.exec(members.get("latest") ?? "")?.[1];
	if (latest) update.latest = latest;
	const reason = members.get("reason");
	if (reason && REASONS.has(reason)) update.reason = reason;
	const seconds = /^@(\d+)$/.exec(members.get("deadline") ?? "")?.[1];
	if (seconds) update.deadline = (/* @__PURE__ */ new Date(Number(seconds) * 1e3)).toISOString();
	return isComplete(update) ? update : void 0;
}
function isComplete(update) {
	switch (update.status) {
		case "outdated": return Boolean(update.latest);
		case "deprecated": return Boolean(update.reason) && !Number.isNaN(Date.parse(update.deadline ?? ""));
		case "unsupported": return Boolean(update.reason);
		default: return true;
	}
}
function stateFrom(value, version) {
	if (!isObject(value) || value.version !== version) return void 0;
	if (typeof value.receivedAt !== "string") return void 0;
	if (typeof value.status !== "string" || !STATUSES.has(value.status)) return void 0;
	const state = value;
	return isComplete(state) ? state : void 0;
}
async function readUpdateState(path, version) {
	const saved = await readSavedUpdateState(path);
	return saved?.version === version ? saved : void 0;
}
async function readSavedUpdateState(path) {
	try {
		const value = JSON.parse(await (0, node_fs_promises.readFile)(path, "utf8"));
		return isObject(value) && typeof value.version === "string" ? stateFrom(value, value.version) : void 0;
	} catch {
		return;
	}
}
async function writeUpdateState(path, state) {
	await (0, node_fs_promises.mkdir)((0, node_path.dirname)(path), {
		recursive: true,
		mode: 448
	});
	const temporary = `${path}.${(0, node_crypto.randomUUID)()}.tmp`;
	await (0, node_fs_promises.writeFile)(temporary, `${JSON.stringify(state)}\n`, { mode: 384 });
	await (0, node_fs_promises.rename)(temporary, path);
}
/**
* Harnessforceへの要求に`User-Agent`を付け、応答の`Harnessforce-Client-Update`を状態のfileへ保存するfetch。
* 保存に失敗しても要求の結果は変えない。statePathが無い（pluginのdata directoryが無い）場合は版の申告だけを行う。
*/
function recordingFetch(fetchImpl, client, statePath, now) {
	return async (url, init) => {
		const headers = {
			...Object.fromEntries(new Headers(init.headers)),
			"user-agent": userAgentOf(client)
		};
		const response = await fetchImpl(url, {
			...init,
			headers
		});
		const update = parseClientUpdateHeader(response.headers.get(CLIENT_UPDATE_HEADER));
		if (update && statePath) {
			const previous = await readUpdateState(statePath, client.version);
			await writeUpdateState(statePath, {
				...update,
				version: client.version,
				receivedAt: now().toISOString(),
				...previous?.outdatedShownAt ? { outdatedShownAt: previous.outdatedShownAt } : {}
			}).catch(() => {});
		}
		return response;
	};
}
const utcDate = (instant) => new Intl.DateTimeFormat("en-CA", {
	timeZone: "UTC",
	year: "numeric",
	month: "2-digit",
	day: "2-digit"
}).format(new Date(instant));
const unsupportedLine = (component, step) => `This Harnessforce ${DISPLAY_NAMES[component]} version is no longer supported, so nothing is being sent to Harnessforce. ${step}`;
function updateLine(component, update, step) {
	const name = DISPLAY_NAMES[component];
	switch (update.status) {
		case "unsupported": return unsupportedLine(component, step);
		case "deprecated": {
			const stops = `stops sending on ${utcDate(update.deadline ?? "")} (00:00 UTC)`;
			return update.reason === "security" ? `A security update for Harnessforce ${name} is available. This version ${stops}. ${step}` : `This Harnessforce ${name} version ${stops}. ${step}`;
		}
		case "outdated": return `Harnessforce ${name} ${update.latest} is available. ${step}`;
		default: return;
	}
}
const MAJOR_MINOR_PATCH = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\r?\n?$/;
const versionParts = (version) => MAJOR_MINOR_PATCH.exec(version)?.slice(1).map(Number);
/**
* client-updates.md「pluginが必要とするCLIの版」: 導入済みのCLIが必要な版より古いときの1行。出力が読めなければ判定しない。
* 送信の可否はserverの判定だけで決まるため、この1行は送信を止めない。
*/
function cliBelowRequiredLine(versionOutput, required, step) {
	const installed = versionParts(versionOutput);
	const needed = versionParts(required);
	if (!installed || !needed) return void 0;
	const differing = installed.findIndex((part, i) => part !== needed[i]);
	if (differing < 0 || (installed[differing] ?? 0) > (needed[differing] ?? 0)) return void 0;
	return `Harnessforce plugin needs CLI ${required} or later, but CLI ${installed.join(".")} is installed. ${step}`;
}
function shouldShowOutdated(state, now, env) {
	if (state.status !== "outdated" || env.NO_UPDATE_NOTIFIER || env.CI) return false;
	const shownAt = state.outdatedShownAt ? Date.parse(state.outdatedShownAt) : NaN;
	return Number.isNaN(shownAt) || now.getTime() - shownAt >= DAY_MS;
}
const markOutdatedShown = (path, state, now) => writeUpdateState(path, {
	...state,
	outdatedShownAt: now.toISOString()
});
/**
* 表示する1行。outdatedは24時間に1回までとし、表示する場合はその時刻を書く。isSuppressedは、pluginを
* Claude Codeが自動更新する間など、呼び出し側がoutdatedを示さない条件。
*/
async function noticeLine(component, statePath, state, options) {
	if (state.status === "outdated") {
		if (!shouldShowOutdated(state, options.now, options.env) || await options.isSuppressed?.()) return void 0;
		await markOutdatedShown(statePath, state, options.now).catch(() => {});
	}
	return updateLine(component, state, options.step);
}
/**
* unsupportedを受けてから24時間以上経っていれば、資格情報を送らずに`GET /v1/client-status`で確かめ直す
* （client-updates.md「送信の停止」）。失敗した場合は状態を変えない。
*/
async function recheckClientStatus(options) {
	const { state } = options;
	if (state?.status !== "unsupported" || options.now().getTime() - Date.parse(state.receivedAt) < DAY_MS) return state;
	try {
		await (await options.fetch(underBase(options.ingestBase, "v1/client-status"), {
			method: "GET",
			redirect: "error",
			signal: AbortSignal.timeout(RECHECK_TIMEOUT_MS)
		})).body?.cancel();
	} catch {
		return state;
	}
	return await readUpdateState(options.statePath, options.version) ?? state;
}
// ../../packages/agent-core/src/config/plugins.ts
const NON_MARKETPLACE_ORIGINS = /* @__PURE__ */ new Set([
	"inline",
	"skills-dir",
	"synced"
]);
const PLUGIN_ID = /^([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+)$/;
const isPathSegment = (name) => name !== "." && name !== "..";
const ORPHANED_MARK = ".orphaned_at";
function pluginIdsSetTo(sources, wanted) {
	const merged = /* @__PURE__ */ new Map();
	for (const settings of sources) {
		const enabled = settings?.enabledPlugins;
		if (isObject(enabled)) for (const [id, value] of Object.entries(enabled)) merged.set(id, value);
	}
	return [...merged].filter(([, value]) => value === wanted).map(([id]) => id);
}
const enabledPluginIds = (sources) => pluginIdsSetTo(sources, true);
const disabledPluginIds = (sources) => pluginIdsSetTo(sources, false);
async function liveVersion(pluginDir, guard) {
	const live = [];
	for (const version of await listDirectories(pluginDir, guard)) if (!await exists((0, node_path.join)(pluginDir, version, ORPHANED_MARK), guard)) live.push(version);
	return live.length === 1 ? live[0] : void 0;
}
async function collectPlugins(pluginsRoot, settingsByPrecedence, scope, guard) {
	const collected = /* @__PURE__ */ new Set();
	for (const id of enabledPluginIds(settingsByPrecedence)) {
		const [, name, marketplace] = PLUGIN_ID.exec(id) ?? [];
		if (!name || !marketplace || !isPathSegment(name) || !isPathSegment(marketplace) || NON_MARKETPLACE_ORIGINS.has(marketplace)) continue;
		const pluginDir = (0, node_path.join)(pluginsRoot, "cache", marketplace, name);
		const version = await liveVersion(pluginDir, guard);
		if (version === void 0) continue;
		await collectPlugin((0, node_path.join)(pluginDir, version), id, version, scope, guard);
		collected.add(id);
	}
	return collected;
}
async function collectPlugin(root, id, version, scope, guard) {
	const s = scope("plugin", `${id}:`, version !== void 0 && isToken$1(version, 64) ? version : void 0);
	await collectLayout(s, {
		skills: (0, node_path.join)(root, "skills"),
		agents: (0, node_path.join)(root, "agents"),
		commands: (0, node_path.join)(root, "commands"),
		workflows: (0, node_path.join)(root, "workflows")
	});
	collectHooks(s, (await readJsonObjectFile((0, node_path.join)(root, "hooks/hooks.json"), guard))?.hooks);
	collectMcpServers(s, (await readJsonObjectFile((0, node_path.join)(root, ".mcp.json"), guard))?.mcpServers);
}
const isSegment = (value) => typeof value === "string" && /^[A-Za-z0-9._-]+$/.test(value) && isPathSegment(value);
/**
* agent-coverage.md「Claude Codeのcloud」: cloudのVMは、claude.aiのaccountに足したpluginを
* `plugins/synced/<account>/<directory>/`に置き、`enabledPlugins`に載せない。配置はdocsに無く、実物で確かめた。
* marketplaceの名前はdirectoryの隣の`<directory>.meta.json`にあり、端末と同じ`<name>@<marketplace>`の識別子にする。
*/
async function collectSyncedPlugins(pluginsRoot, settingsByPrecedence, scope, guard, installed) {
	const disabled = new Set(disabledPluginIds(settingsByPrecedence).filter((id) => PLUGIN_ID.test(id)));
	const collected = new Set(installed);
	const synced = (0, node_path.join)(pluginsRoot, "synced");
	for (const account of await listDirectories(synced, guard)) for (const directory of await listDirectories((0, node_path.join)(synced, account), guard)) {
		const root = (0, node_path.join)(synced, account, directory);
		const manifest = await readJsonObjectFile((0, node_path.join)(root, ".claude-plugin/plugin.json"), guard);
		const name = manifest?.name;
		if (!isSegment(name)) continue;
		const meta = await readJsonObjectFile(`${root}.meta.json`, guard);
		const id = `${name}@${isSegment(meta?.marketplace_name) ? meta.marketplace_name : "synced"}`;
		if (collected.has(id) || disabled.has(id) || disabled.has(`${name}@synced`)) continue;
		collected.add(id);
		const version = manifest?.version;
		await collectPlugin(root, id, typeof version === "string" ? version : void 0, scope, guard);
	}
}
// ../../packages/agent-core/src/config/collect.ts
const COLLECT_BUDGET_MS = 1e3;
async function readManagedSettings(managedDir, guard) {
	let merged = await readJsonObjectFile((0, node_path.join)(managedDir, "managed-settings.json"), guard);
	const dropInDir = (0, node_path.join)(managedDir, "managed-settings.d");
	const dropIns = (await listFiles(dropInDir, ".json", false, guard)).sort(byCodeUnit$1);
	for (const name of dropIns) {
		const dropIn = await readJsonObjectFile((0, node_path.join)(dropInDir, name), guard);
		if (dropIn) merged = {
			...merged,
			...dropIn
		};
	}
	return merged;
}
function collectSettings(s, settings) {
	if (!settings) return;
	const { hooks, permissions, model } = settings;
	collectHooks(s, hooks);
	if (isObject(permissions)) s.addValue("permissions", "permissions", permissions);
	if (typeof model === "string") s.addValue("model", model, model);
}
const objectAt = (value, key) => {
	const found = value?.[key];
	return isObject(found) ? found : {};
};
function locationsOf(options) {
	const { projectRoot, managedDir, homeDir } = options;
	const user = (0, node_path.join)(homeDir, ".claude");
	const configDir = absoluteEnv(options.env.CLAUDE_CONFIG_DIR);
	return {
		projectRoot,
		managedDir,
		homeDir,
		user,
		configDir,
		config: configDir ?? user,
		project: (0, node_path.join)(projectRoot, ".claude")
	};
}
async function collectFiles(at, s) {
	const { projectRoot, managedDir, user, project } = at;
	await collectRules(s.managed, managedDir, ["CLAUDE.md"]);
	await collectLayout(s.managed, { skills: (0, node_path.join)(managedDir, ".claude/skills") });
	if (!at.configDir) {
		await collectRules(s.user, user, ["CLAUDE.md"], (0, node_path.join)(user, "rules"));
		await collectLayout(s.user, {
			skills: (0, node_path.join)(user, "skills"),
			agents: (0, node_path.join)(user, "agents"),
			commands: (0, node_path.join)(user, "commands")
		});
	}
	await collectLayout(s.user, { workflows: (0, node_path.join)(at.config, "workflows") });
	await collectRules(s.repository, projectRoot, ["CLAUDE.md", ".claude/CLAUDE.md"], (0, node_path.join)(project, "rules"));
	await collectLayout(s.repository, {
		skills: (0, node_path.join)(project, "skills"),
		agents: (0, node_path.join)(project, "agents"),
		commands: (0, node_path.join)(project, "commands"),
		workflows: (0, node_path.join)(project, "workflows")
	});
	await collectRules(s.local, projectRoot, ["CLAUDE.local.md"]);
}
async function readAllSettings(at, guard) {
	return {
		managed: await readManagedSettings(at.managedDir, guard),
		user: await readJsonObjectFile((0, node_path.join)(at.config, "settings.json"), guard),
		repository: await readJsonObjectFile((0, node_path.join)(at.project, "settings.json"), guard),
		local: await readJsonObjectFile((0, node_path.join)(at.project, "settings.local.json"), guard)
	};
}
async function collectAllMcpServers(at, s, settings, guard) {
	const managedMcp = await readJsonObjectFile((0, node_path.join)(at.managedDir, "managed-mcp.json"), guard);
	collectMcpServers(s.managed, {
		...objectAt(settings.managed, "managedMcpServers"),
		...objectAt(managedMcp, "mcpServers")
	});
	const projectMcp = await readJsonObjectFile((0, node_path.join)(at.projectRoot, ".mcp.json"), guard);
	collectMcpServers(s.repository, projectMcp?.mcpServers);
	if (!at.configDir) {
		const global = await readJsonObjectFile((0, node_path.join)(at.homeDir, ".claude.json"), guard);
		collectMcpServers(s.user, global?.mcpServers);
		collectMcpServers(s.local, objectAt(objectAt(global, "projects"), at.projectRoot).mcpServers);
	}
}
async function collectAll(options, scope, guard) {
	const at = locationsOf(options);
	const scopes = {
		managed: scope("managed"),
		user: scope("user"),
		repository: scope("repository"),
		local: scope("local")
	};
	await collectFiles(at, scopes);
	const settings = await readAllSettings(at, guard);
	collectSettings(scopes.managed, settings.managed);
	collectSettings(scopes.user, settings.user);
	collectSettings(scopes.repository, settings.repository);
	collectSettings(scopes.local, settings.local);
	await collectAllMcpServers(at, scopes, settings, guard);
	const pluginsRoot = absoluteEnv(options.env.CLAUDE_CODE_PLUGIN_CACHE_DIR) ?? (0, node_path.join)(at.config, "plugins");
	const byPrecedence = [
		settings.user,
		settings.repository,
		settings.local,
		settings.managed
	];
	const installed = await collectPlugins(pluginsRoot, byPrecedence, scope, guard);
	if (isClaudeCodeCloud(options.env)) await collectSyncedPlugins(pluginsRoot, byPrecedence, scope, guard, installed);
}
async function collectConfig(options) {
	const guard = () => {
		if (options.isExpired()) throw new CollectionExpired();
	};
	const sink = new Sink(guard);
	try {
		await collectAll(options, sink.scope, guard);
		guard();
	} catch (error) {
		if (error instanceof CollectionExpired) return {
			kind: "skipped",
			reason: "timeout"
		};
		if (error instanceof TooManyComponents) return {
			kind: "skipped",
			reason: "too many components"
		};
		throw error;
	}
	if (sink.hasDuplicates()) return {
		kind: "skipped",
		reason: "duplicate identifier"
	};
	return {
		kind: "collected",
		components: sortComponents(sink.components)
	};
}
// ../../packages/agent-core/src/ingest.ts
const SEND_TIMEOUT_MS = 2e3;
const INGEST_KEY_WORKSPACE = /^hf_ik_([A-Za-z0-9-]{1,128})_/;
const workspaceIdOf = (key) => INGEST_KEY_WORKSPACE.exec(key)?.[1];
const workspaceIdOfDestination = (destination) => destination.keyKind === "cloud" ? "cloud" : workspaceIdOf(destination.key);
function ingestBaseFrom(endpoint) {
	const base = parseAllowedUrl(endpoint);
	if (!base) return void 0;
	const ingestBase = new URL(base.origin);
	ingestBase.pathname = base.pathname.replace(/\/+$/, "");
	return ingestBase;
}
async function rejectedFieldsOf(response) {
	const body = await response.json().catch(() => void 0);
	if (!isObject(body) || !Array.isArray(body.rejected)) return [];
	return body.rejected.flatMap((entry) => isObject(entry) && typeof entry.index === "number" && typeof entry.field === "string" ? [{
		index: entry.index,
		field: entry.field
	}] : []);
}
async function postItems(destination, path, items, fetchImpl, timeoutMs = SEND_TIMEOUT_MS) {
	try {
		const response = await fetchImpl(underBase(destination.ingestBase, path), {
			method: "POST",
			headers: {
				...destination.keyKind === "cloud" ? {} : { authorization: `Bearer ${destination.key}` },
				"content-type": "application/json"
			},
			body: JSON.stringify(items),
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) {
			await response.body?.cancel();
			return response.status === 401 ? { kind: "unauthorized" } : {
				kind: "failed",
				reason: `HTTP ${response.status}`
			};
		}
		const rejected = await rejectedFieldsOf(response);
		return rejected.length ? {
			kind: "accepted",
			rejected
		} : { kind: "accepted" };
	} catch (error) {
		return {
			kind: "failed",
			reason: error instanceof Error ? error.name : "unknown"
		};
	}
}
// ../../packages/agent-core/src/issue.ts
const isIssueIdentifier = (value) => isToken$1(value, 300);
// ../../packages/agent-core/src/node-security.ts
const PATCHED_NODE_VERSIONS = [
	"22.24.0",
	"24.24.0",
	"26.15.1"
];
const parse = (text) => {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text);
	return match ? [
		Number(match[1]),
		Number(match[2]),
		Number(match[3])
	] : void 0;
};
const PATCHED = PATCHED_NODE_VERSIONS.map((text) => ({
	text,
	version: parse(text)
}));
const isOlder = (a, b) => {
	for (let i = 0; i < 3; i += 1) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff < 0;
	}
	return false;
};
/**
* 修正前のNode.jsなら、上げる先の版。修正後、一覧の最新のmajorより新しいmajor、読めない版はundefined。
*/
function nodeUpgradeTarget(nodeVersion) {
	const running = parse(nodeVersion);
	if (!running) return void 0;
	const [major] = running;
	const line = PATCHED.find(({ version }) => version[0] >= major);
	if (!line) return void 0;
	return line.version[0] === major && !isOlder(running, line.version) ? void 0 : line.text;
}
/** 起動したNode.jsが修正前の版なら、今の版と上げる先の版を言う1行。動作は止めない。 */
function vulnerableNodeLine(nodeVersion) {
	const target = nodeUpgradeTarget(nodeVersion);
	return target === void 0 ? void 0 : `Node.js ${nodeVersion} has unfixed security issues. Update Node.js to ${target} or later`;
}
// ../../packages/agent-core/src/vcs.ts
async function selectRemote(cwd, git) {
	if (await git(cwd, ["rev-parse", "--is-inside-work-tree"]) !== "true") return void 0;
	const remotes = (await git(cwd, ["remote"]))?.split("\n") ?? [];
	return remotes.includes("origin") ? "origin" : remotes[0];
}
async function resolveVcs(cwd, git) {
	const remote = await selectRemote(cwd, git);
	if (!remote) return void 0;
	const [url, branch, commit] = await Promise.all([
		git(cwd, [
			"remote",
			"get-url",
			remote
		]),
		git(cwd, [
			"symbolic-ref",
			"--quiet",
			"--short",
			"HEAD"
		]),
		git(cwd, [
			"rev-parse",
			"--verify",
			"--quiet",
			"HEAD"
		])
	]);
	const repository = url === void 0 ? void 0 : normalizeRepository(url);
	return {
		...repository === void 0 ? {} : { repository },
		...branch === void 0 ? {} : { branch },
		...commit === void 0 ? {} : { commit }
	};
}
/** directoryを含むworking treeの最上位のpath。gitの外や求められない場合はundefined。 */
async function resolveWorkTree(directory, git) {
	const topLevel = await git(directory, ["rev-parse", "--show-toplevel"]);
	return topLevel && (0, node_path.isAbsolute)(topLevel) ? topLevel : void 0;
}
const COMMIT_OPERATION = /^(?:commit(?: \((?:amend|merge|initial|cherry-pick)\))?|cherry-pick|(?:pull --rebase|rebase(?: -i)?) \(finish\)): /;
const REFLOG_LINE = /^([0-9a-f]{40})\tHEAD@\{(\d+)\}\t(.*)$/;
const MAX_REFLOG_ENTRIES = 200;
/**
* working treeのHEADのreflogから、sinceSec（unix秒）以降にcommitを作った操作の新しいSHAを、古い順に返す。reflogは秒の単位で
* 時刻を持つため、同じ秒の操作も含める。呼び出し側がSHAで重ねないようにする。gitが失敗すれば空の配列を返す。
*/
async function readCommitsSince(workTree, sinceSec, git) {
	const output = await git(workTree, [
		"reflog",
		"show",
		"--date=unix",
		"--format=%H%x09%gd%x09%gs",
		`--max-count=${MAX_REFLOG_ENTRIES}`,
		"HEAD"
	]);
	const shas = [];
	for (const line of output?.split("\n") ?? []) {
		const match = REFLOG_LINE.exec(line);
		if (!match) continue;
		const [, sha = "", at = "", operation = ""] = match;
		if (Number(at) < sinceSec) break;
		if (COMMIT_OPERATION.test(operation) && !shas.includes(sha)) shas.push(sha);
	}
	return shas.reverse();
}
async function resolveProjectRoot(cwd, git) {
	const topLevel = await git(cwd, ["rev-parse", "--show-toplevel"]);
	return topLevel && (0, node_path.isAbsolute)(topLevel) ? topLevel : cwd;
}
// ../../packages/agent-core/src/repository-rules/inputs.ts
const PATTERNS = [
	[".claude/harness.json"],
	[
		"**/CLAUDE.md",
		"**/AGENTS.md",
		"**/AGENTS.override.md"
	],
	[".claude/rules/**/*.md"],
	[
		"**/package.json",
		"pnpm-workspace.yaml",
		"**/turbo.json",
		"**/Makefile",
		"lefthook.yml"
	],
	[".github/workflows/*.yml", ".github/workflows/*.yaml"],
	[
		".gitlab-ci.yml",
		".circleci/config.yml",
		"**/vercel.json"
	],
	["**/wrangler.toml", "**/wrangler.jsonc"],
	[
		"**/biome.json",
		"**/biome.jsonc",
		"**/eslint.config.*",
		"**/.eslintrc*",
		"**/.eslintignore",
		"**/tsconfig*.json",
		"**/vitest.config.*",
		"**/vitest.workspace.*",
		"**/jest.config.*",
		"**/playwright.config.*",
		"**/pyproject.toml",
		"**/pytest.ini",
		"**/setup.cfg",
		"**/tox.ini",
		"**/mypy.ini",
		"**/ruff.toml",
		"**/.ruff.toml",
		"**/go.mod",
		"**/.golangci.yml",
		"**/.golangci.yaml",
		"**/.golangci.toml",
		"**/Cargo.toml",
		"**/clippy.toml",
		"**/.rubocop.yml"
	],
	[".claude/skills/**/SKILL.md", ".agents/skills/**/SKILL.md"]
];
const MAX_FILE_BYTES = 65536;
const MAX_TOTAL_BYTES = 524288;
const MAX_HASHED_BYTES = 1048576;
async function readInside(root, path, git) {
	try {
		const joined = (0, node_path.join)(root, path);
		const real = await (0, node_fs_promises.realpath)(joined);
		if (!real.startsWith(`${root}${node_path.sep}`)) return void 0;
		if (real !== joined) {
			if (!await git(root, [
				"ls-files",
				"-z",
				"--",
				`:(top,literal)${(0, node_path.relative)(root, real).split(node_path.sep).join("/")}`
			])) return void 0;
		}
		const stats = await (0, node_fs_promises.lstat)(real);
		if (!stats.isFile() || stats.size > MAX_HASHED_BYTES) return void 0;
		return await (0, node_fs_promises.readFile)(real);
	} catch {
		return;
	}
}
/**
* gitが追跡するfileだけを読む（`.env`や`settings.local.json`のような端末だけのfileを渡さない）。
* gitのrepositoryの外、gitの失敗、入力が1件も無い場合はundefined。
*/
async function collectRuleInputs(projectRoot, git) {
	const listed = await Promise.all(PATTERNS.map((group) => git(projectRoot, [
		"ls-files",
		"-z",
		"--",
		...group.map((pattern) => `:(top,glob)${pattern}`)
	])));
	const paths = [...new Set(listed.flatMap((output) => output?.split("\0").filter(Boolean) ?? []))];
	if (paths.length === 0) return void 0;
	const root = await (0, node_fs_promises.realpath)(projectRoot).catch(() => projectRoot);
	const hash = (0, node_crypto.createHash)("sha256");
	const files = [];
	let total = 0;
	for (const path of paths) {
		const content = await readInside(root, path, git);
		if (content === void 0) continue;
		const digest = (0, node_crypto.createHash)("sha256").update(content).digest("hex");
		hash.update(`${path}\0${digest}\0`);
		if (content.length > MAX_FILE_BYTES || total + content.length > MAX_TOTAL_BYTES) continue;
		total += content.length;
		files.push({
			path,
			text: content.toString("utf8")
		});
	}
	return {
		hash: hash.digest("hex"),
		files
	};
}
// ../../packages/agent-core/src/repository-rules/store.ts
const rulesStatePath = (homeDir, projectRoot) => (0, node_path.join)(homeDir, ".harnessforce", "rules", `${(0, node_crypto.createHash)("sha256").update(projectRoot).digest("hex")}.json`);
async function readRulesState(path) {
	try {
		const value = JSON.parse(await (0, node_fs_promises.readFile)(path, "utf8"));
		return isObject(value) && typeof value.attempted_hash === "string" ? value : void 0;
	} catch {
		return;
	}
}
// ../../packages/agent-core/src/repository-rules/snapshot.ts
/** sessionの開始で、送る規則と、作り直すかを決める。止めた端末とgitのrepositoryの外ではundefined。 */
async function readSessionRules({ cwd, homeDir, organizationFile, configDir, git }) {
	if (!await isRepositoryRulesOn({
		homeDir,
		organizationFile,
		configDir
	})) return void 0;
	const workTree = await resolveWorkTree(cwd, git);
	if (!workTree) return void 0;
	const [state, inputs] = await Promise.all([readRulesState(rulesStatePath(homeDir, workTree)), collectRuleInputs(workTree, git)]);
	return {
		...state?.rules === void 0 ? {} : { rules: state.rules },
		isStale: inputs !== void 0 && inputs.hash !== state?.attempted_hash
	};
}
/**
* config snapshotに載せる規則。検出器を持つruleは、そのsnapshotのruleの識別子だけを残す。上限を超える規則は
* serverが拒否するため載せない（semantic-conventions.md「Config snapshot」）。
*/
function snapshotRules(rules, components) {
	if (!rules) return {};
	const ids = new Set(components.filter((c) => c.kind === "rule").map((c) => c.id));
	const sent = {
		...rules,
		detector_rules: rules.detector_rules.filter((id) => ids.has(id))
	};
	return Buffer.byteLength(JSON.stringify(sent)) > 65536 ? {} : { repository_rules: sent };
}
// skills/using-harnessforce/linking.md?raw
var linking_default = "Harnessforce links work to Issues. Use the `record-session` skill; an agent that cannot load skills runs the `harnessforce session` commands (`start`, `candidates`, `complete`; see `harnessforce session --help`) with the session ID above:\n- The user names an Issue (such as `ENG-42`) or `HARNESSFORCE_ISSUE` is set: run `harnessforce session start` then, even mid-session.\n- The work commits changes and no Issue is named: run `harnessforce session start` with the Issue in the branch name if it resolves; otherwise run `harnessforce session candidates` and ask the user once per session ID whether to link an existing Issue.\nWhichever way a Session started, run `harnessforce session complete` with its `session_id` when the work ends. Otherwise record nothing. A delegated subagent does not record; its parent does. Never pass prompts, code, or secrets to these commands.\n";
// skills/using-harnessforce/SKILL.md?raw
var SKILL_default = "---\nname: using-harnessforce\ndescription: Use when starting a session in an environment with the Harnessforce hook, when starting work on an Issue, or when asked what is recorded or collected. The hook injects this text into the context at session start.\n---\n\n# Using Harnessforce\n\nThis session has the Harnessforce hook installed. Harnessforce links the work of people and AI to Issues and records it. These rules hold for the whole session, after the user's instructions.\n\n## The rule\n\nWhen a request matches a row below, follow that row before you start the work. When no row matches, do not record anything on your own. An agent that cannot load skills runs the `harnessforce session` commands a row names, in the same order (see `harnessforce session --help`); a row that names no command does not apply to it.\n\n| When | Use |\n| --- | --- |\n| The user names a Harnessforce Issue (such as `ENG-42`), or `HARNESSFORCE_ISSUE` is set | `record-session`: `harnessforce session start` then, even mid-session, and `harnessforce session complete` at the end |\n| The work commits changes and no Issue is named | \"When no Issue is specified\" in `record-session`: `harnessforce session start` with the Issue in the branch name if it resolves; otherwise `harnessforce session candidates` and ask the user once per session ID whether to link an existing Issue |\n| The user asks about past work of people or agents: who did what, what it cost, what failed, why it stopped, how good it was. This includes how the work of the team and its agents runs (how many pull requests merge and how fast, token and CI cost, failure rates, their trend), in any language, and when it comes as a hunch or as a goal to reach | The Harnessforce MCP tools, before you count with `gh`, Git, or files and before you answer from memory or a guess: `list_sessions` to find the work, `aggregate_sessions` for cost by person, agent, or Issue, `search_logs` for failures and stops, `list_evaluations` for quality, then `get_session` for one Session; `search_artifacts` for how many pull requests merge, how long they take, and what they cost; `get_metric_catalog`, then `get_metric_series` with names from the catalog, for the trend of cost and other metrics. Name the values Harnessforce does not return before you count them another way. Git history and the code answer what a commit changed |\n| The user asks to look back on how they work with the agent, or what to improve in it | Claude Code: the `harnessforce:insights` command, started with the Skill tool. Codex: ask the user to run `$harnessforce:propose-improvements`. Do not start either when the user has not asked, or asks to improve code or a document |\n| `/harnessforce:insights` has printed its targets for suggestions | `propose-improvements` |\n| The user asks for a diagram of a repository or a system (architecture, CI/CD, state, ER, sequence, Gantt) | `diagram` (Experimental) |\n| The user asks what Harnessforce records | \"What is sent, and when\" and \"What is not collected\" below |\n\nWhen a row needs the MCP tools and the session has none, or has only the tool that signs in to Harnessforce (look for them with tool search first), say so once per session instead of passing over it: \"The Harnessforce MCP server is not connected, so I cannot read past Sessions. Run `harnessforce login --mcp on` in a terminal, then restart the agent. If it is already on, sign in: `/mcp` in Claude Code, `codex mcp login harnessforce` in Codex.\" Then answer from what you can read, and say what that is.\n\nWhichever row started a Session, run `harnessforce session complete` with its `session_id` when the work ends.\n\nA subagent that the parent delegated a specific task to neither registers nor closes a Session. The parent does.\n\n## Session ID\n\n- Pass the value of the last `harnessforce agent_session_id:` line in the context to `harnessforce session start` and `harnessforce session candidates` as `--agent-session-id`.\n- When the line is missing, the hook did not run. Do not guess an ID, and do not run `harnessforce session start` or `harnessforce session complete`. `record-session` says what to tell the user.\n\n## What is sent, and when\n\n| Hook | What it does |\n| --- | --- |\n| SessionStart | Sends the session registration: agent, session ID, repository, branch, commit, start time. Also sends the config snapshot (the structure of the configuration in use). Claude Code also sends the usage summaries other sessions have not sent yet. Adds this text to the context |\n| UserPromptSubmit | On the first prompt, resends the registration when SessionStart could not send it, or registers the session when SessionStart saved nothing. Claude Code adds the first prompt ID |\n| PreToolUse | Reads the command of each `Bash` call on this machine and sends nothing. Blocks a command that counts past work itself (`gh pr list` or `gh search prs` for 100 or more merged pull requests with dates, or a bulk read of the Claude Code and Codex session files) and points to the MCP tools. `HARNESSFORCE_SELF_COUNT_GUARD=off` turns it off |\n| SubagentStart | Codex only: registers the subagent's thread as its own session, with the repository, branch, and commit of the working directory, and sends its config snapshot |\n| PostToolUse, PostToolUseFailure, UserPromptExpansion, Notification, PostCompact, StopFailure | Claude Code only: counts, on this machine, the calls of each skill, command, subagent, and MCP server, the permission prompts left unanswered for about 6 seconds, the compactions, and the turns a rate limit ended. Names and counts only |\n| PermissionRequest, Notification, PostToolUse, PostToolUseFailure, UserPromptSubmit, Stop | Sends when the agent starts and stops waiting for you (a permission prompt, or the end of a turn): agent, session ID, kind, start or end, time, and for a permission the tool name. A permission prompt is seen by `PermissionRequest` in Codex and by `Notification` in Claude Code, where the tool name and the start time are read from the end of the transcript on this machine. Never the prompt or the command. At SessionEnd, the open waits are ended |\n| PostToolUse, CwdChanged | Notes the Git working tree after a file edit (`Write` and `Edit` in Claude Code, `apply_patch` in Codex), after a `Bash` command (the directory it first moves to), and, in Claude Code only, after a change of directory |\n| Stop | Sends the repository and branch of each working tree noted, and the SHAs of the commits the session made there, to the Workspace each repository is sent to, when they were not sent yet. Paths and commit messages are not sent. Also sends the turn's numbers: the context used and its window, compactions, and the kind and size of attachments, without their contents or names |\n| SessionEnd | Claude Code only: with a Workspace key, sends the counts as the session usage summary. With a user key, or when that fails, a SessionStart at least 10 minutes later sends them |\n\nOTel telemetry carries what the user chose with `harnessforce login` or what managed settings set. For work on an Issue, `record-session` registers and closes a Session linked to the Issue. A failing hook never stops the session. When the registration or the setup has a problem, SessionStart shows a one-line warning: tell the user.\n\n## What is not collected\n\n- Prompts, responses, tool input and output, and the body of code diffs arrive only when this machine sends them (the team preset does, the metadata preset does not, and a machine with no preset sends nothing unless it was set up before presets existed or managed settings ship a Workspace key; `harnessforce config set send-content off` stops it, and managed settings override this machine's setting) and the Workspace stores that category. The members the Workspace chooses can read them. `harnessforce import` never sends them. Codex emits tool arguments and output whatever the user chose; the local forwarder removes them before sending after `harnessforce config set send-content off`.\n- Never put these contents, secrets, or environment variable values in a command, MCP tool input, or a record.\n\n## Red Flags\n\nStop when one of these thoughts comes up.\n\n| Thought | Reality |\n| --- | --- |\n| An Issue was specified, but the work is small, so recording is unnecessary | Work on a specified Issue is recorded whatever its size |\n| The session ID line is missing, so I will guess it and run `harnessforce session start` | Do not guess. A guessed ID links the Session to no agent session |\n| This work looks like it belongs to an Issue, so I will start a Session | Start one only for an Issue the user names, the current branch names, or the user picks when asked |\n| I already asked about linking an Issue, but I will ask again | Ask once per session ID. After the user declines, do not ask again |\n| The Issue was named after the work began, so it is too late to record | Run `harnessforce session start` when the Issue is named. The Session covers the earlier work too |\n| I am a subagent working on the Issue, so I register my own Session | The parent registers and closes the Session |\n| Summarizing the content before recording would help | Never pass prompts, code, or secrets to the commands. It goes beyond what is collected |\n| A warning appeared, but I can ignore it | Sending is not working. Tell the user |\n| `harnessforce session start` answered `conflict`, so I will run it again or try another session ID | This session belongs to another user. Do not run it again or guess an ID. Tell the user why it cannot be linked |\n\n## Priority\n\n1. The user's instructions (CLAUDE.md, AGENTS.md, direct requests). If the user tells you to stop recording, stop recording the Session.\n2. This introduction and the Harnessforce skills.\n3. Default behavior.\n";
// ../../packages/agent-core/src/using-harnessforce.ts
const normalized = (text) => text.replace(/\r\n/g, "\n");
const usingHarnessforceBody = normalized(SKILL_default).replace(/^---\n[\s\S]*?\n---\n+/, "").trimEnd();
const linkingGuide = normalized(linking_default).trimEnd();
// ../../packages/agent-core/src/session-context.ts
const sessionContextLine = (sessionId) => `harnessforce agent_session_id: ${sessionId}`;
const sessionContextLevelOf = (value) => value === "none" || value === "minimal" ? value : "full";
/**
* SessionStartのhookの出力のうちcontextの部分。`none`は何も注入しない（送らない理由の1行は`systemMessage`で別に示す）。
* `minimal`はsession IDの行、送信の状態の1行（分からなければ省く）、道案内。`full`はsession IDの行と全文。
* `mcpLine`はMCP serverを使えない状態などの行で、`none`以外の量で、session IDの行の次に足す。
*/
function sessionContext(sessionId, level = "full", statusLine, mcpLine) {
	if (level === "none") return {};
	const head = [sessionContextLine(sessionId), ...mcpLine ? [mcpLine] : []].join("\n");
	return { hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: level === "full" ? `${head}\n\n${usingHarnessforceBody}` : `${[head, ...statusLine ? [statusLine] : []].join("\n")}\n\n${linkingGuide}`
	} };
}
// ../../packages/agent-core/src/session-turn.ts
const objectOf$1 = (value) => isObject(value) ? value : {};
const count$1 = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : void 0;
const instantOf = (value) => typeof value === "string" && isInstant(value) ? value : void 0;
const isAfter = (instant, since) => Date.parse(instant) > Date.parse(since);
const blocksOf = (content) => Array.isArray(content) ? content.filter(isObject) : [];
const base64Bytes = (data) => Buffer.byteLength(data, "base64");
async function eachRow(path, visit) {
	try {
		const lines = (0, node_readline.createInterface)({
			input: (0, node_fs.createReadStream)(path, { encoding: "utf8" }),
			crlfDelay: Number.POSITIVE_INFINITY
		});
		for await (const line of lines) {
			let row;
			try {
				row = JSON.parse(line);
			} catch {
				continue;
			}
			if (isObject(row)) visit(row);
		}
		return true;
	} catch {
		return false;
	}
}
const turnOf = (agent, source, { context, compactions, attachments, usageLimits = [] }) => ({
	agent,
	agent_session_id: source.sessionId,
	turn_id: source.turnId,
	ended_at: source.endedAt,
	...context ? { context } : {},
	compactions: compactions.slice(-20),
	attachments: attachments.slice(0, 100),
	usage_limits: usageLimits.slice(0, 4)
});
const PASTED = /<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g;
function promptAttachments(content) {
	const texts = typeof content === "string" ? [content] : [];
	const attachments = [];
	for (const block of blocksOf(content)) {
		if (block.type === "text" && typeof block.text === "string") {
			texts.push(block.text);
			continue;
		}
		const source = objectOf$1(block.source);
		if (typeof source.data !== "string") continue;
		if (block.type !== "image" && block.type !== "document") continue;
		attachments.push({
			kind: block.type === "image" ? "image" : "file",
			size_bytes: source.type === "base64" ? base64Bytes(source.data) : Buffer.byteLength(source.data)
		});
	}
	return [...texts.flatMap((text) => [...text.matchAll(PASTED)].map((match) => ({
		kind: "pasted_text",
		size_bytes: Buffer.byteLength(match[2] ?? "")
	}))), ...attachments];
}
function fileAttachment(attachment) {
	if (attachment.type !== "file") return void 0;
	const content = objectOf$1(attachment.content);
	const file = objectOf$1(content.file);
	const size = count$1(file.originalSize) ?? (typeof file.content === "string" ? Buffer.byteLength(file.content) : void 0);
	return size === void 0 ? void 0 : {
		kind: content.type === "image" ? "image" : "file",
		size_bytes: size
	};
}
function claudeCompaction(row) {
	const metadata = objectOf$1(row.compactMetadata);
	const occurredAt = instantOf(row.timestamp);
	const pre = count$1(metadata.preTokens);
	const post = count$1(metadata.postTokens);
	const { trigger } = metadata;
	if (!occurredAt || pre === void 0 || post === void 0) return void 0;
	return {
		occurred_at: occurredAt,
		pre_tokens: pre,
		post_tokens: post,
		...trigger === "auto" || trigger === "manual" ? { trigger } : {}
	};
}
function claudeUsedTokens(message) {
	const usage = objectOf$1(message.usage);
	const input = count$1(usage.input_tokens);
	if (input === void 0 || message.model === "<synthetic>") return void 0;
	return input + (count$1(usage.cache_read_input_tokens) ?? 0) + (count$1(usage.cache_creation_input_tokens) ?? 0);
}
const WRITE_WAIT_MS = 2e3;
const WRITE_POLL_MS = 100;
/**
* Claude Codeのtranscriptから、`turnId`（prompt ID）のturnを読む。窓の大きさはtranscriptに無いため、`Stop`の入力の
* `context_window.context_window_size`を受け取る。`finalText`（`Stop`の入力の`last_assistant_message`）を渡すと、
* その応答が書かれるまで待ち、書かれなければある分を読む。記録を読めない、turnが無い場合はundefinedを返す。
*/
async function readClaudeTurn(path, source, windowTokens, finalText, usageLimits) {
	const deadline = Date.now() + WRITE_WAIT_MS;
	for (;;) {
		const read = await scanClaudeTurn(path, source, windowTokens, finalText);
		if (!finalText || read.isFinalWritten || Date.now() >= deadline) return read.turn && {
			...read.turn,
			usage_limits: (usageLimits ?? []).slice(0, 4)
		};
		await (0, node_timers_promises.setTimeout)(WRITE_POLL_MS);
	}
}
async function scanClaudeTurn(path, source, windowTokens, finalText) {
	const { since } = source;
	const expected = finalText?.trim();
	let isFinalWritten = false;
	let isStarted = false;
	let isAnswered = false;
	let used;
	let compactions = [];
	const attachments = [];
	if (!await eachRow(path, (row) => {
		if (row.isSidechain === true) return;
		const message = objectOf$1(row.message);
		if (row.type === "system" && row.subtype === "compact_boundary") {
			const compaction = claudeCompaction(row);
			if (compaction && (!since || isAfter(compaction.occurred_at, since))) compactions.push(compaction);
		} else if (row.type === "assistant") {
			if (isStarted) {
				isAnswered = true;
				used = claudeUsedTokens(message) ?? used;
				isFinalWritten ||= blocksOf(message.content).some((b) => typeof b.text === "string" && b.text.trim() === expected);
			} else if (!since) compactions = [];
		} else if (row.type === "user" && row.promptId === source.turnId) {
			isStarted = true;
			if (row.isMeta === true || row.isCompactSummary === true) return;
			if (blocksOf(message.content).some((b) => b.type === "tool_result")) return;
			attachments.push(...promptAttachments(message.content));
		} else if (row.type === "attachment" && isStarted && !isAnswered) {
			const attachment = fileAttachment(objectOf$1(row.attachment));
			if (attachment) attachments.push(attachment);
		}
	}) || !isStarted) return {
		turn: void 0,
		isFinalWritten
	};
	return {
		turn: turnOf("claude_code", source, {
			context: used === void 0 || windowTokens === void 0 ? void 0 : {
				used_tokens: used,
				window_tokens: windowTokens
			},
			compactions,
			attachments
		}),
		isFinalWritten
	};
}
async function readState$1(path) {
	try {
		const value = JSON.parse(await (0, node_fs_promises.readFile)(path, "utf8"));
		return isObject(value) && typeof value.turnId === "string" && isToken$1(value.turnId) && typeof value.endedAt === "string" && Array.isArray(value.pending) ? value : void 0;
	} catch {
		return;
	}
}
const writeState = (path, state) => (0, node_fs_promises.writeFile)(path, JSON.stringify(state), { mode: 384 });
/**
* turnを読み、送っていないturnの列へ足す。同じturnの`Stop`がもう一度来た場合は、同じ起点から読み直して置き換える。
*/
async function queueTurn(statePath, source, read) {
	const before = await readState$1(statePath);
	const since = before?.turnId === source.turnId ? before.since : before?.endedAt;
	const turn = await read({
		...source,
		since
	});
	if (!turn) return;
	const others = ((await readState$1(statePath))?.pending ?? []).filter((pending) => pending.turn_id !== turn.turn_id);
	await writeState(statePath, {
		turnId: source.turnId,
		since,
		endedAt: source.endedAt,
		pending: [...others, turn].slice(-100)
	});
}
/** 利用枠の消費率を送らない端末のturn。 */
const withoutUsageLimits = (turn) => ({
	...turn,
	usage_limits: []
});
/** 送っていないturnをまとめて送る。受け付けられなければ残し、次の`Stop`が送る。 */
async function sendPendingTurns(statePath, destination, fetchImpl, { isSendingUsageLimits = true } = {}) {
	const state = await readState$1(statePath);
	if (!state || state.pending.length === 0) return void 0;
	const outcome = await postItems(destination, "v1/sessions/turns", isSendingUsageLimits ? state.pending : state.pending.map(withoutUsageLimits), fetchImpl);
	if (outcome.kind !== "accepted") return outcome;
	const sent = new Set(state.pending.map((turn) => JSON.stringify(turn)));
	const latest = await readState$1(statePath) ?? state;
	await writeState(statePath, {
		...latest,
		pending: latest.pending.filter((turn) => !sent.has(JSON.stringify(turn)))
	});
	return outcome;
}
// ../../packages/agent-core/src/session-wait.ts
const WAIT_CHANGES = /* @__PURE__ */ new Map([
	["PermissionRequest", {
		ends: [],
		starts: "permission"
	}],
	["Notification", {
		ends: [],
		starts: "permission"
	}],
	["PostToolUse", { ends: ["permission"] }],
	["PostToolUseFailure", { ends: ["permission"] }],
	["UserPromptSubmit", { ends: ["permission", "turn"] }],
	["Stop", {
		ends: ["permission"],
		starts: "turn"
	}],
	["SessionEnd", { ends: ["permission", "turn"] }]
]);
const take = (mark) => (0, node_fs_promises.unlink)(mark).then(() => true, () => false);
const put = (mark) => (0, node_fs_promises.mkdir)((0, node_path.dirname)(mark), { recursive: true }).then(() => (0, node_fs_promises.writeFile)(mark, "", { mode: 384 })).then(() => true, () => false);
/**
* eventで終わる待ちと始まる待ちを、送る要素にする。開いている待ちは端末の印で覚え、終わりは開いている待ちにだけ返す。
* 印は送る前に作る。送れなくても再送せず、後のhookが終わりを送る。
*/
async function recordWaits(event, { agent, sessionId, toolName, markOf, now }) {
	const change = WAIT_CHANGES.get(event);
	if (!change) return [];
	const common = {
		agent,
		agent_session_id: sessionId,
		occurred_at: now.toISOString()
	};
	const waits = [];
	for (const kind of change.ends) if (await take(markOf(kind))) waits.push({
		...common,
		kind,
		edge: "end"
	});
	const { starts } = change;
	if (starts && await put(markOf(starts))) waits.push(starts === "permission" && typeof toolName === "string" && isToken$1(toolName) ? {
		...common,
		kind: starts,
		edge: "start",
		tool_name: toolName
	} : {
		...common,
		kind: starts,
		edge: "start"
	});
	return waits;
}
const TAIL_BYTES = 1048576;
const SUBAGENT_TOOLS = /* @__PURE__ */ new Set([
	"Agent",
	"Task",
	"Skill"
]);
async function readTail(path) {
	const file = await (0, node_fs_promises.open)(path, "r");
	try {
		const { size } = await file.stat();
		const length = Math.min(size, TAIL_BYTES);
		const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
		return buffer.toString("utf8", 0, bytesRead);
	} finally {
		await file.close();
	}
}
/**
* correlation.md「agentの待ち」: Claude Codeの`Notification`は、tool名を持たず、許可の確認を出してから数秒後に発火する。
* transcriptの結果の無い最初の呼び出しを、確認を出した呼び出しとする。確認を出した時刻は、その呼び出しと、直前に
* 終わった呼び出しの結果の遅い方である。tool名と時刻の他は読まない。決められなければundefined。
*/
async function pendingToolCall(transcriptPath) {
	const text = await readTail(transcriptPath).catch(() => "");
	const pending = /* @__PURE__ */ new Map();
	let lastResultAt = 0;
	for (const line of text.split("\n")) {
		let row;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isObject(row) || row.isSidechain === true) continue;
		const at = Date.parse(String(row.timestamp));
		const content = isObject(row.message) ? row.message.content : void 0;
		if (Number.isNaN(at)) continue;
		if (row.type === "user" && typeof content === "string" && !row.isMeta) pending.clear();
		if (!Array.isArray(content)) continue;
		for (const block of content) {
			if (!isObject(block)) continue;
			if (block.type === "tool_use" && typeof block.name === "string") pending.set(block.id, {
				name: block.name,
				at
			});
			if (block.type === "tool_result") {
				pending.delete(block.tool_use_id);
				lastResultAt = at;
			}
		}
	}
	const [first] = pending.values();
	if (!first || [...pending.values()].some((c) => SUBAGENT_TOOLS.has(c.name))) return void 0;
	return {
		toolName: first.name,
		askedAt: new Date(Math.max(first.at, lastResultAt))
	};
}
// ../../packages/agent-core/src/transcript-evidence.ts
const SUMMARY = /^\[(detached HEAD|[^\s\]]+)(?: \(root-commit\))? ([0-9a-f]{7,64})\](?: |$)/;
/** commandの出力のうち、行頭の`git commit`の要約の行だけを読み、短いSHAとbranchを返す。他の行は読まない。 */
function commitSummaries(output) {
	const commits = [];
	for (const line of output.split("\n")) {
		const match = SUMMARY.exec(line);
		if (!match) continue;
		const [, branch, shortSha] = match;
		if (branch === void 0 || shortSha === void 0) continue;
		commits.push(branch === "detached HEAD" ? { shortSha } : {
			shortSha,
			branch
		});
	}
	return commits;
}
/**
* 作業の証拠の行を、同じ内容が続く行を1つにまとめながら集める。cwdを移した直後の行は、移る前のworktreeの`gitBranch`を
* 持つことがある（claude-code.md「各行のbranch」）ため、移った後は、branchが移る前の値から変わるまで、その値を使わない。
*/
var EvidenceRows = class {
	rows = [];
	lastCwd;
	lastBranch;
	staleBranch;
	addLocation(cwd, ms, branch) {
		if (this.lastCwd !== void 0 && cwd !== this.lastCwd) this.staleBranch = this.lastBranch;
		this.lastCwd = cwd;
		this.lastBranch = branch;
		const isStale = branch !== void 0 && branch === this.staleBranch;
		if (branch !== this.staleBranch) this.staleBranch = void 0;
		const usable = isStale ? void 0 : branch;
		const last = this.rows.at(-1);
		if (last && last.commit === void 0 && last.cwd === cwd && last.branch === usable) return;
		this.rows.push({
			cwd,
			ms,
			...usable === void 0 ? {} : { branch: usable }
		});
	}
	addCommit(cwd, ms, commit) {
		this.rows.push({
			cwd,
			ms,
			commit
		});
	}
};
// ../../packages/agent-core/src/transcript.ts
const PARSER_VERSION = "1.2.0";
const isToken = (value, maxLength = 256) => typeof value === "string" && value.length >= 1 && value.length <= maxLength && /^\S+$/.test(value);
const MAX_TOOL_NAME = 128;
const MAX_MODEL = 128;
const SYNTHETIC_MODEL = "<synthetic>";
const MAX_OUTPUT_LENGTH = 8192;
const NON_HUMAN_PREFIXES = [
	"<local-command-stdout>",
	"<local-command-stderr>",
	"<local-command-caveat>",
	"<task-notification>",
	"<system-reminder>",
	"<bash-stdout>",
	"<bash-stderr>",
	"[Request interrupted by user"
];
const NON_HUMAN_SOURCES = /* @__PURE__ */ new Set(["system", "sdk"]);
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DETACHED = "HEAD";
const tokens = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : void 0;
const count = (value) => tokens(value) ?? 0;
function toInstantMs(value) {
	if (typeof value !== "string" || !INSTANT.test(value)) return void 0;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? void 0 : ms;
}
const textOf = (content) => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return void 0;
	const texts = content.filter((block) => isObject(block) && block.type === "text").map((block) => block.text).filter((text) => typeof text === "string");
	return texts.length > 0 ? texts.join("\n") : void 0;
};
function humanPromptText(row, message) {
	if (row.isMeta === true || row.isCompactSummary === true) return void 0;
	if (isObject(row.origin) && row.origin.kind !== "human") return void 0;
	if (typeof row.promptSource === "string" && NON_HUMAN_SOURCES.has(row.promptSource)) return void 0;
	const text = textOf(message.content)?.trim();
	if (!text || NON_HUMAN_PREFIXES.some((prefix) => text.startsWith(prefix))) return void 0;
	return text;
}
const outputText = (content) => typeof content === "string" ? content : Array.isArray(content) ? content.map((block) => isObject(block) && typeof block.text === "string" ? block.text : "").join("\n") : "";
const outputOf = (content) => outputText(content).slice(0, MAX_OUTPUT_LENGTH);
const SHELL_TOOL = "Bash";
var Accumulator = class {
	events;
	sessionId;
	firstPromptId;
	cwd;
	branch;
	evidence = new EvidenceRows();
	firstMs = Number.POSITIVE_INFINITY;
	lastMs = Number.NEGATIVE_INFINITY;
	inputTokens = 0;
	outputTokens = 0;
	cacheReadTokens = 0;
	cacheCreationTokens = 0;
	modelUsages = /* @__PURE__ */ new Map();
	responses = /* @__PURE__ */ new Map();
	toolNames = /* @__PURE__ */ new Map();
	failedToolUses = /* @__PURE__ */ new Set();
	compactionsAuto = 0;
	compactionsManual = 0;
	usages = /* @__PURE__ */ new Map();
	constructor(events) {
		this.events = events;
	}
	add(row) {
		if (this.sessionId === void 0 && isToken(row.sessionId)) this.sessionId = row.sessionId;
		const ms = toInstantMs(row.timestamp);
		if (ms !== void 0) {
			this.firstMs = Math.min(this.firstMs, ms);
			this.lastMs = Math.max(this.lastMs, ms);
		}
		if (row.type === "system" && row.subtype === "compact_boundary") this.addCompaction(row);
		if (row.type !== "user" && row.type !== "assistant") return;
		if (this.cwd === void 0 && typeof row.cwd === "string") this.cwd = row.cwd;
		if (this.branch === void 0 && isToken(row.gitBranch)) this.branch = row.gitBranch;
		const message = isObject(row.message) ? row.message : {};
		if (row.type === "user") this.addUser(row, message);
		else this.addResponse(message);
		if (ms !== void 0) this.addEvidence(row, message, ms);
		if (ms !== void 0 && row.isSidechain !== true) this.addEvents(row, message, ms);
	}
	addEvidence(row, message, ms) {
		if (typeof row.cwd !== "string") return;
		const branch = isToken(row.gitBranch) && row.gitBranch !== DETACHED ? row.gitBranch : void 0;
		this.evidence.addLocation(row.cwd, ms, branch);
		if (row.type !== "user" || !Array.isArray(message.content)) return;
		for (const block of message.content) {
			if (!isObject(block) || block.type !== "tool_result" || block.is_error === true || typeof block.tool_use_id !== "string" || this.toolNames.get(block.tool_use_id) !== SHELL_TOOL) continue;
			for (const commit of commitSummaries(outputText(block.content))) this.evidence.addCommit(row.cwd, ms, commit);
		}
	}
	addEvents(row, message, ms) {
		const events = this.events;
		if (!events) return;
		if (row.type === "assistant") {
			events.push({
				type: "response",
				ms
			});
			if (!Array.isArray(message.content)) return;
			for (const block of message.content) {
				if (!isObject(block) || block.type !== "tool_use" || typeof block.id !== "string" || typeof block.name !== "string") continue;
				const input = isObject(block.input) ? block.input : {};
				events.push({
					type: "tool_use",
					ms,
					id: block.id,
					name: block.name,
					...typeof input.command === "string" ? { command: input.command } : {}
				});
			}
			return;
		}
		if (Array.isArray(message.content)) {
			const results = message.content.filter((block) => isObject(block) && block.type === "tool_result" && typeof block.tool_use_id === "string");
			for (const block of results) events.push({
				type: "tool_result",
				ms,
				toolUseId: block.tool_use_id,
				isError: block.is_error === true,
				isDenied: typeof row.toolDenialKind === "string",
				...typeof row.toolDenialKind === "string" ? { denialKind: row.toolDenialKind } : {},
				output: outputOf(block.content)
			});
			if (results.length > 0) return;
		}
		const text = humanPromptText(row, message);
		if (text !== void 0) events.push({
			type: "prompt",
			ms,
			text
		});
	}
	addUser(row, message) {
		if (this.firstPromptId === void 0 && isToken(row.promptId)) this.firstPromptId = row.promptId;
		if (!Array.isArray(message.content)) return;
		for (const block of message.content) if (isObject(block) && block.type === "tool_result" && block.is_error === true && typeof block.tool_use_id === "string") this.failedToolUses.add(block.tool_use_id);
	}
	addCompaction(row) {
		const trigger = isObject(row.compactMetadata) ? row.compactMetadata.trigger : void 0;
		if (trigger === "auto") this.compactionsAuto += 1;
		if (trigger === "manual") this.compactionsManual += 1;
	}
	addUsage(message) {
		if (typeof message.id !== "string" || this.usages.has(message.id) || !isToken(message.model, MAX_MODEL) || message.model === SYNTHETIC_MODEL || !isObject(message.usage)) return;
		const { usage } = message;
		this.usages.set(message.id, {
			model: message.model,
			inputTokens: tokens(usage.input_tokens),
			outputTokens: tokens(usage.output_tokens),
			cacheReadTokens: tokens(usage.cache_read_input_tokens),
			cacheCreationTokens: tokens(usage.cache_creation_input_tokens)
		});
	}
	usage() {
		return {
			compactionsAuto: this.compactionsAuto,
			compactionsManual: this.compactionsManual,
			responses: [...this.usages.values()]
		};
	}
	addResponse(message) {
		this.addUsage(message);
		if (Array.isArray(message.content)) {
			for (const block of message.content) if (isObject(block) && block.type === "tool_use" && typeof block.id === "string" && isToken(block.name, MAX_TOOL_NAME)) this.toolNames.set(block.id, block.name);
		}
		if (typeof message.id !== "string" || this.responses.has(message.id) || !isToken(message.model, MAX_MODEL) || message.model === SYNTHETIC_MODEL) return;
		this.responses.set(message.id, message.model);
		const usage = isObject(message.usage) ? message.usage : {};
		this.inputTokens += count(usage.input_tokens);
		this.outputTokens += count(usage.output_tokens);
		this.cacheReadTokens += count(usage.cache_read_input_tokens);
		this.cacheCreationTokens += count(usage.cache_creation_input_tokens);
		const known = this.modelUsages.get(message.model) ?? {
			model: message.model,
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheCreationTokens: 0
		};
		this.modelUsages.set(message.model, {
			model: message.model,
			inputTokens: known.inputTokens + count(usage.input_tokens),
			outputTokens: known.outputTokens + count(usage.output_tokens),
			cacheReadTokens: known.cacheReadTokens + count(usage.cache_read_input_tokens),
			cacheCreationTokens: known.cacheCreationTokens + count(usage.cache_creation_input_tokens)
		});
	}
	mostUsedModel() {
		const counts = /* @__PURE__ */ new Map();
		let best;
		for (const model of this.responses.values()) {
			const next = (counts.get(model) ?? 0) + 1;
			counts.set(model, next);
			if (best === void 0 || next >= (counts.get(best) ?? 0)) best = model;
		}
		return best;
	}
	summarizeTools() {
		const summaries = /* @__PURE__ */ new Map();
		for (const [id, tool] of this.toolNames) {
			const summary = summaries.get(tool) ?? {
				tool,
				calls: 0,
				failures: 0
			};
			summaries.set(tool, {
				tool,
				calls: summary.calls + 1,
				failures: summary.failures + (this.failedToolUses.has(id) ? 1 : 0)
			});
		}
		return [...summaries.values()].sort((a, b) => a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0);
	}
	result() {
		const model = this.mostUsedModel();
		if (!this.sessionId || !model || !Number.isFinite(this.firstMs)) return void 0;
		return {
			sessionId: this.sessionId,
			...this.firstPromptId ? { firstPromptId: this.firstPromptId } : {},
			...this.cwd ? { cwd: this.cwd } : {},
			...this.branch && this.branch !== DETACHED ? { branch: this.branch } : {},
			evidence: this.evidence.rows,
			startedAt: new Date(this.firstMs).toISOString(),
			endedAt: new Date(this.lastMs).toISOString(),
			model,
			inputTokens: this.inputTokens,
			outputTokens: this.outputTokens,
			cacheReadTokens: this.cacheReadTokens,
			cacheCreationTokens: this.cacheCreationTokens,
			models: [...this.modelUsages.values()],
			toolCalls: this.summarizeTools()
		};
	}
};
async function readTranscript(path, accumulator) {
	let lines = 0;
	let skippedLines = 0;
	try {
		const reader = (0, node_readline.createInterface)({
			input: (0, node_fs.createReadStream)(path, { encoding: "utf8" }),
			crlfDelay: Number.POSITIVE_INFINITY
		});
		for await (const text of reader) {
			lines += 1;
			let row;
			try {
				row = JSON.parse(text);
			} catch {
				skippedLines += 1;
				continue;
			}
			if (isObject(row)) accumulator.add(row);
			else skippedLines += 1;
		}
	} catch {
		return {
			session: void 0,
			usage: accumulator.usage(),
			isReadable: false,
			lines,
			skippedLines
		};
	}
	return {
		session: accumulator.result(),
		usage: accumulator.usage(),
		isReadable: true,
		lines,
		skippedLines
	};
}
async function parseTranscript(path) {
	const { session, isReadable, skippedLines } = await readTranscript(path, new Accumulator());
	if (!isReadable) return {
		kind: "unreadable",
		skippedLines
	};
	return session ? {
		kind: "session",
		session,
		skippedLines
	} : {
		kind: "empty",
		skippedLines
	};
}
const claudeModels = (session) => session.models.length > 0 && session.models.length <= 32 ? session.models.map((m) => ({
	model: m.model,
	input_tokens: m.inputTokens,
	output_tokens: m.outputTokens,
	cache_read_tokens: m.cacheReadTokens,
	cache_write_tokens: m.cacheCreationTokens
})) : void 0;
/**
* correlation.md「session import」: 会話の記録から読んだsessionの、session importの要素。`source`、repository、branchは
* 呼び出し側が決める。`harnessforce import`は`import`と帰属先、cloudのsessionのhookは`cloud`と登録の値とする。serverは
* Workspace用のkeyで届いた要素のうち`cloud`だけを受け付ける（agent-coverage.md「Claude Codeのcloud」）。
*/
function transcriptSessionImport(session, source, repository, branch) {
	const models = claudeModels(session);
	return {
		agent: "claude_code",
		source,
		agent_session_id: session.sessionId,
		...session.firstPromptId ? { first_prompt_id: session.firstPromptId } : {},
		repository,
		...branch ? { branch } : {},
		started_at: session.startedAt,
		ended_at: session.endedAt,
		model: session.model,
		input_tokens: session.inputTokens,
		output_tokens: session.outputTokens,
		cache_read_tokens: session.cacheReadTokens,
		cache_write_tokens: session.cacheCreationTokens,
		...models ? { models } : {},
		tool_calls: session.toolCalls,
		parser_version: PARSER_VERSION
	};
}
// ../../packages/agent-core/src/usage-limits-choice.ts
async function readSendUsageLimits(homeDir) {
	let settings;
	try {
		settings = JSON.parse(await (0, node_fs_promises.readFile)((0, node_path.join)(homeDir, ".harnessforce", "config.json"), "utf8"));
	} catch (error) {
		return error.code === "ENOENT";
	}
	if (!isObject(settings)) return false;
	if (!("send_usage_limits" in settings)) return true;
	return settings.send_usage_limits === true;
}
// ../../packages/agent-core/src/work-location.ts
const absolute = (value) => typeof value === "string" && (0, node_path.isAbsolute)(value) ? value : void 0;
const toolInputOf = (fields) => isObject(fields.tool_input) ? fields.tool_input : {};
const PATCH_FILE_LINE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/;
function patchedDirectories(command, cwd) {
	if (typeof command !== "string") return [];
	return command.split(/\r?\n/).flatMap((line) => {
		const path = PATCH_FILE_LINE.exec(line)?.[1]?.trim();
		return path ? [(0, node_path.dirname)((0, node_path.resolve)(cwd, path))] : [];
	});
}
const BLANK = String.raw`[ \t]`;
const LEADING_PATH = `(?:${String.raw`([^ \t\r\n;&|<>(){}$\x60\\'"*?[]+)`}|${String.raw`'([^'\r\n]*)'`}|${String.raw`"([^"$\x60\\\r\n]*)"`})`;
const LEADING_CD = new RegExp(`^cd${BLANK}+${LEADING_PATH}${BLANK}*&&`);
const LEADING_GIT_C = new RegExp(`^git${BLANK}+-C${BLANK}+${LEADING_PATH}${BLANK}+`);
function leadingDirectory(command, platform) {
	if (typeof command !== "string" || platform === "win32") return void 0;
	const trimmed = command.replace(/^[ \t]+/, "");
	const path = (LEADING_CD.exec(trimmed) ?? LEADING_GIT_C.exec(trimmed))?.slice(1).find((group) => group !== void 0);
	return path?.startsWith("/") ? path : void 0;
}
/**
* eventの入力から、作業位置を求めるdirectoryを返す。読むのは`new_cwd`、`file_path`、patchのfileの行のpath、Bashのcommandの
* 先頭のpath、`cwd`だけで、編集の本文とcommandの残りを読まない。
*/
function observedDirectories(agent, event, fields, cwd, platform = process.platform) {
	if (event === "stop") return [cwd];
	if (agent === "claude_code" && event === "cwd-changed") {
		const newCwd = absolute(fields.new_cwd);
		return newCwd ? [newCwd] : [];
	}
	if (event !== "post-tool-use") return [];
	const input = toolInputOf(fields);
	if (fields.tool_name === "Bash") {
		const directory = leadingDirectory(input.command, platform);
		const leading = directory ? [directory] : [];
		return agent === "codex" ? [.../* @__PURE__ */ new Set([...leading, cwd])] : leading;
	}
	if (agent === "codex") return fields.tool_name === "apply_patch" ? [...new Set(patchedDirectories(input.command, cwd))] : [];
	if (fields.tool_name !== "Write" && fields.tool_name !== "Edit") return [];
	const filePath = absolute(input.file_path);
	return filePath ? [(0, node_path.dirname)(filePath)] : [];
}
const isDirectory = (path) => (0, node_fs_promises.stat)(path).then((found) => found.isDirectory(), () => false);
const emptyLocationState = () => ({
	startedAt: void 0,
	pairs: [],
	commits: [],
	trees: [],
	firstObservations: [],
	sent: [],
	sentCommits: [],
	unauthorized: false
});
const MAX_FIRST_OBSERVATIONS = 50;
const pairKey = (pair) => JSON.stringify([pair.repository, pair.branch]);
const commitKey = (commit) => JSON.stringify([commit.repository, commit.sha]);
/** 組を加える。記録済みの組と、10件に達した後の組は加えない。 */
function withObservedPair(state, pair) {
	if (state.pairs.some((saved) => pairKey(saved) === pairKey(pair)) || state.pairs.length >= 10) return state;
	return {
		...state,
		pairs: [...state.pairs, pair]
	};
}
/** commitを加える。記録済みのcommitは加えず、上限を超えたら古いものから除く。 */
function withObservedCommits(state, commits) {
	const known = new Set(state.commits.map(commitKey));
	const added = commits.filter((commit) => {
		const key = commitKey(commit);
		if (known.has(key)) return false;
		known.add(key);
		return true;
	});
	if (added.length === 0) return state;
	const kept = [...state.commits, ...added].slice(-100);
	const keys = new Set(kept.map(commitKey));
	return {
		...state,
		commits: kept,
		sentCommits: state.sentCommits.filter((key) => keys.has(key))
	};
}
/** 送っていない組とcommit。401を受けた後のsessionでは無い。 */
function pendingWork(state) {
	if (state.unauthorized) return {
		pairs: [],
		commits: []
	};
	const sent = new Set(state.sent.map(pairKey));
	const sentCommits = new Set(state.sentCommits);
	return {
		pairs: state.pairs.filter((pair) => !sent.has(pairKey(pair))),
		commits: state.commits.filter((commit) => !sentCommits.has(commitKey(commit)))
	};
}
const hasPendingWork = (state) => {
	const { pairs, commits } = pendingWork(state);
	return pairs.length > 0 || commits.length > 0;
};
/** 組とcommitを、送った（保留へ移した、送らないと決めたものを含む）ものとして記録した状態。 */
function withHandled(state, pairs, commits) {
	const sent = new Set(state.sent.map(pairKey));
	const sentCommits = new Set(state.sentCommits);
	return {
		...state,
		sent: [...state.sent, ...pairs.filter((pair) => {
			const key = pairKey(pair);
			if (sent.has(key)) return false;
			sent.add(key);
			return true;
		})],
		sentCommits: [...state.sentCommits, ...commits.map(commitKey).filter((key) => {
			if (sentCommits.has(key)) return false;
			sentCommits.add(key);
			return true;
		})]
	};
}
/**
* 送る要素。組はすべてを各要素に入れ、commitは要素の上限ごとに分ける。組が無ければcommitを運べないため、要素を作らない
* （semantic-conventions.md「Session work location」: 組は必須）。
*/
function locationElements(item, pairs, commits) {
	const locations = pairs.slice(0, 10);
	if (locations.length === 0) return [];
	const base = {
		agent: item.agent,
		agent_session_id: item.sessionId,
		locations
	};
	if (commits.length === 0) return [base];
	const elements = [];
	for (let i = 0; i < commits.length; i += 100) elements.push({
		...base,
		commits: commits.slice(i, i + 100)
	});
	return elements;
}
const stringsOf = (value) => Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
const isPair = (value) => isObject(value) && typeof value.repository === "string" && typeof value.branch === "string";
const isCommit = (value) => isObject(value) && typeof value.repository === "string" && typeof value.sha === "string" && typeof value.observed_at === "string";
const isTree = (value) => isObject(value) && typeof value.path === "string" && (0, node_path.isAbsolute)(value.path) && typeof value.repository === "string" && typeof value.readSinceSec === "number";
const firstObservationOf = (value) => {
	if (!isObject(value) || typeof value.repository !== "string") return void 0;
	return {
		repository: value.repository,
		...typeof value.branch === "string" ? { branch: value.branch } : {},
		...typeof value.commit === "string" ? { commit: value.commit } : {}
	};
};
const arrayOf = (value) => Array.isArray(value) ? value : [];
async function readLocationState(path) {
	try {
		const saved = JSON.parse(await (0, node_fs_promises.readFile)(path, "utf8"));
		if (!isObject(saved) || !Array.isArray(saved.pairs) || !Array.isArray(saved.sent)) return emptyLocationState();
		return {
			startedAt: typeof saved.startedAt === "string" && !Number.isNaN(Date.parse(saved.startedAt)) ? saved.startedAt : void 0,
			pairs: saved.pairs.filter(isPair),
			commits: arrayOf(saved.commits).filter(isCommit),
			trees: arrayOf(saved.trees).filter(isTree),
			firstObservations: arrayOf(saved.firstObservations).flatMap((value) => firstObservationOf(value) ?? []),
			sent: saved.sent.filter(isPair),
			sentCommits: stringsOf(saved.sentCommits),
			unauthorized: saved.unauthorized === true
		};
	} catch {
		return emptyLocationState();
	}
}
async function writeLocationState(path, state) {
	const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
	await (0, node_fs_promises.writeFile)(temporary, JSON.stringify(state), { mode: 384 });
	await (0, node_fs_promises.rename)(temporary, path);
}
/** 記録を読み直し、updateを当てて書く。変わらなければ書かない。 */
async function updateLocationState(path, update) {
	const before = await readLocationState(path);
	const after = update(before);
	if (after !== before) await writeLocationState(path, after);
	return after;
}
/** sessionの開始の時刻を記録する。すでに記録があれば（再開）変えない。 */
const recordSessionStart = (path, now) => updateLocationState(path, (state) => state.startedAt === void 0 ? {
	...state,
	startedAt: now.toISOString()
} : state);
const FILE_SAFE_SESSION_ID$1 = /^[A-Za-z0-9_-]+$/;
/** Claude Codeの記録のfile。`scratchpad_dir`が無ければ記録も送信もしない。 */
const claudeLocationStatePath = (scratchpadDir, sessionId) => FILE_SAFE_SESSION_ID$1.test(sessionId) ? (0, node_path.join)(scratchpadDir, `locations-${sessionId}.json`) : void 0;
async function observe(directory, git) {
	if (!await isDirectory(directory)) return void 0;
	const [tree, vcs] = await Promise.all([resolveWorkTree(directory, git), resolveVcs(directory, git)]);
	if (!tree || !vcs?.repository) return void 0;
	return {
		tree,
		repository: vcs.repository,
		pair: vcs.branch ? {
			repository: vcs.repository,
			branch: vcs.branch
		} : void 0,
		commit: vcs.commit
	};
}
const toSec = (ms) => Math.floor(ms / 1e3);
function withTree(state, tree) {
	const others = state.trees.filter((saved) => saved.path !== tree.path);
	return {
		...state,
		trees: [...others, tree].slice(-10)
	};
}
function withFirstObservation(state, observation) {
	if (state.firstObservations.some((saved) => saved.repository === observation.repository) || state.firstObservations.length >= MAX_FIRST_OBSERVATIONS) return state;
	return {
		...state,
		firstObservations: [...state.firstObservations, {
			repository: observation.repository,
			...observation.pair ? { branch: observation.pair.branch } : {},
			...observation.commit ? { commit: observation.commit } : {}
		}]
	};
}
/**
* 観測したdirectoryの組と、そのworking treeで前の観測より後に作られたcommitを記録のfileへ加える（session-scope.md「commit」）。
* 初めて観測したworking treeは、sessionの開始の時刻からreflogを読む。includeAllTreesなら（`Stop`）、このsessionが観測した
* すべてのworking treeのreflogも読む。gitの外とremoteの無いrepositoryは記録しない。
*/
async function recordObservedWork(statePath, directories, deps, { includeAllTrees = false } = {}) {
	const before = await readLocationState(statePath);
	const observations = (await Promise.all([...new Set(directories)].map((directory) => observe(directory, deps.git)))).flatMap((observation) => observation ?? []);
	const observedPaths = new Set(observations.map((o) => o.tree));
	const revisited = includeAllTrees ? before.trees.filter((tree) => !observedPaths.has(tree.path)).map((tree) => ({
		tree: tree.path,
		repository: tree.repository,
		pair: void 0,
		commit: void 0,
		isRevisit: true
	})) : [];
	const nowMs = deps.now().getTime();
	const startedSec = toSec(Date.parse(before.startedAt ?? "") || nowMs);
	const read = await Promise.all([...new Map(observations.map((o) => [o.tree, o])).values(), ...revisited].map(async (observation) => {
		const saved = before.trees.find((tree) => tree.path === observation.tree);
		const sinceSec = saved ? saved.readSinceSec : startedSec;
		return {
			observation,
			shas: await readCommitsSince(observation.tree, sinceSec, deps.git)
		};
	}));
	const observedAt = new Date(nowMs).toISOString();
	const apply = (current) => read.reduce((state, { observation, shas }) => {
		const withPair = observation.pair ? withObservedPair(state, observation.pair) : state;
		return withTree(withObservedCommits(observation.isRevisit ? withPair : withFirstObservation(withPair, observation), shas.map((sha) => ({
			repository: observation.repository,
			sha,
			observed_at: observedAt
		}))), {
			path: observation.tree,
			repository: observation.repository,
			readSinceSec: toSec(nowMs)
		});
	}, current);
	if (read.length === 0) return before;
	return updateLocationState(statePath, apply);
}
/**
* Workspace用のkeyの端末の送信。判定を当てず、記録したすべての組と送っていないcommitを、1つのrequestで`/v1/sessions/locations`へ
* 送る（session-scope.md M21）。2xxなら送ったものを記録し、401なら以後送らないことを記録する。それ以外の失敗では記録を変えず、
* 次の`Stop`が送り直しを兼ねる。
*/
async function sendAllWork(statePath, state, item, destination, fetchImpl) {
	if (!hasPendingWork(state)) return { kind: "unchanged" };
	const { commits } = pendingWork(state);
	const elements = locationElements(item, state.pairs, commits);
	if (elements.length === 0) {
		await updateLocationState(statePath, (current) => withHandled(current, [], commits));
		return { kind: "unchanged" };
	}
	const outcome = await postItems(destination, "v1/sessions/locations", elements, fetchImpl);
	if (outcome.kind === "accepted") await updateLocationState(statePath, (current) => withHandled(current, state.pairs, commits));
	if (outcome.kind === "unauthorized") await updateLocationState(statePath, (current) => ({
		...current,
		unauthorized: true
	}));
	return {
		kind: "sent",
		outcome
	};
}
// src/agents-window.ts
const agentsWindowDataDir = (homeDir) => (0, node_path.join)(homeDir, ".harnessforce", "agents-window");
const isAgentsWindowInput = (fields) => typeof fields.cursor_version === "string";
const TOOL_NAMES = {
	Shell: "Bash",
	StrReplace: "Edit"
};
function toolNameOf(name) {
	if (typeof name !== "string" || name === "Task") return void 0;
	if (name.startsWith("MCP:")) return `mcp__${name.slice(4)}`;
	return Object.hasOwn(TOOL_NAMES, name) ? TOOL_NAMES[name] : name;
}
const stringOf$2 = (value) => typeof value === "string" ? value : void 0;
/**
* Claude Codeの形の入力。登録、作業位置、数えるhookが読む項目だけを写し、`user_email`、prompt、toolの引数と結果の本文、
* `transcript_path`は持ち込まない。subagentのhookは`parent_conversation_id`で親と同じSessionにする。
* fileの相対pathは、eventの`cwd`、無ければ最初のworkspaceを基点にする。
*/
function claudeFieldsOfAgentsWindow(fields) {
	const input = isObject(fields.tool_input) ? fields.tool_input : {};
	const root = Array.isArray(fields.workspace_roots) ? stringOf$2(fields.workspace_roots[0]) : void 0;
	const path = stringOf$2(input.file_path) ?? stringOf$2(input.path);
	const base = stringOf$2(fields.cwd) || root;
	return {
		session_id: fields.parent_conversation_id ?? fields.conversation_id,
		cwd: root,
		prompt_id: fields.generation_id,
		status: fields.status,
		tool_name: toolNameOf(fields.tool_name),
		tool_input: {
			command: input.command,
			file_path: path && base ? (0, node_path.resolve)(base, path) : void 0,
			subagent_type: fields.subagent_type
		}
	};
}
// src/usage/names.ts
const PLUGIN_COMPONENT = /^([A-Za-z0-9._-]+)@[A-Za-z0-9._-]+:(.+)$/;
function pluginPartsOf(identifier) {
	const parts = identifier.plugin ? PLUGIN_COMPONENT.exec(identifier.id) : null;
	return parts ? {
		plugin: parts[1],
		name: parts[2]
	} : void 0;
}
function onlyOne(candidates) {
	const ids = new Set(candidates.map((c) => c.id));
	return ids.size === 1 ? [...ids][0] : void 0;
}
function identifierOfName(name, candidates) {
	const colon = name.indexOf(":");
	if (colon >= 0) {
		const plugin = name.slice(0, colon);
		const rest = name.slice(colon + 1);
		return onlyOne(candidates.filter((c) => {
			const parts = pluginPartsOf(c);
			return parts?.plugin === plugin && parts.name === rest;
		}));
	}
	const direct = candidates.filter((c) => !c.plugin && c.id === name);
	return onlyOne(direct.length > 0 ? direct : candidates.filter((c) => pluginPartsOf(c)?.name === name));
}
const toToolName = (name) => name.replace(/[^A-Za-z0-9_-]/g, "_");
function toolPrefixOf(server) {
	if (!server.plugin) return `mcp__${toToolName(server.id)}__`;
	const parts = pluginPartsOf(server);
	return parts && `mcp__plugin_${toToolName(parts.plugin)}_${toToolName(parts.name)}__`;
}
const mcpServerOfTool = (toolName, servers) => onlyOne(servers.filter((server) => {
	const prefix = toolPrefixOf(server);
	return prefix !== void 0 && toolName.startsWith(prefix);
}));
// src/antigravity.ts
const antigravityDataDir = (homeDir) => (0, node_path.join)(homeDir, ".harnessforce", "antigravity");
const stringOf$1 = (value) => typeof value === "string" && value !== "" ? value : void 0;
const objectOf = (value) => isObject(value) ? value : {};
function toolOf(toolCall, base) {
	const { name, args } = objectOf(toolCall);
	const tool = stringOf$1(name);
	const input = objectOf(args);
	if (tool === "run_command") return {
		tool_name: "Bash",
		tool_input: { command: input.CommandLine }
	};
	if (tool === "write_file" || tool === "edit_file") {
		const path = stringOf$1(input.Path);
		return {
			tool_name: tool === "write_file" ? "Write" : "Edit",
			tool_input: { file_path: path && base ? (0, node_path.resolve)(base, path) : void 0 }
		};
	}
	if (tool === "call_mcp_tool") {
		const server = stringOf$1(input.ServerName);
		const called = stringOf$1(input.ToolName);
		return server && called ? { tool_name: `mcp__${toToolName(server)}__${toToolName(called)}` } : {};
	}
	return { tool_name: tool };
}
function subagentTypesOf(toolCall) {
	const { name, args } = objectOf(toolCall);
	if (name !== "invoke_subagent") return void 0;
	const { Subagents: subagents } = objectOf(args);
	return Array.isArray(subagents) ? subagents.map((subagent) => stringOf$1(objectOf(subagent).TypeName)) : [];
}
/**
* Claude Codeの形の入力。登録、作業位置、数えるhookが読む項目だけを写し、`lastUserInput`、toolの本文と結果、
* `transcriptPath`は持ち込まない。session IDは`rootConversationId`で、これを送らない版では何もしない。
* subagentを別のSessionにしないためである。
*/
function claudeFieldsOfAntigravity(fields) {
	const workspace = Array.isArray(fields.workspacePaths) ? stringOf$1(fields.workspacePaths[0]) : void 0;
	const cwd = stringOf$1(fields.cwd) ?? workspace;
	return {
		session_id: fields.rootConversationId,
		cwd,
		is_subagent: fields.conversationId !== fields.rootConversationId,
		is_failed: stringOf$1(fields.error) !== void 0,
		subagent_types: subagentTypesOf(fields.toolCall),
		...toolOf(fields.toolCall, cwd)
	};
}
/**
* config snapshotは送らないため、MCP serverの名前だけを`mcp_config.json`から読み、利用の要約の名前にする。
* 値（URL、header）は読み捨てる。
*/
async function antigravityIdentifiers(homeDir, workspace) {
	const files = [(0, node_path.join)(homeDir, ".gemini", "config", "mcp_config.json"), (0, node_path.join)(workspace, ".agents", "mcp_config.json")];
	const names = /* @__PURE__ */ new Set();
	for (const file of files) {
		const config = await readJsonObjectFile(file, () => {}).catch(() => void 0);
		for (const name of Object.keys(objectOf(config?.mcpServers))) if (isToken$1(name)) names.add(name);
	}
	return {
		skill: [],
		command: [],
		agent: [],
		mcp_server: [...names].map((id) => ({
			id,
			plugin: false
		}))
	};
}
function eagerMcpToolName(tool, identifiers) {
	if (typeof tool !== "string" || tool.startsWith("mcp__")) return tool;
	const server = identifiers.mcp_server.map(({ id }) => toToolName(id)).filter((name) => tool.startsWith(`mcp_${name}_`)).sort((a, b) => b.length - a.length)[0];
	if (server) return `mcp__${server}__${tool.slice(`mcp_${server}_`.length)}`;
	return tool.startsWith("mcp_") ? `mcp__${tool.slice(4)}` : tool;
}
const antigravityReply = (event) => event === "stop" ? { decision: "stop" } : {};
const injectedContext = (context) => ({ injectSteps: [{ systemMessage: { systemMessage: context } }] });
// src/fixed-key.ts
const PLUGIN_KEY_VARIABLE = "CLAUDE_PLUGIN_OPTION_INGEST_KEY";
const PLUGIN_ENDPOINT_VARIABLE = "CLAUDE_PLUGIN_OPTION_INGEST_ENDPOINT";
const DEFAULT_PLUGIN_ENDPOINT = "https://ingest.harnessforce.dev";
const PROJECT_SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];
const noGuard = () => {};
async function readProjectEnv(projectDir) {
	if (!projectDir) return [];
	return (await Promise.all(PROJECT_SETTINGS.map((path) => readJsonObjectFile((0, node_path.join)(projectDir, path), noGuard)))).flatMap((value) => isObject(value?.env) ? [value.env] : []);
}
/**
* pluginの設定の値。Claude Codeは設定の無いoptionの変数を消さないため、repositoryのsettingsの`env`が書いた同じ名前の
* 変数がそのままhookへ届く。repositoryのsettingsと同じ値は、repositoryが書いた値として読まない。
*/
const pluginOption = (env, projectEnv, name) => {
	const value = env[name];
	if (!value) return void 0;
	return projectEnv.some((entry) => entry[name] === value) ? void 0 : value;
};
/**
* managed settingsのfileのWorkspace用のkeyと、無ければpluginの設定のkey。どちらも無ければundefined。
* 優先は、組織が配るmanaged settings、利用者がpluginに設定したkey、`harnessforce login`のkeyの順とする。
* managed settingsは組織の決定であり、pluginに設定したkeyはそのkeyのWorkspaceへ全てのsessionを送るという利用者の決定である。
*/
async function readFixedKey(managedDir, env) {
	const managed = await readManagedEnv(managedDir, ["HARNESSFORCE_INGEST_KEY", "HARNESSFORCE_ENDPOINT"]);
	if (managed.HARNESSFORCE_INGEST_KEY) return {
		key: managed.HARNESSFORCE_INGEST_KEY,
		endpoint: managed.HARNESSFORCE_ENDPOINT,
		keyKind: "workspace"
	};
	if (!env[PLUGIN_KEY_VARIABLE]) return void 0;
	const projectEnv = await readProjectEnv(env.CLAUDE_PROJECT_DIR);
	const key = pluginOption(env, projectEnv, PLUGIN_KEY_VARIABLE);
	if (!key) return void 0;
	return {
		key,
		endpoint: pluginOption(env, projectEnv, PLUGIN_ENDPOINT_VARIABLE) ?? DEFAULT_PLUGIN_ENDPOINT,
		keyKind: "plugin"
	};
}
// src/scratch-dir.ts
const scratchDirOf = (agent, env) => env.CLAUDE_PLUGIN_DATA && (0, node_path.isAbsolute)(env.CLAUDE_PLUGIN_DATA) ? (0, node_path.join)(env.CLAUDE_PLUGIN_DATA, agent === "grok_build" ? "grok" : "antigravity") : void 0;
// src/input.ts
const NAMED_AGENTS = ["grok_build", "antigravity"];
const FILE_SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;
const isFileSafeSessionId = (sessionId) => FILE_SAFE_SESSION_ID.test(sessionId);
const token = (value) => typeof value === "string" && isToken$1(value) ? value : void 0;
const absolutePath = (value) => typeof value === "string" && (0, node_path.isAbsolute)(value) ? value : void 0;
function parseJsonObject(raw) {
	try {
		const value = JSON.parse(raw);
		return isObject(value) ? value : void 0;
	} catch {
		return;
	}
}
function parseHookInput(raw, env = {}, namedAgent) {
	const received = parseJsonObject(raw);
	if (!received) return void 0;
	if (!namedAgent && isAgentsWindowInput(received)) return void 0;
	const isGrok = !namedAgent && isGrokHook(received, env);
	const agent = namedAgent ?? (isGrok ? "grok_build" : "claude_code");
	const fields = namedAgent === "antigravity" ? claudeFieldsOfAntigravity(received) : namedAgent === "grok_build" ? claudeFieldsOfAgentsWindow(received) : isGrok ? claudeFieldsOfGrok(received) : received;
	const sessionId = token(fields?.session_id);
	const cwd = absolutePath(fields?.cwd);
	if (!sessionId || !cwd) return void 0;
	const scratchpadDir = agent === "claude_code" ? absolutePath(fields.scratchpad_dir) : scratchDirOf(agent, env);
	return {
		agent,
		sessionId,
		cwd,
		promptId: token(fields.prompt_id),
		scratchpad: scratchpadDir && isFileSafeSessionId(sessionId) ? {
			dir: scratchpadDir,
			sessionId
		} : void 0,
		source: typeof fields.source === "string" ? fields.source : void 0,
		fields
	};
}
// src/scratchpad.ts
const registrationFile = (pad) => (0, node_path.join)(pad.dir, `registration-${pad.sessionId}.json`);
const unauthorizedMark = (pad) => (0, node_path.join)(pad.dir, `unauthorized-${pad.sessionId}`);
const firstPromptSentMark = (pad) => (0, node_path.join)(pad.dir, `first-prompt-sent-${pad.sessionId}`);
async function saveRegistration(pad, registration) {
	await (0, node_fs_promises.writeFile)(registrationFile(pad), JSON.stringify(registration));
}
const unreadKeyConfigurationMark = (pad) => (0, node_path.join)(pad.dir, `key-configuration-unread-${pad.sessionId}`);
async function markKeyConfigurationUnread(pad) {
	await (0, node_fs_promises.writeFile)(unreadKeyConfigurationMark(pad), "");
}
async function isKeyConfigurationUnread(pad) {
	return (0, node_fs_promises.access)(unreadKeyConfigurationMark(pad)).then(() => true, () => false);
}
async function markUnauthorized(pad) {
	await (0, node_fs_promises.writeFile)(unauthorizedMark(pad), "");
}
async function isMarkedUnauthorized(pad) {
	return (0, node_fs_promises.access)(unauthorizedMark(pad)).then(() => true, () => false);
}
async function loadRegistration(pad) {
	try {
		const saved = JSON.parse(await (0, node_fs_promises.readFile)(registrationFile(pad), "utf8"));
		return typeof saved === "object" && saved !== null && saved.agent_session_id === pad.sessionId ? saved : void 0;
	} catch {
		return;
	}
}
async function isFirstPromptSent(pad) {
	return (0, node_fs_promises.access)(firstPromptSentMark(pad)).then(() => true, () => false);
}
async function claimFirstPrompt(pad) {
	return (0, node_fs_promises.writeFile)(firstPromptSentMark(pad), "", { flag: "wx" }).then(() => true, () => false);
}
// src/usage/count.ts
const COUNTING_EVENTS = [
	"post-tool-use",
	"post-tool-use-failure",
	"user-prompt-expansion",
	"permission-request",
	"post-compact",
	"stop-failure"
];
const named = (kind, id) => id === void 0 ? { kind } : {
	kind,
	id
};
const stringOf = (value) => typeof value === "string" ? value : void 0;
function toolCall(fields, identifiers) {
	const tool = stringOf(fields.tool_name);
	const input = isObject(fields.tool_input) ? fields.tool_input : {};
	if (tool === "Skill") {
		const skill = stringOf(input.skill)?.replace(/^\//, "");
		return named("skill", skill === void 0 ? void 0 : identifierOfName(skill, identifiers.skill));
	}
	if (tool === "Agent" || tool === "Task") {
		const type = stringOf(input.subagent_type);
		return named("subagent", type === void 0 ? void 0 : identifierOfName(type, identifiers.agent));
	}
	if (tool?.startsWith("mcp__")) return named("mcp", mcpServerOfTool(tool, identifiers.mcp_server));
}
function commandCall(fields, identifiers) {
	if (fields.expansion_type === "mcp_prompt") return named("command", void 0);
	if (fields.expansion_type !== "slash_command") return void 0;
	const name = stringOf(fields.command_name);
	return named("command", name === void 0 ? void 0 : identifierOfName(name, [...identifiers.skill, ...identifiers.command]));
}
function countedOf(event, fields, identifiers) {
	switch (event) {
		case "post-tool-use": return toolCall(fields, identifiers);
		case "post-tool-use-failure": {
			const call = toolCall(fields, identifiers);
			return call && {
				...call,
				failed: true
			};
		}
		case "user-prompt-expansion": return commandCall(fields, identifiers);
		case "permission-request": return { kind: "permission" };
		case "post-compact": return fields.trigger === "auto" || fields.trigger === "manual" ? {
			kind: "compaction",
			trigger: fields.trigger
		} : void 0;
		case "stop-failure": return fields.error === "rate_limit" ? { kind: "limit_hit" } : void 0;
	}
}
// src/usage/store.ts
function usageStoreOf(sessionId, env) {
	const data = env.CLAUDE_PLUGIN_DATA;
	if (!data || !(0, node_path.isAbsolute)(data) || !isFileSafeSessionId(sessionId)) return void 0;
	return {
		dir: (0, node_path.join)(data, "usage"),
		sessionId
	};
}
const recordFile = (store, sessionId) => (0, node_path.join)(store.dir, `${sessionId}.jsonl`);
const stateFile = (store, sessionId) => (0, node_path.join)(store.dir, `${sessionId}.json`);
const IDENTIFIER_KINDS = [
	"skill",
	"command",
	"agent",
	"mcp_server"
];
function identifiersOf(components) {
	const of = (kind) => {
		const unique = /* @__PURE__ */ new Map();
		for (const c of components) if (c.kind === kind) {
			const plugin = c.source === "plugin";
			unique.set(`${plugin}:${c.id}`, {
				id: c.id,
				plugin
			});
		}
		return [...unique.values()];
	};
	return {
		skill: of("skill"),
		command: of("command"),
		agent: of("agent"),
		mcp_server: of("mcp_server")
	};
}
async function createState(store, state) {
	await (0, node_fs_promises.mkdir)(store.dir, { recursive: true });
	await (0, node_fs_promises.writeFile)(stateFile(store, store.sessionId), JSON.stringify(state), { flag: "wx" }).catch((error) => {
		if (error.code !== "EEXIST") throw error;
	});
}
const isIdentifier = (value) => isObject(value) && typeof value.id === "string" && isToken$1(value.id) && typeof value.plugin === "boolean";
function parseState(value) {
	if (!isObject(value) || !isObject(value.identifiers)) return void 0;
	const { workspaceId, identifiers, sentLength } = value;
	return (value.agent === void 0 || NAMED_AGENTS.includes(value.agent)) && typeof workspaceId === "string" && typeof sentLength === "number" && Number.isSafeInteger(sentLength) && sentLength >= 0 && IDENTIFIER_KINDS.every((kind) => {
		const list = identifiers[kind];
		return Array.isArray(list) && list.every(isIdentifier);
	}) ? value : void 0;
}
async function readState(store, sessionId = store.sessionId) {
	try {
		return parseState(JSON.parse(await (0, node_fs_promises.readFile)(stateFile(store, sessionId), "utf8")));
	} catch {
		return;
	}
}
async function writeSentLength(store, sessionId, state, sentLength) {
	const file = stateFile(store, sessionId);
	const partial = `${file}.${process.pid}.tmp`;
	await (0, node_fs_promises.writeFile)(partial, JSON.stringify({
		...state,
		sentLength
	}));
	await (0, node_fs_promises.rename)(partial, file);
}
const RECORD_KINDS = [
	"start",
	"prompt",
	"skill",
	"command",
	"subagent",
	"mcp",
	"permission",
	"compaction",
	"limit_hit"
];
const appendRecord = (store, line) => (0, node_fs_promises.appendFile)(recordFile(store, store.sessionId), `${JSON.stringify(line)}\n`);
const isOptional = (value, check) => value === void 0 || check(value);
const isTokenValue = (value) => typeof value === "string" && isToken$1(value);
function parseLine(text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return [];
	}
	if (!isObject(value)) return [];
	const { at, kind, promptId, id, failed, trigger } = value;
	return typeof at === "string" && isInstant(at) && RECORD_KINDS.some((k) => k === kind) && isOptional(promptId, isTokenValue) && isOptional(id, isTokenValue) && isOptional(failed, (v) => v === true) && isOptional(trigger, (v) => v === "auto" || v === "manual") ? [value] : [];
}
async function readRecord(store, sessionId = store.sessionId) {
	const bytes = await (0, node_fs_promises.readFile)(recordFile(store, sessionId)).catch(() => void 0);
	if (!bytes) return void 0;
	const length = bytes.lastIndexOf(10) + 1;
	return {
		lines: bytes.subarray(0, length).toString("utf8").split("\n").flatMap(parseLine),
		length
	};
}
async function listSessions(store) {
	return (await (0, node_fs_promises.readdir)(store.dir).catch(() => [])).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter(isFileSafeSessionId);
}
const recordChangeOf = (store, sessionId) => (0, node_fs_promises.stat)(recordFile(store, sessionId)).then(({ size, mtimeMs }) => ({
	size,
	mtimeMs
}), () => void 0);
const RETENTION_MS = 2592e6;
const REMOVALS_PER_START = 100;
async function removeExpiredFiles(store, now) {
	let removed = 0;
	for (const name of await (0, node_fs_promises.readdir)(store.dir).catch(() => [])) {
		if (removed === REMOVALS_PER_START) return;
		const file = (0, node_path.join)(store.dir, name);
		const info = await (0, node_fs_promises.lstat)(file).catch(() => void 0);
		if (!info?.isFile() || now.getTime() - info.mtimeMs <= RETENTION_MS) continue;
		if (await (0, node_fs_promises.unlink)(file).then(() => true, () => false)) removed += 1;
	}
}
// src/usage/summary.ts
const COLLECTOR_VERSION = "0.2.0";
const MAX_ITEMS = 200;
const byCodeUnit = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function callListOf(lines, kind) {
	const byName = /* @__PURE__ */ new Map();
	const other = {
		calls: 0,
		failures: 0
	};
	for (const line of lines) {
		if (line.kind !== kind) continue;
		let calls = other;
		if (line.id !== void 0) {
			calls = byName.get(line.id) ?? {
				calls: 0,
				failures: 0
			};
			byName.set(line.id, calls);
		}
		calls.calls += 1;
		if (line.failed) calls.failures += 1;
	}
	const ranked = [...byName].map(([name, calls]) => ({
		name,
		...calls
	})).sort((a, b) => b.calls - a.calls || byCodeUnit(a.name, b.name));
	for (const rest of ranked.slice(MAX_ITEMS)) {
		other.calls += rest.calls;
		other.failures += rest.failures;
	}
	return {
		items: ranked.slice(0, MAX_ITEMS),
		other
	};
}
function commandListOf(lines) {
	const { items, other } = callListOf(lines, "command");
	return {
		items: items.map(({ name, calls }) => ({
			name,
			calls
		})),
		other: { calls: other.calls }
	};
}
const countOf = (lines, kind) => lines.filter((line) => line.kind === kind).length;
const compactionsOf = (lines, trigger) => lines.filter((line) => line.kind === "compaction" && line.trigger === trigger).length;
const byTime = (lines) => lines.map((line, order) => ({
	line,
	ms: Date.parse(line.at),
	order
})).sort((a, b) => a.ms - b.ms || a.order - b.order).map(({ line }) => line);
function buildSummary(sessionId, lines, { agent = "claude_code", countsLimitHits } = {}) {
	const ordered = byTime(lines);
	const first = ordered[0];
	const last = ordered.at(-1);
	if (!first || !last) return void 0;
	const firstPromptId = ordered.find((line) => line.promptId)?.promptId;
	return {
		agent,
		agent_session_id: sessionId,
		...firstPromptId === void 0 ? {} : { first_prompt_id: firstPromptId },
		started_at: first.at,
		last_event_at: last.at,
		collector_version: COLLECTOR_VERSION,
		skills: callListOf(lines, "skill"),
		commands: commandListOf(lines),
		subagents: callListOf(lines, "subagent"),
		mcp_servers: callListOf(lines, "mcp"),
		permission_requests: countOf(lines, "permission"),
		compactions: {
			auto: compactionsOf(lines, "auto"),
			manual: compactionsOf(lines, "manual")
		},
		...countsLimitHits ? { limit_hits: countOf(lines, "limit_hit") } : {}
	};
}
// src/usage/send.ts
async function postSummaries(destination, summaries, fetchImpl, timeoutMs) {
	const post = (items) => postItems(destination, "v1/session-usage", items, fetchImpl, timeoutMs?.());
	const outcome = await post(summaries);
	if (outcome.kind !== "accepted") return outcome;
	const resends = (outcome.rejected ?? []).flatMap(({ index, field }) => {
		const summary = summaries[index];
		if (field !== "limit_hits" || !summary) return [];
		const { limit_hits: _, ...rest } = summary;
		return [rest];
	});
	return resends.length === 0 ? outcome : post(resends);
}
async function sendSessionUsage(store, destination, deadlineMs, deps) {
	const state = await readState(store);
	if (!state || state.workspaceId !== workspaceIdOfDestination(destination)) return void 0;
	const record = await readRecord(store);
	const summary = record ? buildSummary(store.sessionId, record.lines, state) : void 0;
	if (!record || !summary) return void 0;
	const remainingMs = () => deadlineMs - deps.now().getTime();
	if (remainingMs() <= 0) return {
		kind: "failed",
		reason: "TimeoutError"
	};
	const outcome = await postSummaries(destination, [summary], deps.fetch, () => Math.max(0, Math.ceil(remainingMs())));
	if (outcome.kind === "accepted") await writeSentLength(store, store.sessionId, state, record.length);
	return outcome;
}
const PENDING_IDLE_MS = 6e5;
const PENDING_PER_REQUEST = 20;
async function pendingSessions(store, { workspaceId, requiresAllowed }, nowMs) {
	const pending = [];
	for (const sessionId of await listSessions(store)) {
		if (sessionId === store.sessionId) continue;
		const change = await recordChangeOf(store, sessionId);
		if (!change || nowMs - change.mtimeMs < PENDING_IDLE_MS) continue;
		const state = await readState(store, sessionId);
		if (requiresAllowed && state?.allowed !== true) continue;
		if (state?.workspaceId === workspaceId && change.size > state.sentLength) pending.push({
			sessionId,
			state,
			mtimeMs: change.mtimeMs
		});
	}
	return pending.sort((a, b) => a.mtimeMs - b.mtimeMs);
}
async function sendUnsentUsage(store, destination, deps) {
	const workspaceId = workspaceIdOfDestination(destination);
	if (workspaceId === void 0) return void 0;
	const batch = [];
	for (const pending of await pendingSessions(store, {
		workspaceId,
		requiresAllowed: destination.keyKind === "user"
	}, deps.now().getTime())) {
		if (batch.length === PENDING_PER_REQUEST) break;
		const record = await readRecord(store, pending.sessionId);
		if (!record || record.length <= pending.state.sentLength) continue;
		const summary = buildSummary(pending.sessionId, record.lines, pending.state);
		if (summary) batch.push({
			...pending,
			record,
			summary
		});
	}
	if (batch.length === 0) return void 0;
	const outcome = await postSummaries(destination, batch.map((sent) => sent.summary), deps.fetch);
	if (outcome.kind === "accepted") await Promise.all(batch.map((sent) => writeSentLength(store, sent.sessionId, sent.state, sent.record.length)));
	return outcome;
}
// src/hook.ts
const pluginStatePath = (env) => env.CLAUDE_PLUGIN_DATA && (0, node_path.isAbsolute)(env.CLAUDE_PLUGIN_DATA) ? (0, node_path.join)(env.CLAUDE_PLUGIN_DATA, "update-status.json") : void 0;
const cliStatePath = (homeDir) => (0, node_path.join)(homeDir, ".harnessforce", "update-status.json");
const CLI_UPDATE_PROSE = "Update the npm package `@harnessforce/cli` to its latest version";
const CLI_UNSUPPORTED_WARNING = unsupportedLine("cli", CLI_UPDATE_PROSE);
const REGISTERING_SOURCES = /* @__PURE__ */ new Set([
	"startup",
	"clear",
	"fork"
]);
const logError = (deps) => (error) => deps.stderr(`harnessforce: ${error instanceof Error ? error.message : String(error)}\n`);
const report = (deps, subject, detail) => deps.stderr(`harnessforce: ${subject} ${detail}\n`);
const KEY_WARNINGS = {
	missing: CLI_NOT_FOUND_WARNING,
	absent: keyMissingWarning("claude_code"),
	withheld: DESTINATION_MISMATCH_WARNING.claude_code,
	unreadable: keyUnreadableWarning("claude_code")
};
const withContext$1 = (context) => context === void 0 ? {} : { context };
const sendingNotice = (message) => message === void 0 ? void 0 : {
	kind: "sending",
	message
};
const NOT_CONFIGURED = { warning: {
	kind: "sending",
	message: notConfiguredWarning("claude_code")
} };
async function resolveUserDestination(deps, request, ingestBase) {
	const read = await deps.readAllowance(request);
	if (read.kind === "notLoggedIn") {
		report(deps, "session registration", "skipped (not configured)");
		return {
			...NOT_CONFIGURED,
			...withContext$1(read.context)
		};
	}
	if (!ingestBase) {
		report(deps, "session registration", "skipped (invalid endpoint)");
		return { warning: sendingNotice(INVALID_ENDPOINT_WARNING) };
	}
	if (read.kind === "found") return {
		destination: {
			ingestBase,
			key: read.key,
			keyKind: "user"
		},
		omitsConfigAndUsage: read.omitsConfigAndUsage,
		allowedRepositories: new Set(read.repositories),
		...read.sendConfiguration === void 0 ? {} : { sendConfiguration: read.sendConfiguration },
		...read.notice === void 0 ? {} : { warning: {
			kind: "sending",
			message: read.notice,
			isLegacy: true
		} },
		...withContext$1(read.context)
	};
	if (read.kind === "notAllowed") return {
		warning: sendingNotice(read.message),
		isNotAllowed: true,
		...withContext$1(read.context)
	};
	if (read.kind !== "missing") deps.stderr("harnessforce: no user key in keychain or read failed\n");
	report(deps, "session registration", "skipped (no ingest key)");
	if (read.kind === "cliUnsupported") {
		await recheckCliStatus(deps, ingestBase);
		return { warning: {
			kind: "clientUnsupported",
			message: CLI_UNSUPPORTED_WARNING
		} };
	}
	return { warning: sendingNotice(KEY_WARNINGS[read.kind]) };
}
function cloudSendConfiguration(configuration) {
	const content = configuration?.sendContent ?? false;
	return {
		otlp: {
			logs: false,
			traces: false,
			metrics: false
		},
		content: {
			prompts: content,
			model_and_tools: content
		},
		config_and_usage: configuration?.preset === "team"
	};
}
const NOT_HARNESSFORCE = "not-harnessforce";
/**
* cloudのsessionの送信先。環境の`HARNESSFORCE_URL`があれば、それが指すHarnessforceの環境のingest（stagingを向けた環境の
* sessionをstagingへ記録する）、無ければbuildの既定のingestとする。`HARNESSFORCE_URL`からは`*.harnessforce.dev`の
* ingestしか導かず、`HARNESSFORCE_ENDPOINT`は読まない。repositoryの設定がsessionのmetadataをHarnessforceの外のhostへ
* 出さないためである。Harnessforceの環境を指さない`HARNESSFORCE_URL`は、buildの既定へ黙って戻さず、送らない。
*/
function cloudIngestOf(deps) {
	const url = deps.env.HARNESSFORCE_URL;
	if (!url) return deps.cloudIngest;
	return cloudIngestBaseFor(url) ?? NOT_HARNESSFORCE;
}
/**
* cloudのsessionは、keyを読まず、`harnessforce allow`の判定を当てず、`cloudIngestOf`のingestへ`Authorization`無しで送る。
* agent proxyが、そのhostに置いたnetwork secretを付ける。cloudの送信先を持たないbuildは、何も送らない。
*/
function cloudResolved(deps) {
	const ingest = cloudIngestOf(deps);
	if (ingest === NOT_HARNESSFORCE) return { warning: sendingNotice(CLOUD_URL_NOT_HARNESSFORCE_WARNING) };
	if (!ingest) return {};
	return {
		destination: {
			ingestBase: ingest,
			keyKind: "cloud"
		},
		context: { level: "full" }
	};
}
/**
* cloudのsessionの開始だけ、keyの構成を読んで送る範囲を決める。`team`以外と読めない場合は、config snapshotと利用の要約を
* 送らない。VMの起動直後は読めないことがあるため、印を残して最初のpromptでもう1度読む。
*/
async function withKeyConfiguration(resolved, input, deps) {
	const { destination } = resolved;
	if (destination?.keyKind !== "cloud") return resolved;
	const configuration = await readKeyConfiguration(destination.ingestBase, deps.fetch);
	if (!configuration && input.scratchpad) await markKeyConfigurationUnread(input.scratchpad).catch(logError(deps));
	return {
		...resolved,
		omitsConfigAndUsage: configuration?.preset !== "team",
		sendConfiguration: cloudSendConfiguration(configuration)
	};
}
const sendsWithoutCli = async (deps) => isClaudeCodeCloud(deps.env) || await readFixedKey(deps.managedDir, deps.env) !== void 0;
/**
* Workspace用のkeyとその送信先はmanaged settingsのfileからだけ読む。processの環境変数はrepositoryのsettingsが書けるためである。
* 無ければpluginの設定のkeyを使う（readFixedKey）。これらの固定のkeyの端末には判定を当てない。固定のkeyが無ければ、processの
* 環境変数の送信先と、`harnessforce allow`が判定で決めたWorkspaceの利用者用のkeyを使う。送信先が無ければ、CLIを起動せずに未設定とする。
* withUserKeyが偽なら、固定のkeyが無いときは何も書かずに送らない。
*/
async function resolveDestination(deps, request, withUserKey = true) {
	if (isClaudeCodeCloud(deps.env)) return cloudResolved(deps);
	const fixed = await readFixedKey(deps.managedDir, deps.env);
	if (!fixed && !withUserKey) return {};
	const endpoint = fixed ? fixed.endpoint : deps.env.HARNESSFORCE_ENDPOINT;
	const ingestBase = ingestBaseFrom(endpoint);
	if (!endpoint) {
		report(deps, "session registration", "skipped (invalid endpoint)");
		return NOT_CONFIGURED;
	}
	if (!fixed) return resolveUserDestination(deps, request, ingestBase);
	if (!ingestBase) {
		report(deps, "session registration", "skipped (invalid endpoint)");
		return { warning: sendingNotice(INVALID_ENDPOINT_WARNING) };
	}
	return { destination: {
		ingestBase,
		key: fixed.key,
		keyKind: fixed.keyKind
	} };
}
async function recheckCliStatus(deps, ingestBase) {
	const statePath = cliStatePath(deps.homeDir);
	const state = await readSavedUpdateState(statePath);
	if (!state) return;
	const cli = {
		component: "cli",
		version: state.version,
		dev: false
	};
	await recheckClientStatus({
		state,
		ingestBase,
		fetch: recordingFetch(deps.baseFetch, cli, statePath, deps.now),
		statePath,
		version: state.version,
		now: deps.now
	});
}
function registrationSource(destination, env) {
	const issue = env.HARNESSFORCE_ISSUE;
	return destination.keyKind === "user" && issue && isIssueIdentifier(issue) ? {
		source: "cli",
		issue_identifier: issue
	} : { source: "hook" };
}
async function send(destination, path, item, subject, deps, timeoutMs) {
	const outcome = await postItems(destination, path, [item], deps.fetch, timeoutMs);
	if (outcome.kind === "failed") report(deps, subject, `failed (${outcome.reason})`);
	return outcome;
}
async function forgetRevokedUserKey(destination, input, deps) {
	if (destination.keyKind !== "user") return;
	await deps.reportUnauthorized({
		cwd: input.cwd,
		sessionId: input.sessionId
	}).catch(logError(deps));
}
async function reportRevokedKey(destination, input, deps) {
	const message = destination.keyKind === "cloud" ? CLOUD_NETWORK_SECRET_MISSING_WARNING : REVOKED_KEY_MESSAGES[destination.keyKind];
	deps.stderr(`${message}\n`);
	if (input.scratchpad) await markUnauthorized(input.scratchpad).catch(logError(deps));
	await forgetRevokedUserKey(destination, input, deps);
	return message;
}
const contextNoticeLines = (...lines) => lines.filter((line) => line !== void 0).join("\n") || void 0;
const writeJson = (deps, output) => deps.stdout(`${JSON.stringify(output)}\n`);
async function registerSession(input, destination, deps, sendConfiguration) {
	const vcs = await resolveVcs(input.cwd, deps.git);
	if (!vcs) return void 0;
	const registration = {
		agent: input.agent,
		agent_session_id: input.sessionId,
		...vcs,
		...registrationSource(destination, deps.env),
		started_at: deps.now().toISOString(),
		...sendConfiguration === void 0 ? {} : { send_configuration: sendConfiguration }
	};
	if (input.scratchpad) await saveRegistration(input.scratchpad, registration).catch(logError(deps));
	return send(destination, "v1/sessions", registration, "session registration", deps);
}
async function collectComponents(input, deps) {
	const startedMs = deps.now().getTime();
	try {
		const result = await collectConfig({
			projectRoot: await resolveProjectRoot(input.cwd, deps.git),
			homeDir: deps.homeDir,
			managedDir: deps.managedDir,
			env: deps.env,
			isExpired: () => deps.now().getTime() - startedMs > COLLECT_BUDGET_MS
		});
		if (result.kind === "collected") return result.components;
		report(deps, "config snapshot", `skipped (${result.reason})`);
	} catch (error) {
		logError(deps)(error);
	}
}
async function prepareRules(input, deps) {
	const repository = await readSessionRules({
		cwd: input.cwd,
		homeDir: deps.homeDir,
		organizationFile: deps.organizationFile,
		configDir: (0, node_path.resolve)(absoluteEnv(deps.env.CLAUDE_CONFIG_DIR) ?? (0, node_path.join)(deps.homeDir, ".claude")),
		git: deps.git
	}).catch(logError(deps));
	if (repository?.isStale && !isClaudeCodeCloud(deps.env)) await deps.startRulesBuild(input.cwd).catch(logError(deps));
	return repository?.rules;
}
async function sendConfigSnapshot(input, components, rules, destination, deps) {
	if (components.length === 0) return void 0;
	return send(destination, "v1/config-snapshots", {
		agent: "claude_code",
		agent_session_id: input.sessionId,
		components,
		...snapshotRules(rules, components)
	}, "config snapshot", deps);
}
/**
* 画面の無い実行（`claude -p`とAgent SDK）か。
* entrypointは親のprocessの値が残るため、Claude Codeが実行ごとに上書きする`CLAUDE_CODE_SESSION_ATTENDED`を先に見る。
*/
const isHeadless = (env) => env.CLAUDE_CODE_SESSION_ATTENDED === "0" || env.CLAUDE_CODE_SESSION_ATTENDED !== "1" && Boolean(env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk-"));
async function createUsageState(usage, agent, destination, identifiers, env) {
	const workspaceId = workspaceIdOfDestination(destination);
	if (workspaceId === void 0) return;
	await createState(usage, {
		...agent === "claude_code" ? {} : { agent },
		...agent === "claude_code" && !isHeadless(env) ? { countsLimitHits: true } : {},
		workspaceId,
		identifiers,
		sentLength: 0,
		allowed: true
	});
}
async function appendIfRecording(usage, line) {
	if (await readState(usage)) await appendRecord(usage, line);
}
const promptIdOf = (input) => input.promptId === void 0 ? {} : { promptId: input.promptId };
const identifiersFor = async (input, collected, deps) => input.agent === "antigravity" ? antigravityIdentifiers(deps.homeDir, input.cwd) : identifiersOf(await collected ?? []);
async function startUsage(usage, input, destination, collected, deps) {
	const [, unsent] = await Promise.all([identifiersFor(input, collected, deps).then((identifiers) => createUsageState(usage, input.agent, destination, identifiers, deps.env)).catch(logError(deps)), sendUnsentUsage(usage, destination, deps).catch(logError(deps))]);
	if (unsent?.kind === "failed") report(deps, "session usage", `failed (${unsent.reason})`);
	return unsent ?? void 0;
}
async function sendSessionStart(input, usage, deps) {
	const registers = input.source === void 0 || REGISTERING_SOURCES.has(input.source);
	if (!registers && !usage) return {};
	if (input.scratchpad && await isMarkedUnauthorized(input.scratchpad)) return {};
	const destined = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: registers
	});
	const resolved = registers || !usage || !await readState(usage) ? await withKeyConfiguration(destined, input, deps) : destined;
	if (resolved.destination?.keyKind === "cloud") await startCliInstallOnce(input, deps).catch(logError(deps));
	const notice = await sendResolved(input, usage, deps, registers, resolved);
	return {
		...notice === void 0 ? {} : { notice },
		...resolved.context === void 0 ? {} : { context: resolved.context }
	};
}
async function sendResolved(input, usage, deps, registers, resolved) {
	const { destination, warning, omitsConfigAndUsage, sendConfiguration } = resolved;
	if (!destination) return registers ? warning : void 0;
	const recordsUsage = omitsConfigAndUsage ? void 0 : usage;
	const isClaude = input.agent === "claude_code";
	const sendsSnapshot = registers && !omitsConfigAndUsage && isClaude;
	const collected = sendsSnapshot || input.agent !== "antigravity" && recordsUsage && !await readState(recordsUsage) ? collectComponents(input, deps) : Promise.resolve(void 0);
	const checksSettings = registers && destination.keyKind === "user" && isClaude;
	const isConfigured = checksSettings ? deps.isTelemetryConfigured() : Promise.resolve(true);
	const isHelperRunnable = checksSettings ? deps.isOtelHeadersHelperRunnable(input.cwd).catch(() => true) : Promise.resolve(true);
	const rules = sendsSnapshot ? prepareRules(input, deps) : Promise.resolve(void 0);
	const [registration, snapshot, unsent, configured, helperRunnable] = await Promise.all([
		registers ? registerSession(input, destination, deps, sendConfiguration).catch(logError(deps)) : void 0,
		sendsSnapshot ? Promise.all([collected, rules]).then(([components, found]) => components ? sendConfigSnapshot(input, components, found, destination, deps) : void 0).catch(logError(deps)) : void 0,
		recordsUsage ? startUsage(recordsUsage, input, destination, collected, deps) : void 0,
		isConfigured,
		isHelperRunnable
	]);
	if ([
		registration,
		snapshot,
		unsent
	].some((outcome) => outcome?.kind === "unauthorized")) return {
		kind: "revoked",
		message: await reportRevokedKey(destination, input, deps)
	};
	if (!configured) return sendingNotice(TELEMETRY_NOT_CONFIGURED_WARNING);
	if (!helperRunnable) return sendingNotice(OTEL_HEADERS_HELPER_UNRUNNABLE_WARNING);
	if (registration?.kind === "failed") return sendingNotice(destination.keyKind !== "cloud" ? REGISTRATION_FAILED_WARNING : registration.reason === "TimeoutError" ? CLOUD_INGEST_TIMED_OUT_WARNING : CLOUD_INGEST_UNREACHABLE_WARNING);
	return registers ? warning : void 0;
}
async function statusCheckBase(deps) {
	if (isClaudeCodeCloud(deps.env)) {
		const ingest = cloudIngestOf(deps);
		return ingest === NOT_HARNESSFORCE ? void 0 : ingest;
	}
	const fixed = await readFixedKey(deps.managedDir, deps.env);
	return ingestBaseFrom(fixed ? fixed.endpoint : deps.env.HARNESSFORCE_ENDPOINT);
}
/**
* pluginの状態のfileがunsupportedなら送信を止める（client-updates.md「送信の停止」）。recheckなら、受けてから24時間以上
* 経った状態を資格情報を送らずに確かめ直す。SessionEndは1秒の予算に収めるため確かめ直さない。
*/
async function isPluginBlocked(deps, recheck) {
	const statePath = pluginStatePath(deps.env);
	if (!statePath) return false;
	const state = await readUpdateState(statePath, deps.client.version);
	if (state?.status !== "unsupported") return false;
	const ingestBase = recheck ? await statusCheckBase(deps) : void 0;
	return (ingestBase ? await recheckClientStatus({
		state,
		ingestBase,
		fetch: deps.fetch,
		statePath,
		version: deps.client.version,
		now: deps.now
	}) : state)?.status === "unsupported";
}
/**
* client-updates.md「pluginが必要とするCLIの版」: 導入済みのCLIが古ければその1行。接続先を与えたbuildは、同じbuildの
* CLIと組で使うため判定しない。NO_UPDATE_NOTIFIERとCIでは抑止しない。新しい版の案内ではないためである。
*/
async function cliVersionLine(input, deps) {
	if (deps.client.dev || isClaudeCodeCloud(deps.env)) return void 0;
	const output = await deps.readCliVersion(input.cwd);
	return output === void 0 ? void 0 : cliBelowRequiredLine(output, deps.requiredCliVersion, CLI_UPDATE_PROSE);
}
async function withUpdateLine(notice, cliLine, input, deps) {
	if (notice && notice.kind !== "sending") return notice.message;
	const statePath = pluginStatePath(deps.env);
	const state = statePath ? await readUpdateState(statePath, deps.client.version) : void 0;
	const isPinned = () => deps.isPluginPinned().catch(() => false);
	if (state?.status === "unsupported") return updateLine("claude-code-plugin", state, pluginUpdateStep(state.latest, await isPinned()));
	if (notice) return notice.message;
	const cliTooOld = await cliLine;
	if (cliTooOld) return cliTooOld;
	const nodeLine = vulnerableNodeLine(deps.nodeVersion);
	if (nodeLine || !state || !statePath) return nodeLine;
	return noticeLine("claude-code-plugin", statePath, state, {
		now: deps.now(),
		env: deps.env,
		isSuppressed: () => deps.isPluginAutoUpdateEffective(input.cwd),
		step: pluginUpdateStep(state.latest, state.status === "current" ? false : await isPinned())
	});
}
/**
* CLIの答えが無い経路（送信先が無い、keyを読めない、401の印、対応外の版、開始の記録が無いresumeとcompact）の量。
* 利用者が選んだ`none`や`minimal`を全文で上書きせず、Codexのhookと同じく`config.json`を読む。固定のkeyの端末は
* 判定の対象外で、全文とする。読めない`config.json`は、鍵が無い端末と同じく全文と読む。
*/
async function contextWithoutCli(deps) {
	if (await readFixedKey(deps.managedDir, deps.env)) return { level: "full" };
	const text = await (0, node_fs_promises.readFile)((0, node_path.join)(deps.homeDir, ".harnessforce", "config.json"), "utf8").catch(() => void 0);
	let value;
	try {
		value = text === void 0 ? void 0 : JSON.parse(text);
	} catch {
		value = void 0;
	}
	if (!isObject(value)) return { level: "full" };
	const configDir = (0, node_path.resolve)(absoluteEnv(deps.env.CLAUDE_CONFIG_DIR) ?? (0, node_path.join)(deps.homeDir, ".claude"));
	const scope = isObject(value.scopes) ? value.scopes[configDir] : void 0;
	const levels = [value.session_context, ...isObject(scope) && "session_context" in scope ? [scope.session_context] : []].map((level) => CONTEXT_ORDER.indexOf(sessionContextLevelOf(level)));
	return { level: CONTEXT_ORDER[Math.min(...levels)] ?? "full" };
}
const CONTEXT_ORDER = [
	"none",
	"minimal",
	"full"
];
async function onSessionStart(input, deps) {
	const isClaude = input.agent === "claude_code";
	const mcpNotReady = isClaude ? deps.isMcpNotReady().catch(() => false) : Promise.resolve(false);
	const usage = usageStoreOf(input.sessionId, deps.env);
	const startedAt = deps.now();
	if (usage) await removeExpiredFiles(usage, startedAt).catch(logError(deps));
	const locationStatePath = locationStatePathOf(input);
	if (locationStatePath) await recordSessionStart(locationStatePath, startedAt).catch(logError(deps));
	const registers = input.source === void 0 || REGISTERING_SOURCES.has(input.source);
	const cliLine = registers && isClaude ? cliVersionLine(input, deps).catch(() => void 0) : Promise.resolve(void 0);
	if (registers && isClaude) await deps.enableLegacyMcpPlugin().catch(logError(deps));
	const started = await isPluginBlocked(deps, true).catch(() => false) ? {} : await sendSessionStart(input, usage, deps).catch((error) => {
		logError(deps)(error);
		return {};
	});
	const sent = started.notice;
	const message = registers ? await withUpdateLine(sent, cliLine, input, deps).catch(() => sent?.message) : sent?.message;
	if (usage) await appendIfRecording(usage, {
		at: startedAt.toISOString(),
		kind: "start",
		...promptIdOf(input)
	}).catch(logError(deps));
	const context = started.context ?? await contextWithoutCli(deps).catch(() => ({ level: "full" }));
	writeJson(deps, {
		...sessionContext(input.sessionId, context.level, context.statusLine, contextNoticeLines(await mcpNotReady ? mcpNotReadyLine("claude_code") : void 0, isClaudeCodeCloud(deps.env) || input.agent === "antigravity" ? message : void 0)),
		...message === void 0 ? {} : { systemMessage: message }
	});
	if (isClaude && sent?.isLegacy && message === sent.message) await deps.reportNoticeShown({
		cwd: input.cwd,
		sessionId: input.sessionId
	}).catch(logError(deps));
}
async function startCliInstallOnce(input, deps) {
	const pad = input.scratchpad;
	if (!pad || deps.client.dev || await deps.hasCli(input.cwd)) return;
	if (!await claimInstall(pad, deps.now())) return;
	await deps.startCliInstall({
		cwd: input.cwd,
		version: deps.requiredCliVersion,
		resultFile: installResultFile(pad)
	});
}
async function cliInstallFailureLine(input, deps) {
	const pad = input.scratchpad;
	if (!pad || !isClaudeCodeCloud(deps.env)) return void 0;
	if (!await isInstallFailed(pad, deps.now())) return void 0;
	if (await deps.hasCli(input.cwd)) return void 0;
	if (!await claimInstallNotice(pad)) return void 0;
	return `Harnessforce could not install its CLI in this cloud session. To add it, install the npm package \`${CLI_PACKAGE}\` (version ${deps.requiredCliVersion} or later) globally in the setup script of this cloud environment`;
}
/**
* VMの起動直後にkeyの構成を読めなかったsessionは、最初のpromptでもう1度読み、`team`ならconfig snapshotと利用の要約を送る。
* 返すのは、代わりの登録に載せる送信の構成。
*/
async function retryKeyConfiguration(input, destination, deps) {
	const pad = input.scratchpad;
	if (!pad || !await isKeyConfigurationUnread(pad)) return void 0;
	if (destination.keyKind !== "cloud") return void 0;
	const configuration = await readKeyConfiguration(destination.ingestBase, deps.fetch);
	if (!configuration) return void 0;
	if (configuration.preset === "team") {
		const components = await collectComponents(input, deps);
		const usage = usageStoreOf(input.sessionId, deps.env);
		if (usage) await createUsageState(usage, input.agent, destination, identifiersOf(components ?? []), deps.env).catch(logError(deps));
		if (components) await sendConfigSnapshot(input, components, void 0, destination, deps);
	}
	return cloudSendConfiguration(configuration);
}
async function onUserPromptSubmit(input, deps) {
	const installLine = await cliInstallFailureLine(input, deps).catch(logError(deps));
	const revoked = await sendFirstPrompt(input, deps).catch(logError(deps));
	const lines = contextNoticeLines(revoked || void 0, installLine || void 0);
	if (lines === void 0) return;
	writeJson(deps, {
		systemMessage: lines,
		...installLine ? { hookSpecificOutput: {
			hookEventName: "UserPromptSubmit",
			additionalContext: installLine
		} } : {}
	});
}
async function sendFirstPrompt(input, deps) {
	const usage = usageStoreOf(input.sessionId, deps.env);
	if (usage) await appendIfRecording(usage, {
		at: deps.now().toISOString(),
		kind: "prompt",
		...promptIdOf(input)
	}).catch(logError(deps));
	const pad = input.scratchpad;
	if (!input.promptId || !pad) return;
	return resendRegistration(input, pad, { first_prompt_id: input.promptId }, deps);
}
async function resendRegistration(input, pad, added, deps) {
	if (await isMarkedUnauthorized(pad)) return;
	if (await isPluginBlocked(deps, false)) return;
	const saved = await loadRegistration(pad);
	if (!saved || await isFirstPromptSent(pad)) return;
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: true
	});
	if (!destination || !await claimFirstPrompt(pad)) return;
	const retried = await retryKeyConfiguration(input, destination, deps).catch(logError(deps));
	if ((await send(destination, "v1/sessions", {
		...saved,
		...retried ? { send_configuration: retried } : {},
		...added
	}, "session registration", deps)).kind === "unauthorized") return reportRevokedKey(destination, input, deps);
}
/**
* correlation.md「agentの待ち」: hookのeventで終わる待ちと始まる待ちを送る。送れなくても再送しない。本文を含まないため、
* 本文と構成を送らない端末でも送る。deadlineMsがあれば、その時刻までに送り終える。stdoutへ何も書かない。
*/
async function sendSessionWaits(event, input, deps, deadlineMs) {
	const store = usageStoreOf(input.sessionId, deps.env);
	if (!store) return;
	const transcript = input.fields.transcript_path;
	const asked = event === "Notification" && typeof transcript === "string" ? await pendingToolCall(transcript) : void 0;
	const waits = await recordWaits(event, {
		agent: "claude_code",
		sessionId: input.sessionId,
		toolName: asked?.toolName,
		markOf: (kind) => (0, node_path.join)(store.dir, `${input.sessionId}.wait-${kind}`),
		now: asked?.askedAt ?? deps.now()
	});
	if (waits.length === 0) return;
	if (input.scratchpad && await isMarkedUnauthorized(input.scratchpad)) return;
	if (await isPluginBlocked(deps, false)) return;
	const { destination } = await resolveDestination({
		...deps,
		stderr: () => {}
	}, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: false
	});
	if (!destination) return;
	const remainingMs = deadlineMs === void 0 ? void 0 : Math.ceil(deadlineMs - deps.now().getTime());
	if (remainingMs !== void 0 && remainingMs <= 0) return;
	const outcome = await postItems(destination, "v1/sessions/waits", waits, deps.fetch, remainingMs);
	if (outcome.kind === "failed") report(deps, "session wait", `failed (${outcome.reason})`);
	if (outcome.kind === "unauthorized") await reportRevokedKey(destination, input, deps);
}
const onWaitEvent = (input, deps) => sendSessionWaits(input.fields.hook_event_name, input, deps);
const SESSION_END_BUDGET_MS = 1e3;
const HEADLESS_EXIT_HOLD_MS = 4800;
const SESSION_END_DEFAULT_TIMEOUT_MS = 1500;
const HOLD_MARGIN_MS = 300;
async function holdExitForTelemetry(input, deps) {
	const { reason } = input.fields;
	if (reason === "clear" || reason === "resume") return;
	if (!isHeadless(deps.env) || !await deps.isTelemetryConfigured()) return;
	const budgetMs = Number(deps.env["CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS"]) || SESSION_END_DEFAULT_TIMEOUT_MS;
	const holdMs = Math.min(HEADLESS_EXIT_HOLD_MS, budgetMs - HOLD_MARGIN_MS);
	const remainingMs = deps.processStartMs + holdMs - deps.now().getTime();
	if (remainingMs > 0) await deps.sleep(remainingMs);
}
async function onSessionEnd(input, deps) {
	await Promise.all([
		sendSessionWaits("SessionEnd", input, deps, deps.processStartMs + SESSION_END_BUDGET_MS).catch(logError(deps)),
		sendUsageAtEnd(input, deps),
		holdExitForTelemetry(input, deps).catch(logError(deps))
	]);
}
async function sendUsageAtEnd(input, deps) {
	const usage = usageStoreOf(input.sessionId, deps.env);
	if (!usage) return;
	if (input.scratchpad && await isMarkedUnauthorized(input.scratchpad)) return;
	if (await isPluginBlocked(deps, false)) return;
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: false
	}, false);
	if (!destination) return;
	const outcome = await sendSessionUsage(usage, destination, deps.processStartMs + SESSION_END_BUDGET_MS, deps);
	if (outcome && outcome.kind !== "accepted") report(deps, "session usage", `failed (${outcome.kind === "failed" ? outcome.reason : "HTTP 401"})`);
}
const onCountingEvent = (event) => async (input, deps) => {
	const usage = usageStoreOf(input.sessionId, deps.env);
	const state = usage && await readState(usage);
	const counted = state && countedOf(event, input.fields, state.identifiers);
	if (usage && counted) await appendRecord(usage, {
		at: deps.now().toISOString(),
		...promptIdOf(input),
		...counted
	});
};
async function onPreInvocation(input, deps) {
	const pad = input.scratchpad;
	if (input.fields.is_subagent || !pad) return;
	const revoked = await resendRegistration(input, pad, {}, deps);
	if (revoked !== void 0) writeJson(deps, { systemMessage: revoked });
}
async function onAntigravityToolUse(input, deps) {
	const usage = usageStoreOf(input.sessionId, deps.env);
	const state = usage && await readState(usage);
	if (!state) return;
	const count = onCountingEvent(input.fields.is_failed ? "post-tool-use-failure" : "post-tool-use");
	const types = input.fields.subagent_types;
	const calls = Array.isArray(types) ? types.map((type) => ({
		tool_name: "Agent",
		tool_input: { subagent_type: type }
	})) : [{ tool_name: eagerMcpToolName(input.fields.tool_name, state.identifiers) }];
	for (const call of calls) await count({
		...input,
		fields: {
			...input.fields,
			...call
		}
	}, deps);
}
const locationStatePathOf = (input) => input.scratchpad ? claudeLocationStatePath(input.scratchpad.dir, input.sessionId) : void 0;
/**
* correlation.md「sessionの作業位置」、session-scope.md「commit」: 観測した時点のworking treeのrepositoryとbranchと、そのworking tree
* でsessionが作ったcommitを記録する。`Stop`は、観測したすべてのworking treeのcommitも読み、送っていないものがあれば送る。
* 固定のkeyの端末は判定を当てずにそのWorkspaceへ送り、利用者用のkeyの端末はCLIにrepositoryごとのWorkspaceへ送らせる。
* stdoutへ何も書かず、`CwdChanged`ではstderrにも書かない。
*/
/**
* agent-coverage.md「Claude Codeのcloud」: 一覧のSessionは登録からは作られず、OTLPかsession importの要素から作られる。
* cloudのsessionはOTLPを送れないため、turnの終わりごとに会話の記録からtokenとmodelを読み、sessionの始めからの累積として
* session importの要素を送る。serverは同じsessionの後から受けた要素を正とする。repositoryとbranchはSessionStartの登録と
* 同じ値とし、登録が無いsessionと、別のsessionの記録は送らない。
*/
async function sendCloudSessionImport(input, deps) {
	const pad = input.scratchpad;
	const transcriptPath = input.fields.transcript_path;
	if (!pad || typeof transcriptPath !== "string" || !(0, node_path.isAbsolute)(transcriptPath)) return;
	if (await isMarkedUnauthorized(pad)) return;
	const registration = await loadRegistration(pad);
	if (!registration?.repository) return;
	const { destination } = cloudResolved(deps);
	if (!destination) return;
	const parsed = await parseTranscript(transcriptPath);
	if (parsed.kind !== "session" || parsed.session.sessionId !== input.sessionId) return;
	await send(destination, "v1/imports/sessions", transcriptSessionImport(parsed.session, "cloud", registration.repository, registration.branch ?? parsed.session.branch), "session import", deps, STOP_USAGE_BUDGET_MS);
}
const STOP_USAGE_BUDGET_MS = 5e3;
async function sendUsageAtStop(input, deps) {
	const usage = usageStoreOf(input.sessionId, deps.env);
	if (!usage) return;
	if (input.scratchpad && await isMarkedUnauthorized(input.scratchpad)) return;
	const state = await readState(usage);
	const record = state && await readRecord(usage);
	if (!state || !record || record.length <= state.sentLength) return;
	if (await isPluginBlocked(deps, false)) return;
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: false
	});
	if (!destination) return;
	const outcome = await sendSessionUsage(usage, destination, deps.now().getTime() + STOP_USAGE_BUDGET_MS, deps);
	if (outcome && outcome.kind !== "accepted") report(deps, "session usage", `failed (${outcome.kind === "failed" ? outcome.reason : "HTTP 401"})`);
}
const onLocationEvent = (event) => async (input, deps) => {
	const statePath = locationStatePathOf(input);
	if (!statePath) return;
	if (event === "post-tool-use" && input.fields.is_failed) return;
	const state = await recordObservedWork(statePath, observedDirectories("claude_code", event, input.fields, input.cwd), deps, { includeAllTrees: event === "stop" });
	if (event === "stop" && isClaudeCodeCloud(deps.env)) await sendCloudSessionImport(input, deps).catch(logError(deps));
	if (event === "stop" && (input.agent !== "claude_code" || isClaudeCodeCloud(deps.env))) await sendUsageAtStop(input, deps).catch(logError(deps));
	if (event !== "stop" || !input.scratchpad) return;
	if (!hasPendingWork(state)) return;
	if (await isPluginBlocked(deps, false)) return;
	if (await sendsWithoutCli(deps)) {
		const workspace = await resolveDestination(deps, {
			cwd: input.cwd,
			sessionId: input.sessionId,
			starts: false
		}, false);
		if (!workspace.destination) return;
		if (await isMarkedUnauthorized(input.scratchpad)) return;
		const sent = await sendAllWork(statePath, state, {
			agent: input.agent,
			sessionId: input.sessionId
		}, workspace.destination, deps.fetch);
		if (sent.kind !== "sent" || sent.outcome.kind === "accepted") return;
		if (sent.outcome.kind === "unauthorized") {
			await markUnauthorized(input.scratchpad).catch(logError(deps));
			deps.stderr("harnessforce: session location failed (unauthorized)\n");
			return;
		}
		deps.stderr(`harnessforce: session location failed (${sent.outcome.reason})\n`);
		return;
	}
	const delivered = await deps.deliverWork({
		cwd: input.cwd,
		sessionId: input.sessionId,
		statePath
	});
	if (delivered === "unauthorized") {
		await markUnauthorized(input.scratchpad).catch(logError(deps));
		deps.stderr("harnessforce: session location failed (unauthorized)\n");
		return;
	}
	if (delivered === "sent" || delivered === "unchanged") return;
	const cliLine = delivered === "unreadable" ? await cliVersionLine(input, deps) : void 0;
	deps.stderr(`harnessforce: session location failed (${delivered})${cliLine ? `. ${cliLine}` : ""}\n`);
};
/**
* catch-layers.md「Context、圧縮、添付」: turnの終わりごとに、contextの量、圧縮、添付の数を送る。数だけで本文を持たないため、
* 本文やconfig snapshotと利用の要約を送らない端末も送る。送れなかったturnは、次の`Stop`が合わせて送る。
*/
async function sendTurn(input, deps) {
	const { scratchpad: pad, promptId } = input;
	const transcriptPath = input.fields.transcript_path;
	if (!promptId || typeof transcriptPath !== "string" || !(0, node_path.isAbsolute)(transcriptPath)) return;
	if (pad && await isMarkedUnauthorized(pad)) return;
	if (await isPluginBlocked(deps, false)) return;
	const contextWindow = input.fields.context_window;
	const size = isObject(contextWindow) ? contextWindow.context_window_size : void 0;
	const windowTokens = typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : void 0;
	const source = {
		sessionId: input.sessionId,
		turnId: promptId,
		endedAt: deps.now().toISOString()
	};
	const finalText = input.fields.last_assistant_message;
	const isSendingUsageLimits = await readSendUsageLimits(deps.homeDir);
	const usageLimits = isSendingUsageLimits ? await readClaudeRateLimits(deps.homeDir, input.sessionId, deps.now()) : [];
	const read = (from) => readClaudeTurn(transcriptPath, from, windowTokens, typeof finalText === "string" ? finalText : void 0, usageLimits);
	const statePath = pad && (0, node_path.join)(pad.dir, `turns-${pad.sessionId}.json`);
	let send;
	if (statePath) {
		await queueTurn(statePath, source, read);
		send = (to) => sendPendingTurns(statePath, to, deps.fetch, { isSendingUsageLimits });
	} else {
		const turn = await read(source);
		if (!turn) return;
		send = (to) => postItems(to, "v1/sessions/turns", [turn], deps.fetch);
	}
	const { destination } = await resolveDestination(deps, {
		cwd: input.cwd,
		sessionId: input.sessionId,
		starts: false
	});
	if (!destination) return;
	const outcome = await send(destination);
	if (outcome?.kind === "unauthorized") await reportRevokedKey(destination, input, deps);
	else if (outcome?.kind === "failed") report(deps, "session turn", `failed (${outcome.reason})`);
}
async function onStop(input, deps) {
	const installLine = await cliInstallFailureLine(input, deps).catch(logError(deps));
	if (installLine) writeJson(deps, { systemMessage: installLine });
	await onLocationEvent("stop")(input, deps).catch(logError(deps));
	await sendTurn(input, deps);
}
const silently = (handler) => (input, deps) => handler(input, {
	...deps,
	stderr: () => {}
}).catch(() => {});
async function onPreToolUse(input, deps) {
	if (isSelfCountGuardOff(deps.env)) return;
	const toolInput = input.fields.tool_input;
	const command = isObject(toolInput) ? toolInput.command : void 0;
	if (typeof command !== "string") return;
	const reason = selfCountReason(command);
	if (reason !== void 0) deps.stdout(preToolUseDeny(selfCountDenial("claude_code", reason)));
}
async function onSubagentStop(input, deps) {
	const event = input.fields.status === "error" ? "post-tool-use-failure" : "post-tool-use";
	await onCountingEvent(event)({
		...input,
		fields: {
			...input.fields,
			tool_name: "Agent"
		}
	}, deps);
}
const HANDLERS = new Map([
	["session-start", onSessionStart],
	["pre-tool-use", onPreToolUse],
	["user-prompt-submit", onUserPromptSubmit],
	["session-end", onSessionEnd],
	["subagent-stop", onSubagentStop],
	["session-wait", onWaitEvent],
	["cwd-changed", silently(onLocationEvent("cwd-changed"))],
	["work-location", onLocationEvent("post-tool-use")],
	["stop", onStop],
	...COUNTING_EVENTS.map((event) => [event, onCountingEvent(event)])
]);
const AGENT_NAMES = {
	grok_build: "Grok Build",
	antigravity: "Antigravity"
};
const sessionAgentLine = (agent) => `In ${AGENT_NAMES[agent]}, pass \`--agent ${agent}\` to \`harnessforce session start\`.`;
const contextOf = (output) => JSON.parse(output).hookSpecificOutput?.additionalContext;
const agentsWindowStdout = (stdout) => (text) => {
	const context = contextOf(text);
	if (context === void 0) return;
	stdout(`${JSON.stringify({ additional_context: `${context}\n\n${sessionAgentLine("grok_build")}` })}\n`);
};
/**
* agent-coverage.md「Grok Build」「Antigravity」: Claude Code以外のagentの依存。端末の判定は同じCLIにそのagentとして尋ねる。
* Grok BuildのTerminal UIは`SessionStart`の出力を使わず、他のeventの出力はClaude Codeの形として解釈されうるため、何も書かない。
* Antigravityの出力は`runAntigravityHook`が書く。
*/
async function forOtherAgent(agent, deps) {
	const dir = scratchDirOf(agent, deps.env);
	if (dir) {
		await (0, node_fs_promises.mkdir)(dir, { recursive: true }).catch(logError(deps));
		await removeExpiredFiles({
			dir,
			sessionId: ""
		}, deps.now()).catch(logError(deps));
	}
	return {
		...deps,
		stdout: agent === "antigravity" ? deps.stdout : deps.namedAgent ? agentsWindowStdout(deps.stdout) : () => {},
		readAllowance: (request) => deps.readAllowance({
			...request,
			agent
		}),
		reportUnauthorized: (report) => deps.reportUnauthorized({
			...report,
			agent
		}),
		deliverWork: (delivery) => deps.deliverWork({
			...delivery,
			agent
		})
	};
}
async function runHook(event, rawInput, hookDeps) {
	if (hookDeps.namedAgent !== "antigravity") return runParsedHook(event, rawInput, hookDeps);
	let reply = antigravityReply(event);
	await runParsedHook(event, rawInput, {
		...hookDeps,
		stdout: (text) => {
			const context = contextOf(text);
			if (context !== void 0) reply = injectedContext(`${context}\n\n${sessionAgentLine("antigravity")}`);
		}
	}).catch((error) => hookDeps.stderr(`harnessforce: ${String(error)}\n`));
	hookDeps.stdout(`${JSON.stringify(reply)}\n`);
}
const handlerFor = (event, agent) => agent !== "antigravity" ? HANDLERS.get(event) : event === "post-tool-use" ? onAntigravityToolUse : event === "pre-invocation" ? onPreInvocation : HANDLERS.get(event);
async function runParsedHook(event, rawInput, hookDeps) {
	const { namedAgent } = hookDeps;
	const env = namedAgent ? {
		...hookDeps.env,
		CLAUDE_PLUGIN_DATA: namedAgent === "antigravity" ? antigravityDataDir(hookDeps.homeDir) : agentsWindowDataDir(hookDeps.homeDir)
	} : hookDeps.env;
	const input = parseHookInput(rawInput, env, namedAgent);
	if (!input || env.HARNESSFORCE_RULES_BUILD) return;
	const handler = handlerFor(event, input.agent);
	if (!handler) return;
	if (event === "session-start" && input.fields.is_subagent) return;
	const deps = {
		...hookDeps,
		env,
		baseFetch: hookDeps.fetch,
		fetch: recordingFetch(hookDeps.fetch, hookDeps.client, pluginStatePath(env), hookDeps.now)
	};
	await (input.agent === "claude_code" ? Promise.resolve(deps) : forOtherAgent(input.agent, deps)).then((own) => handler(input, own)).catch(logError(deps));
}
// src/required-cli-version.ts
const REQUIRED_CLI_VERSION = "0.18.0";
// src/user-key.ts
const EXIT_KEY_MISSING = 3;
const EXIT_NOT_ALLOWED = 6;
const HF_TIMEOUT_MS = 1e3;
const SESSION_START_TIMEOUT_MS = 7e3;
const HF_OUTPUT_LIMIT_BYTES = 65536;
const BEARER = /^Bearer (\S+)$/;
const ANSWER_EXIT_CODES = [
	3,
	4,
	5,
	EXIT_NOT_ALLOWED
];
const FAILURES = {
	[EXIT_KEY_MISSING]: { kind: "absent" },
	4: { kind: "withheld" },
	5: { kind: "cliUnsupported" }
};
function parseOutput(stdout) {
	try {
		const value = JSON.parse(stdout);
		return isObject(value) ? value : void 0;
	} catch {
		return;
	}
}
function withContext(output) {
	if (output?.session_context === void 0) return {};
	const level = sessionContextLevelOf(output.session_context);
	const line = output.status_line;
	return { context: {
		level,
		...level === "minimal" && typeof line === "string" ? { statusLine: line } : {}
	} };
}
function parseFound(stdout) {
	const output = parseOutput(stdout);
	const authorization = output?.authorization;
	const key = typeof authorization === "string" ? BEARER.exec(authorization)?.[1] : void 0;
	if (!output || !key) return void 0;
	const { repositories } = output;
	return {
		kind: "found",
		key,
		omitsConfigAndUsage: output.omit_config_and_usage !== false,
		repositories: Array.isArray(repositories) ? repositories.filter((item) => typeof item === "string") : [],
		...withSendConfiguration(output.send_configuration),
		...typeof output.notice === "string" ? { notice: output.notice } : {},
		...withContext(output)
	};
}
const areBooleans = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => typeof value[key] === "boolean");
function withSendConfiguration(value) {
	if (!isObject(value) || Object.keys(value).length !== 3 || !areBooleans(value.otlp, [
		"logs",
		"traces",
		"metrics"
	]) || !areBooleans(value.content, ["prompts", "model_and_tools"]) || typeof value.config_and_usage !== "boolean") return {};
	return { sendConfiguration: value };
}
function parseRefusal(exitCode, stdout) {
	const output = parseOutput(stdout);
	if (exitCode === EXIT_KEY_MISSING) return output?.result === "not_logged_in" ? {
		kind: "notLoggedIn",
		...withContext(output)
	} : void 0;
	if (exitCode !== EXIT_NOT_ALLOWED) return void 0;
	const message = output?.message;
	return {
		kind: "notAllowed",
		...typeof message === "string" ? { message } : {},
		...withContext(output)
	};
}
function createHfRunner({ platform, env, exec, processCwd, fs, homeDir, execPath, pluginVersion }) {
	const fixedCommandLine = async (args) => {
		const entry = await readFixedEntry({
			platform,
			env,
			homeDir
		});
		return entry === void 0 ? void 0 : {
			file: execPath,
			args: [entry, ...args],
			verbatim: false
		};
	};
	return async (cwd, args, timeoutMs = HF_TIMEOUT_MS) => {
		const context = {
			platform,
			env,
			bases: [processCwd, cwd],
			...fs ? { fs } : {}
		};
		const file = await findCommand("harnessforce", context);
		const fromPath = file === void 0 ? void 0 : await commandLineFor(file, args, context, { quoteArgs: args.length > 1 });
		const start = (command) => exec(command.file, command.args, {
			timeoutMs,
			windowsVerbatimArguments: command.verbatim,
			env: {
				...env,
				HARNESSFORCE_NO_MIGRATE: "1",
				HARNESSFORCE_PLUGIN_VERSION: pluginVersion
			}
		});
		if (!fromPath) {
			const fixed = await fixedCommandLine(args);
			return fixed && start(fixed);
		}
		const result = await start(fromPath);
		if (result.ok || result.timedOut === true || result.exitCode !== void 0 && ANSWER_EXIT_CODES.includes(result.exitCode) || file === void 0) return result;
		if (await nodeScriptFor(file, context) !== void 0) return result;
		const fixed = await fixedCommandLine(args);
		return fixed ? start(fixed) : result;
	};
}
function createAllowReader(options) {
	const run = createHfRunner(options);
	return async (request) => {
		const { cwd, sessionId, agent = "claude_code" } = request;
		const repositories = (request.repositories ?? []).flatMap((repository) => ["--repository", repository]);
		const result = request.starts ? await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-start",
			"--session-id",
			sessionId,
			"--cwd",
			cwd
		], SESSION_START_TIMEOUT_MS) : await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-id",
			sessionId,
			...repositories
		]);
		if (!result) return { kind: "missing" };
		const found = result.ok ? parseFound(result.stdout) : void 0;
		if (found) return found;
		const { exitCode } = result;
		return exitCode !== void 0 && (parseRefusal(exitCode, result.stdout) ?? FAILURES[exitCode]) || { kind: "unreadable" };
	};
}
function createRulesBuildStarter(options) {
	const run = createHfRunner(options);
	return async (cwd) => {
		await run(cwd, [
			"rules",
			"build",
			"--agent",
			"claude_code",
			"--cwd",
			cwd
		]);
	};
}
const startDetached = async (file, args, options) => {
	(0, node_child_process.spawn)(file, [...args], {
		env: options.env,
		detached: true,
		stdio: "ignore",
		windowsHide: true,
		windowsVerbatimArguments: options.windowsVerbatimArguments
	}).on("error", () => {}).unref();
	return {
		ok: true,
		stdout: ""
	};
};
function createUnauthorizedReporter(options) {
	const run = createHfRunner(options);
	return async ({ cwd, sessionId, agent = "claude_code" }) => {
		await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-id",
			sessionId,
			"--unauthorized"
		]);
	};
}
const WORK_DELIVERY_TIMEOUT_MS = 15e3;
const WORK_RESULTS = [
	"sent",
	"unchanged",
	"failed",
	"unauthorized"
];
const isWorkResult = (value) => WORK_RESULTS.some((result) => result === value);
function createWorkDeliverer(options) {
	const run = createHfRunner(options);
	return async ({ cwd, sessionId, statePath, agent = "claude_code" }) => {
		const result = await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-id",
			sessionId,
			"--work-state",
			statePath
		], WORK_DELIVERY_TIMEOUT_MS);
		if (!result) return "missing";
		if (!result.ok) return "unreadable";
		try {
			const value = JSON.parse(result.stdout);
			const answer = isObject(value) ? value.result : void 0;
			return isWorkResult(answer) ? answer : "unreadable";
		} catch {
			return "unreadable";
		}
	};
}
function createNoticeShownReporter(options) {
	const run = createHfRunner(options);
	return async ({ cwd, sessionId, agent = "claude_code" }) => {
		await run(cwd, [
			"allow",
			"--agent",
			agent,
			"--session-id",
			sessionId,
			"--notice-shown"
		]);
	};
}
function createCliVersionReader(options) {
	const run = createHfRunner(options);
	return async (cwd) => {
		const result = await run(cwd, ["--version"]);
		return result?.ok ? result.stdout : void 0;
	};
}
const execHf = (file, args, options) => new Promise((resolve) => {
	(0, node_child_process.execFile)(file, args, {
		encoding: "utf8",
		env: options.env,
		timeout: options.timeoutMs,
		killSignal: "SIGKILL",
		maxBuffer: HF_OUTPUT_LIMIT_BYTES,
		windowsHide: true,
		windowsVerbatimArguments: options.windowsVerbatimArguments
	}, (error, stdout) => resolve({
		ok: !error,
		stdout,
		...error && !error.killed && typeof error.code === "number" ? { exitCode: error.code } : {},
		...error?.killed ? { timedOut: true } : {}
	}));
});
function createCliFinder(options) {
	const { platform, env, homeDir, processCwd, fs } = options;
	return async (cwd) => await findCommand("harnessforce", {
		platform,
		env,
		bases: [processCwd, cwd],
		...fs ? { fs } : {}
	}) !== void 0 || await readFixedEntry({
		platform,
		env,
		homeDir
	}) !== void 0;
}
// src/main.ts
delete process.env.HARNESSFORCE_RUNTIME_ENV;
async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
const MCP_STATUS_TIMEOUT_MS = 4e3;
const readClaudeMcpNotReady = () => new Promise((resolve) => {
	(0, node_child_process.execFile)("claude", [
		"mcp",
		"get",
		CLAUDE_MCP_SERVER
	], {
		encoding: "utf8",
		timeout: MCP_STATUS_TIMEOUT_MS,
		killSignal: "SIGKILL",
		windowsHide: true
	}, (_error, stdout) => resolve(isClaudeMcpNotReady(stdout)));
});
async function main() {
	const relaunch = isClaudeCodeCloud(process.env) ? await relaunchThroughEnvProxy({
		env: process.env,
		spawnSelf
	}) : await relaunchWithoutRuntimeVariables({
		platform: process.platform,
		env: process.env,
		stash: false,
		spawnSelf
	});
	if (relaunch.kind === "failed") {
		process.stderr.write("harnessforce: session registration skipped (restart failed)\n");
		process.stdout.write(warningOnlyOutput(RESTART_FAILED_WARNING));
	}
	if (relaunch.kind !== "not-needed") return;
	const raw = await readStdin().catch(() => "");
	const managedDir = managedDirFor(process.platform);
	const userSettingsPath = (0, node_path.join)(absoluteEnv(process.env.CLAUDE_CONFIG_DIR) ?? (0, node_path.join)((0, node_os.homedir)(), ".claude"), "settings.json");
	const namedAgent = NAMED_AGENTS.find((agent) => agent === process.argv[3]);
	const agent = parseHookInput(raw, process.env, namedAgent)?.agent;
	const env = agent !== void 0 && agent !== "claude_code" ? await grokHookEnv(process.env, {
		userSettingsPath,
		managedDir
	}) : process.env;
	const hfOptions = {
		platform: process.platform,
		env,
		exec: execHf,
		processCwd: process.cwd(),
		homeDir: (0, node_os.homedir)(),
		execPath: process.execPath,
		pluginVersion: "0.16.0"
	};
	await runHook(process.argv[2] ?? "", raw, {
		namedAgent,
		env,
		now: () => /* @__PURE__ */ new Date(),
		processStartMs: node_perf_hooks.performance.timeOrigin,
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		cloudIngest: cloudIngestBaseFor("https://harnessforce.dev"),
		git: createGitRunner({
			platform: process.platform,
			env: process.env,
			processCwd: process.cwd(),
			excludeTarget: true
		}),
		fetch: (url, init) => fetch(url, init),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
		homeDir: (0, node_os.homedir)(),
		managedDir,
		organizationFile: organizationFileFor(process.platform),
		startRulesBuild: createRulesBuildStarter({
			...hfOptions,
			exec: startDetached
		}),
		readAllowance: createAllowReader(hfOptions),
		reportUnauthorized: createUnauthorizedReporter(hfOptions),
		reportNoticeShown: createNoticeShownReporter(hfOptions),
		deliverWork: createWorkDeliverer(hfOptions),
		requiredCliVersion: REQUIRED_CLI_VERSION,
		readCliVersion: createCliVersionReader(hfOptions),
		nodeVersion: process.versions.node,
		hasCli: createCliFinder(hfOptions),
		startCliInstall: createCliInstaller({
			platform: process.platform,
			env: process.env,
			processCwd: process.cwd(),
			homeDir: (0, node_os.homedir)(),
			execPath: process.execPath
		}),
		isMcpNotReady: readClaudeMcpNotReady,
		isTelemetryConfigured: () => isTelemetryConfigured({
			userSettingsPath,
			managedDir
		}),
		isOtelHeadersHelperRunnable: async (cwd) => await otelHeadersHelperState({
			userSettingsPath,
			context: {
				platform: process.platform,
				env: process.env,
				homeDir: (0, node_os.homedir)()
			},
			lookup: {
				platform: process.platform,
				env: process.env,
				bases: [process.cwd(), cwd]
			}
		}) !== "unresolved",
		client: {
			component: "claude-code-plugin",
			version: "0.16.0",
			dev: false
		},
		isPluginAutoUpdateEffective: (cwd) => isPluginAutoUpdateEffective({
			userSettingsPath,
			managedDir,
			projectDir: absoluteEnv(process.env.CLAUDE_PROJECT_DIR) ?? cwd,
			env: process.env
		}),
		isPluginPinned: () => isPluginPinned(userSettingsPath),
		enableLegacyMcpPlugin: () => enableLegacyMcpPlugin({
			userSettingsPath,
			homeDir: (0, node_os.homedir)()
		})
	});
	if (isClaudeCodeCloud(process.env)) process.stdout.write("", () => process.exit(0));
}
main();
