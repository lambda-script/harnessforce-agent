/**
 * recorderが書く録画のfileの形。recorderと、それを送る`harnessforce recordings upload`が共有する。
 * CLIのbundleへrrwebを持ち込まないよう、何もimportしない。
 */

/** gzipした録画の上限。`apps/ingest`の1 requestの上限と同じで、分割して送る経路を持たない。 */
export const MAX_RECORDING_GZIP_BYTES = 10 * 1024 * 1024;

export const RECORDING_SUFFIX = ".rrweb.ndjson.gz";
export const METADATA_SUFFIX = ".rrweb.json";

/**
 * 録画した版を再生する側へ知らせるcustom eventの名前。録画の先頭に1件だけ置く。
 * 再生する側は、majorが違う録画を再生せず、このeventが無い録画を2.xとみなす。
 */
export const RRWEB_VERSION_TAG = "harnessforce:rrweb-version";

export type CanvasStatus = "off" | "recorded" | "blocked_by_csp";

export type RecordingMetadata = {
	rrwebVersion: string;
	eventCount: number;
	/** 最初と最後のeventの瞬間。eventが無ければ、書いた時点。 */
	startedAt: string;
	endedAt: string;
	/** 設定かpageのCSPによって録らなかったものの名前 */
	notRecorded: string[];
	rawBytes: number;
	gzipBytes: number;
	/** gzipした大きさが上限を超え、送れない録画 */
	tooLarge: boolean;
	canvas: CanvasStatus;
};
