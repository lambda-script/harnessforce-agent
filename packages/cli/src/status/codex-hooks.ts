import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { CODEX_HOOKS } from "@harnessforce/agent-core/codex-hooks";
import {
	commandLineFor,
	findCommand,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";
import {
	codexConfigPath,
	parseCodexConfig,
	readExistingCodexConfig,
} from "../shared/codex-config.js";
import { fixedCliContext, recognizers } from "../shared/fixed-cli.js";

// issue #367: Codexは信頼していないhookを何も示さず飛ばし、sessionは成功で終わる。信頼の記録はcommandなどのhashであり、
// 記録があっても内容が変われば動かないため、`config.toml`を読んで推測せず、Codexに判定を尋ねる。

type ListedCodexHook = {
	eventName: string;
	command: string;
	trustStatus: string;
};

// このdirectoryでCodexが読むhook。尋ねられなければundefined。
export type CodexHooksReader = () => Promise<
	readonly ListedCodexHook[] | undefined
>;

export type CodexHookTrust = {
	is_checked: boolean;
	// sessionを登録するhandlerが、どれも動かない。
	is_unrecorded: boolean;
	blocked: { event: string; trust: "untrusted" | "modified" }[];
};

// どれか1つが動けば、sessionは登録される（correlation.md「Codexのhook」）。同じeventに登録しないhandlerもあるため、
// eventではなくsubcommandで見分ける。
const REGISTERING_SUBCOMMANDS = ["session-start", "user-prompt-submit"];

const TIMEOUT_MS = 5000;

// app-serverは起動時に`[otel].headers_helper`を動かす。尋ねるだけのstatusが、転送口を起動しないようにする。
const APP_SERVER_ARGS = [
	"app-server",
	...["exporter", "trace_exporter", "metrics_exporter"].flatMap((key) => [
		"-c",
		`otel.${key}=none`,
	]),
];

const isListedHook = (value: unknown): value is ListedCodexHook => {
	const hook = value as Partial<ListedCodexHook> | null;
	return (
		typeof hook?.eventName === "string" &&
		typeof hook.command === "string" &&
		typeof hook.trustStatus === "string"
	);
};

function hooksOf(result: unknown): ListedCodexHook[] | undefined {
	const data = (result as { data?: { hooks?: unknown }[] } | undefined)?.data;
	const hooks = data?.[0]?.hooks;
	// commandを持たない種類のhandlerは、Harnessforceのものではない。
	return Array.isArray(hooks) ? hooks.filter(isListedHook) : undefined;
}

// `codex app-server`のJSON-RPCで`hooks/list`を尋ねる。stdinを閉じると応答の前に終わりうるため、応答を読んでから終える。
export function createCodexHooksReader(options: {
	platform: NodeJS.Platform;
	env: Env;
	cwd: string;
	timeoutMs?: number;
}): CodexHooksReader {
	const { platform, env, cwd, timeoutMs = TIMEOUT_MS } = options;
	const context = { platform, env, bases: [cwd] };
	return async () => {
		const file = await findCommand("codex", context);
		const line =
			file === undefined
				? undefined
				: await commandLineFor(file, [...APP_SERVER_ARGS], context);
		if (line === undefined) return undefined;
		return new Promise((resolve) => {
			const child = spawn(line.file, line.args, {
				cwd,
				env: env as NodeJS.ProcessEnv,
				stdio: ["pipe", "pipe", "ignore"],
				windowsHide: true,
				windowsVerbatimArguments: line.verbatim,
			});
			const finish = (hooks: readonly ListedCodexHook[] | undefined) => {
				clearTimeout(timer);
				child.kill();
				resolve(hooks);
			};
			const timer = setTimeout(() => finish(undefined), timeoutMs);
			const send = (message: object) =>
				child.stdin.write(`${JSON.stringify(message)}\n`);
			child.on("error", () => finish(undefined));
			// 応答の後に終わった場合は、先のresolveが残る。
			child.on("close", () => finish(undefined));
			child.stdin.on("error", () => {});
			createInterface({ input: child.stdout }).on("line", (text) => {
				let message: { id?: unknown; result?: unknown };
				try {
					message = JSON.parse(text);
				} catch {
					return finish(undefined);
				}
				if (message.id === 1) {
					send({ method: "initialized" });
					send({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
				}
				if (message.id === 2) finish(hooksOf(message.result));
			});
			send({
				id: 1,
				method: "initialize",
				params: { clientInfo: { name: "harnessforce", version: "1" } },
			});
		});
	};
}

type TrustDeps = {
	platform: NodeJS.Platform;
	env: Env;
	homeDir: string;
	codexHooks: CodexHooksReader;
};

/** `harnessforce login`が書いたhookのうち、Codexが信頼していないもの。hookを書いていない端末はnullで、Codexを起動しない。 */
export async function readCodexHookTrust(
	deps: TrustDeps,
): Promise<CodexHookTrust | null> {
	const { isOurHead } = recognizers(fixedCliContext(deps));
	const isOurs = (command: unknown) =>
		typeof command === "string" &&
		CODEX_HOOKS.some(({ subcommand }) => {
			const suffix = ` hook ${subcommand}`;
			return (
				command.endsWith(suffix) && isOurHead(command.slice(0, -suffix.length))
			);
		});
	if (!(await hasHandler(deps, isOurs))) return null;
	const hooks = await deps.codexHooks().catch(() => undefined);
	if (hooks === undefined)
		return { is_checked: false, is_unrecorded: false, blocked: [] };
	// 1つのeventに複数のhandlerを書くため、eventごとに1回だけ示す。
	const blocked = new Map<string, "untrusted" | "modified">();
	const registering: string[] = [];
	for (const { eventName, command, trustStatus } of hooks) {
		if (!isOurs(command)) continue;
		if (REGISTERING_SUBCOMMANDS.some((sub) => command.endsWith(` hook ${sub}`)))
			registering.push(trustStatus);
		if (!isBlocked(trustStatus)) continue;
		const event = `${eventName.charAt(0).toUpperCase()}${eventName.slice(1)}`;
		blocked.set(event, trustStatus);
	}
	return {
		is_checked: true,
		is_unrecorded: registering.length > 0 && registering.every(isBlocked),
		blocked: [...blocked].map(([event, trust]) => ({ event, trust })),
	};
}

const isBlocked = (trust: string): trust is "untrusted" | "modified" =>
	trust === "untrusted" || trust === "modified";

async function hasHandler(
	deps: TrustDeps,
	isOurs: (command: unknown) => boolean,
): Promise<boolean> {
	const text = await readExistingCodexConfig(
		codexConfigPath(deps.env, deps.homeDir),
	).catch(() => undefined);
	if (text === undefined) return false;
	try {
		const { hooks } = parseCodexConfig(text);
		return Object.values((hooks ?? {}) as object).some(
			(groups) =>
				Array.isArray(groups) &&
				groups.some((group) =>
					(group?.hooks as { command?: unknown }[] | undefined)?.some?.(
						(handler) => isOurs(handler?.command),
					),
				),
		);
	} catch {
		return false;
	}
}

const TRUST_LABELS = {
	untrusted: "not trusted",
	modified: "changed since you trusted it",
} as const;

export function codexHookTrustLines(trust: CodexHookTrust | null): string[] {
	if (trust === null) return [];
	if (!trust.is_checked)
		return [
			"Could not ask Codex whether it trusts the Harnessforce hooks. Check them with `/hooks` in Codex",
		];
	if (trust.blocked.length === 0) return [];
	const names = trust.blocked
		.map(({ event, trust }) => `${event} (${TRUST_LABELS[trust]})`)
		.join(", ");
	return [
		`Codex does not run these Harnessforce hooks: ${names}. Run \`/hooks\` in Codex and trust them${trust.is_unrecorded ? ". Until you do, Codex sessions are not recorded" : ""}`,
	];
}
