import type { Transform } from "node:stream";
import * as zlib from "node:zlib";

// correlation.md「Codexのrollout」: `.jsonl.zst`はNode.jsの標準のzlibがzstdを展開できる場合だけ読む。
// その関数はv22.15.0とv23.8.0で加わり、最低versionの18は持たないため、versionではなく関数の有無で判定する。
export type ZstdRuntime = {
	decompress: (() => Transform) | undefined;
	// 読めない場合の表示に使う`process.version`。
	version: string;
};

export const runtimeZstd: ZstdRuntime = {
	decompress:
		typeof zlib.createZstdDecompress === "function"
			? () => zlib.createZstdDecompress()
			: undefined,
	version: process.version,
};
