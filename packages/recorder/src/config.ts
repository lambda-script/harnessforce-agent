import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** 検証契約（`.claude/verification.json`）の`recording`が持つ、repositoryごとの記録の設定。 */
export type RecordingConfig = {
	/** 文字を伏せる要素のCSSのselector */
	mask: string[];
	/** 録らない要素のCSSのselector */
	block: string[];
	canvas: boolean;
	/** 録る別のoriginのiframeのorigin。全てのoriginを許す値を持たない。 */
	crossOriginFrames: string[];
	frameScreenshots: boolean;
};

export const DEFAULT_RECORDING_CONFIG: RecordingConfig = {
	mask: [],
	block: [],
	canvas: false,
	crossOriginFrames: [],
	frameScreenshots: true,
};

const KEYS = Object.keys(DEFAULT_RECORDING_CONFIG);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function readSelectors(value: unknown, key: string): string[] {
	if (
		!Array.isArray(value) ||
		value.some((item) => typeof item !== "string" || item.trim() === "")
	)
		throw new Error(`recording.${key} must be an array of non-empty strings`);
	return value;
}

function readBoolean(value: unknown, key: string): boolean {
	if (typeof value !== "boolean")
		throw new Error(`recording.${key} must be a boolean`);
	return value;
}

// `*`のような全てのoriginを許す値を弾くため、serializeしたoriginと一致するものだけを通す。
function readOrigins(value: unknown): string[] {
	const origins = readSelectors(value, "crossOriginFrames");
	for (const origin of origins) {
		const parsed = URL.canParse(origin) ? new URL(origin) : undefined;
		if (
			!parsed ||
			(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
			parsed.origin !== origin
		)
			throw new Error(
				`recording.crossOriginFrames must list exact origins such as https://example.com: ${origin}`,
			);
	}
	return origins;
}

/** 未知のkeyと型違いは、記録が黙って既定値に戻らないよう、失敗にする。 */
export function parseRecordingConfig(recording: unknown): RecordingConfig {
	if (recording === undefined) return { ...DEFAULT_RECORDING_CONFIG };
	if (!isRecord(recording)) throw new Error("recording must be an object");
	const unknown = Object.keys(recording).filter((key) => !KEYS.includes(key));
	if (unknown.length > 0)
		throw new Error(`recording has unknown keys: ${unknown.join(", ")}`);
	const merged = { ...DEFAULT_RECORDING_CONFIG, ...recording };
	return {
		mask: readSelectors(merged.mask, "mask"),
		block: readSelectors(merged.block, "block"),
		canvas: readBoolean(merged.canvas, "canvas"),
		crossOriginFrames: readOrigins(merged.crossOriginFrames),
		frameScreenshots: readBoolean(merged.frameScreenshots, "frameScreenshots"),
	};
}

/** 検証契約が無いrepositoryは、`recording`が無いときと同じ既定値で録る。 */
export async function loadRecordingConfig(
	repositoryRoot: string,
): Promise<RecordingConfig> {
	let text: string;
	try {
		text = await readFile(
			join(repositoryRoot, ".claude", "verification.json"),
			"utf8",
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { ...DEFAULT_RECORDING_CONFIG };
		throw error;
	}
	const contract: unknown = JSON.parse(text);
	if (!isRecord(contract))
		throw new Error(".claude/verification.json must be an object");
	return parseRecordingConfig(contract.recording);
}
