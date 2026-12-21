import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";
import { underBase } from "@harnessforce/agent-core/url";
import {
	MAX_RECORDING_GZIP_BYTES,
	METADATA_SUFFIX,
	RECORDING_SUFFIX,
	type RecordingMetadata,
} from "@harnessforce/recorder/format";
import { AGENTS, type Agent } from "../allow/choices.js";
import { EXIT_NOT_ALLOWED } from "../allow/command.js";
import { type AllowDeps, decideHereWithCopies } from "../allow/engine.js";
import { explain } from "../allow/messages.js";
import { readScopedSettings } from "../config/scopes.js";
import { resolveUserDestination } from "../credentials/user-destination.js";
import { readJsonObjectBody } from "../shared/http.js";
import { printable } from "../shared/terminal.js";

// runtime-verification-recording.md「全体の流れ」「送信の選択」: recorderが書いた1回のjourneyの録画を、
// `apps/ingest`の`POST /v1/recordings`へ送る。送るかは、端末の`send-recordings`とrepositoryの判定で決める。

const RESULTS = ["passed", "failed"] as const;
type Result = (typeof RESULTS)[number];

export type RecordingsArgs = {
	path: string;
	agent: Agent;
	agentSessionId: string;
	result: Result;
};

export type RecordingsDeps = AllowDeps & {
	cwd: string;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

// 10 MiBを遅い回線でも送り切れる上限。他の要求の上限では足りない。
const UPLOAD_TIMEOUT_MS = 120_000;
// ingestの`Harnessforce-Recording`のheaderが受け付ける長さ。
const SHORT_TEXT_MAX = 256;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

const FLAGS = ["--agent", "--agent-session-id", "--result"] as const;

export function parseRecordingsArgs(
	args: readonly string[],
): RecordingsArgs | { error: string } {
	const [action, ...rest] = args;
	if (action !== "upload") return { error: 'the only action is "upload"' };
	const values = new Map<string, string>();
	const paths: string[] = [];
	for (let i = 0; i < rest.length; i += 1) {
		const arg = rest[i] as string;
		if (!arg.startsWith("--")) {
			paths.push(arg);
			continue;
		}
		if (!(FLAGS as readonly string[]).includes(arg))
			return { error: `unknown option "${arg}"` };
		if (values.has(arg)) return { error: `"${arg}" was given more than once` };
		const value = rest[i + 1];
		if (value === undefined) return { error: `"${arg}" needs a value` };
		values.set(arg, value);
		i += 1;
	}
	const [path, extra] = paths;
	if (extra !== undefined) return { error: `unexpected argument "${extra}"` };
	if (path === undefined || !path.endsWith(RECORDING_SUFFIX))
		return { error: `give the recording file (*${RECORDING_SUFFIX})` };
	const agent = values.get("--agent");
	if (!(AGENTS as readonly string[]).includes(agent ?? ""))
		return { error: '"--agent" must be claude_code or codex' };
	const agentSessionId = values.get("--agent-session-id");
	if (
		agentSessionId === undefined ||
		!/^\S+$/.test(agentSessionId) ||
		agentSessionId.length > SHORT_TEXT_MAX
	)
		return { error: '"--agent-session-id" needs the session ID of the agent' };
	const result = values.get("--result");
	if (!(RESULTS as readonly string[]).includes(result ?? ""))
		return { error: '"--result" must be passed or failed' };
	return {
		path,
		agent: agent as Agent,
		agentSessionId,
		result: result as Result,
	};
}

type Description = Pick<
	RecordingMetadata,
	"eventCount" | "startedAt" | "endedAt" | "notRecorded"
>;

const isInstant = (value: unknown): value is string =>
	typeof value === "string" && !Number.isNaN(Date.parse(value));

// recorderの外で書き換えられうるfileなので、送る欄の形を確かめる。
function parseDescription(value: unknown): Description | undefined {
	if (!isObject(value)) return undefined;
	const { eventCount, startedAt, endedAt, notRecorded } = value;
	if (
		typeof eventCount !== "number" ||
		!Number.isInteger(eventCount) ||
		eventCount < 0 ||
		!isInstant(startedAt) ||
		!isInstant(endedAt) ||
		!Array.isArray(notRecorded) ||
		!notRecorded.every((item) => typeof item === "string")
	)
		return undefined;
	return { eventCount, startedAt, endedAt, notRecorded };
}

async function readRecording(
	path: string,
): Promise<{ body: Buffer; description: Description } | undefined> {
	try {
		const body = await readFile(path);
		const metadata = await readFile(
			`${path.slice(0, -RECORDING_SUFFIX.length)}${METADATA_SUFFIX}`,
			"utf8",
		);
		const description = parseDescription(JSON.parse(metadata));
		const isGzip = body[0] === 0x1f && body[1] === 0x8b;
		return description && isGzip ? { body, description } : undefined;
	} catch {
		return undefined;
	}
}

// client-collection-control.md: 読めない値と、値の無い端末は送らない。
async function isSendingRecordings(
	args: RecordingsArgs,
	deps: RecordingsDeps,
): Promise<boolean> {
	const settings = await readScopedSettings(deps.homeDir, args.agent, deps.env);
	return settings.kind === "ok" && settings.value.send_recordings === true;
}

export async function recordingsUpload(
	args: RecordingsArgs,
	deps: RecordingsDeps,
): Promise<number> {
	const fail = (text: string, code = 1) => {
		deps.stderr(`${text}\n`);
		return code;
	};
	if (!(await isSendingRecordings(args, deps))) {
		deps.stdout(
			"Recording not uploaded: send-recordings is off on this machine. Turn it on with `harnessforce config set send-recordings on`\n",
		);
		return 0;
	}
	const decision = await decideHereWithCopies(deps, deps.cwd, args.agent);
	const { workspaceId, repository } = decision;
	if (
		decision.result !== "send" ||
		workspaceId === undefined ||
		repository === undefined
	) {
		const { reason, nextCommand } = explain(decision);
		return fail(
			`Recording not uploaded: ${reason}${nextCommand ? `. Next: ${nextCommand}` : ""}`,
			EXIT_NOT_ALLOWED,
		);
	}
	const path = resolve(deps.cwd, args.path);
	const recording = await readRecording(path);
	const journey = basename(path).slice(0, -RECORDING_SUFFIX.length);
	if (!recording || journey === "" || journey.length > SHORT_TEXT_MAX)
		return fail(
			`Could not read the recording and its ${METADATA_SUFFIX} file. Give a file the recorder wrote`,
		);
	const { body, description } = recording;
	if (body.byteLength > MAX_RECORDING_GZIP_BYTES) {
		deps.stdout(
			`Recording too large to upload: "${printable(journey)}" is ${body.byteLength} bytes gzipped, over the 10 MiB limit\n`,
		);
		return 0;
	}
	const commitSha = await deps.git(deps.cwd, ["rev-parse", "HEAD"]);
	if (commitSha === undefined || !COMMIT_SHA.test(commitSha))
		return fail("Recording not uploaded: could not read the current commit");
	const destination = await resolveUserDestination(deps, workspaceId).catch(
		() => undefined,
	);
	if (destination?.kind !== "ok")
		return fail(
			`Recording not uploaded: ${destination?.reason ?? "keychain unreadable"}. Run \`harnessforce login\``,
		);
	const header = Buffer.from(
		JSON.stringify({
			agentSessionId: args.agentSessionId,
			repository,
			commitSha,
			journey,
			result: args.result,
			...description,
		}),
	).toString("base64url");

	let response: Response;
	try {
		response = await deps.fetch(
			underBase(destination.destination.ingestBase, "v1/recordings"),
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${destination.destination.key}`,
					"content-type": "application/x-ndjson",
					"content-encoding": "gzip",
					"harnessforce-recording": header,
				},
				// DOMのBodyInitは、共有メモリを指しうるBufferの型を受けない。
				body: new Uint8Array(body),
				// keyを別の宛先へ送らないため、redirectは追わない。
				redirect: "manual",
				signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
			},
		);
	} catch {
		return fail(
			"Could not reach Harnessforce, so the recording was not uploaded. Run the command again",
		);
	}
	if (response.status === 401) {
		await response.body?.cancel();
		return fail(
			"Harnessforce rejected the key of this machine. Run `harnessforce login`",
		);
	}
	const stored =
		response.status === 200
			? (await readJsonObjectBody(response))?.stored
			: undefined;
	if (typeof stored !== "boolean") {
		await response.body?.cancel().catch(() => undefined);
		return fail(
			`Harnessforce did not accept the recording (HTTP ${response.status}). Run the command again`,
		);
	}
	deps.stdout(
		stored
			? `Uploaded the recording of "${printable(journey)}"\n`
			: "The Workspace does not store model and tool content, so it discarded the recording\n",
	);
	return 0;
}
