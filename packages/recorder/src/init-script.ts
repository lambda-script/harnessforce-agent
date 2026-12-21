import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { RecordingConfig } from "./config.js";

/** pageのscriptと名前がぶつからないよう、rrwebのeventを渡すbindingは固有の名前にする。 */
export const EMIT_BINDING = "__harnessforceRecorderEmit";
/** canvasのworkerがCSPで止まったことを録画の列へ残すcustom eventの名前。 */
export const CSP_BLOCKED_TAG = "harnessforce:canvas-blocked-by-csp";

const require = createRequire(import.meta.url);
const recordEntry = require.resolve("@rrweb/record");
const recordDir = dirname(recordEntry);

export const RRWEB_VERSION: string = JSON.parse(
	readFileSync(join(recordDir, "..", "package.json"), "utf8"),
).version;

// UMDが`window`へ`rrwebRecord`を足さないよう、`module`を与えてlocalに受ける。
const recordSource = readFileSync(
	join(recordDir, "record.umd.min.cjs"),
	"utf8",
);

/**
 * contextの全てのframeでpageのscriptより前に動くscriptを作る。
 * 別のoriginのiframeを録るかは、frameの中で決める（親だけでは子のoriginを止められない）。
 */
export function buildInitScript(config: RecordingConfig): string {
	const options = {
		binding: EMIT_BINDING,
		cspBlockedTag: CSP_BLOCKED_TAG,
		maskTextSelector: config.mask.join(",") || null,
		blockSelector: config.block.join(",") || null,
		canvas: config.canvas,
		crossOriginFrames: config.crossOriginFrames,
	};
	return `(() => {
	const options = ${JSON.stringify(options)};
	const exports = {};
	const module = { exports };
	(function () {
${recordSource}
	}).call(window);
	const record = module.exports.record;
	if (typeof record !== "function") return;

	// 検証のbrowserが最初に開く何も無いpageは、journeyのpageではない。
	if (window === window.top && window.location.href === "about:blank") return;

	if (window !== window.top) {
		// 同じoriginのiframeは親の記録が録るため、listに無い限りここでは録らない。
		if (!options.crossOriginFrames.includes(window.location.origin)) return;
	}

	record({
		emit: (event) => window[options.binding](event),
		maskAllInputs: true,
		maskTextSelector: options.maskTextSelector ?? undefined,
		blockSelector: options.blockSelector ?? undefined,
		inlineStylesheet: true,
		inlineImages: false,
		recordCanvas: options.canvas,
		sampling: options.canvas ? { canvas: 2 } : undefined,
		dataURLOptions: options.canvas ? { type: "image/webp", quality: 0.6 } : undefined,
		recordCrossOriginIframes: options.crossOriginFrames.length > 0,
	});
	if (options.canvas) {
		document.addEventListener("securitypolicyviolation", (violation) => {
			// Chromiumはblob:のURLを"blob"とだけ報告する。
			const blocksBlob =
				violation.blockedURI === "blob" || violation.blockedURI.startsWith("blob:");
			if (!blocksBlob) return;
			// canvasのworkerはrecord()の開始の途中で作られ、その時点では\`record.addCustomEvent\`が使えない。
			// rrwebのcustom eventと同じ形（type 5）で直接渡す。
			window[options.binding]({
				type: 5,
				data: {
					tag: options.cspBlockedTag,
					payload: { directive: violation.violatedDirective },
				},
				timestamp: Date.now(),
			});
		});
	}
})();`;
}
