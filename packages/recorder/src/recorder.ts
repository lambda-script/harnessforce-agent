import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { BrowserContext } from "playwright-core";
import type { RecordingConfig } from "./config.js";
import {
	type CanvasStatus,
	MAX_RECORDING_GZIP_BYTES,
	METADATA_SUFFIX,
	RECORDING_SUFFIX,
	type RecordingMetadata,
	RRWEB_VERSION_TAG,
} from "./format.js";
import {
	buildInitScript,
	CSP_BLOCKED_TAG,
	EMIT_BINDING,
	RRWEB_VERSION,
} from "./init-script.js";

export { type CanvasStatus, MAX_RECORDING_GZIP_BYTES, type RecordingMetadata };

export type RecordingFiles = {
	recordingPath: string;
	metadataPath: string;
	metadata: RecordingMetadata;
};

export type Recorder = {
	/** journeyの終わりに、録画をgzipしたNDJSONと隣のmetadataのfileへ書く。 */
	finish(options: { directory: string; name: string }): Promise<RecordingFiles>;
};

type RrwebEvent = {
	type: number;
	data?: { tag?: string };
	timestamp: number;
};

// rrwebのcanvasのworkerがCSPで止まったときのconsoleのerror。検証のpageの不具合と区別して、検証側が捨てられるようにする。
const RRWEB_WORKER_VIOLATION = /worker from 'blob:/;

/** consoleのerrorが、rrweb自身のworkerへのCSPの違反なら真。 */
export function isRrwebWorkerViolation(consoleText: string): boolean {
	return RRWEB_WORKER_VIOLATION.test(consoleText);
}

function notRecordedOf(
	config: RecordingConfig,
	canvas: CanvasStatus,
): string[] {
	return [
		...(canvas === "off" ? ["canvas"] : []),
		...(canvas === "blocked_by_csp" ? ["canvas_blocked_by_csp"] : []),
		...(config.crossOriginFrames.length === 0 ? ["cross_origin_iframe"] : []),
	];
}

/**
 * contextに録画を付ける。pageの作成より前に呼ぶ（init scriptは、付けた後に読み込むpageにだけ入る）。
 * pageのCSPは外さず、pageのcodeも書き換えない。
 */
export async function attachRecorder(
	context: BrowserContext,
	config: RecordingConfig,
): Promise<Recorder> {
	const events: unknown[] = [];
	await context.exposeBinding(EMIT_BINDING, (_source, event: unknown) => {
		events.push(event);
	});
	await context.addInitScript(buildInitScript(config));

	return {
		async finish({ directory, name }) {
			// bindingの呼び出しはpageの外へ非同期に届くため、各pageへ1往復して、直前のeventを待つ。
			await Promise.all(
				context.pages().map((page) => page.evaluate(() => 0).catch(() => 0)),
			);
			const blocked = events.some(
				(event) => (event as RrwebEvent).data?.tag === CSP_BLOCKED_TAG,
			);
			const canvas: CanvasStatus = !config.canvas
				? "off"
				: blocked
					? "blocked_by_csp"
					: "recorded";
			const times = events.map((event) => (event as RrwebEvent).timestamp);
			const finishedAt = Date.now();
			const bound = (pick: (a: number, b: number) => number) =>
				times.length > 0 ? times.reduce((a, b) => pick(a, b)) : finishedAt;
			const startedAt = bound(Math.min);
			// 時刻を最初のeventに揃え、再生の長さを変えない。
			const versionEvent = {
				type: 5,
				data: {
					tag: RRWEB_VERSION_TAG,
					payload: { version: RRWEB_VERSION },
				},
				timestamp: startedAt,
			};
			const lines = [versionEvent, ...events];
			const ndjson = lines.map((event) => JSON.stringify(event)).join("\n");
			const compressed = gzipSync(`${ndjson}\n`);
			const metadata: RecordingMetadata = {
				rrwebVersion: RRWEB_VERSION,
				eventCount: lines.length,
				startedAt: new Date(startedAt).toISOString(),
				endedAt: new Date(bound(Math.max)).toISOString(),
				notRecorded: notRecordedOf(config, canvas),
				rawBytes: Buffer.byteLength(ndjson),
				gzipBytes: compressed.byteLength,
				tooLarge: compressed.byteLength > MAX_RECORDING_GZIP_BYTES,
				canvas,
			};
			await mkdir(directory, { recursive: true });
			const recordingPath = join(directory, `${name}${RECORDING_SUFFIX}`);
			const metadataPath = join(directory, `${name}${METADATA_SUFFIX}`);
			await writeFile(recordingPath, compressed);
			await writeFile(
				metadataPath,
				`${JSON.stringify(metadata, null, "\t")}\n`,
			);
			return { recordingPath, metadataPath, metadata };
		},
	};
}
