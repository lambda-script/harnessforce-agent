import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isObject } from "@harnessforce/agent-core/object";

/**
 * agent-coverage.md「cloudの動作」: Codexのcloudは、VMを示す環境変数を文書に持たない。環境のsetup scriptが
 * `harnessforce collect setup codex`で書くこのfileを、cloudの動作の印とする。印が無い端末では`harnessforce collect`は何もしない。
 */
export const markerPath = (homeDir: string) =>
	join(homeDir, ".harnessforce", "cloud.json");

// 印と一緒に置く、BASH_ENVのscript、gitのhook、常駐のpid、送った要素の記録の置き場所。
export const cloudDir = (homeDir: string) =>
	join(homeDir, ".harnessforce", "cloud");

export type CloudMarker = {
	agent: "codex";
	// rolloutが無いtaskの作業位置とcommitを結ぶsession ID。VMはtaskごとに作られるため、VMごとに1つ作る。
	vmSessionId: string;
	createdAt: string;
	// setupの前に`core.hooksPath`が指していたdirectory。gitのhookは、そこのhookを続けて呼ぶ。
	previousHooksPath?: string;
};

export const hasMarker = (homeDir: string) => existsSync(markerPath(homeDir));

export async function readMarker(
	homeDir: string,
): Promise<CloudMarker | undefined> {
	const text = await readFile(markerPath(homeDir), "utf8").catch(
		() => undefined,
	);
	if (text === undefined) return undefined;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (
		!isObject(value) ||
		value.agent !== "codex" ||
		typeof value.vm_session_id !== "string" ||
		typeof value.created_at !== "string"
	)
		return undefined;
	return {
		agent: "codex",
		vmSessionId: value.vm_session_id,
		createdAt: value.created_at,
		...(typeof value.previous_hooks_path === "string"
			? { previousHooksPath: value.previous_hooks_path }
			: {}),
	};
}

export async function writeMarker(
	homeDir: string,
	marker: CloudMarker,
): Promise<void> {
	const path = markerPath(homeDir);
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(
		temporary,
		`${JSON.stringify({
			agent: marker.agent,
			vm_session_id: marker.vmSessionId,
			created_at: marker.createdAt,
			...(marker.previousHooksPath === undefined
				? {}
				: { previous_hooks_path: marker.previousHooksPath }),
		})}\n`,
		{ mode: 0o600 },
	);
	await rename(temporary, path);
}
