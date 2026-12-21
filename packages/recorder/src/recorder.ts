import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { BrowserContext } from "playwright-core";
import type { RecordingConfig } from "./config.js";
import {
	buildInitScript,
	CSP_BLOCKED_TAG,
	EMIT_BINDING,
	RRWEB_VERSION,
} from "./init-script.js";

/** gzipした録画の上限。`apps/ingest`の1 requestの上限と同じで、分割して送る経路を持たない。 */
export const MAX_RECORDING_GZIP_BYTES = 10 * 1024 * 1024;

export type CanvasStatus = "off" | "recorded" | "blocked_by_csp";

export type RecordingMetadata = {
	rrwebVersion: string;
	eventCount: number;
	rawBytes: number;
	gzipBytes: number;
	/** gzipした大きさが上限を超え、送れない録画 */
	tooLarge: boolean;
	canvas: CanvasStatus;
};

export type RecordingFiles = {
	recordingPath: string;
	metadataPath: string;
	metadata: RecordingMetadata;
};

export type Recorder = {
	/** journeyの終わりに、録画をgzipしたNDJSONと隣のmetadataのfileへ書く。 */
	finish(options: { directory: string; name: string }): Promise<RecordingFiles>;
};

type RrwebEvent = { type: number; data?: { tag?: string } };

// rrwebのcanvasのworkerがCSPで止まったときのconsoleのerror。検証のpageの不具合と区別して、検証側が捨てられるようにする。
const RRWEB_WORKER_VIOLATION = /worker from 'blob:/;

/** consoleのerrorが、rrweb自身のworkerへのCSPの違反なら真。 */
export function isRrwebWorkerViolation(consoleText: string): boolean {
	return RRWEB_WORKER_VIOLATION.test(consoleText);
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
			const ndjson = events.map((event) => JSON.stringify(event)).join("\n");
			const compressed = gzipSync(`${ndjson}\n`);
			const blocked = events.some(
				(event) => (event as RrwebEvent).data?.tag === CSP_BLOCKED_TAG,
			);
			const metadata: RecordingMetadata = {
				rrwebVersion: RRWEB_VERSION,
				eventCount: events.length,
				rawBytes: Buffer.byteLength(ndjson),
				gzipBytes: compressed.byteLength,
				tooLarge: compressed.byteLength > MAX_RECORDING_GZIP_BYTES,
				canvas: !config.canvas
					? "off"
					: blocked
						? "blocked_by_csp"
						: "recorded",
			};
			await mkdir(directory, { recursive: true });
			const recordingPath = join(directory, `${name}.rrweb.ndjson.gz`);
			const metadataPath = join(directory, `${name}.rrweb.json`);
			await writeFile(recordingPath, compressed);
			await writeFile(
				metadataPath,
				`${JSON.stringify(metadata, null, "\t")}\n`,
			);
			return { recordingPath, metadataPath, metadata };
		},
	};
}
