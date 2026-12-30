import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { RecordingConfig } from "./config.js";

/** pageのscriptと名前がぶつからないよう、rrwebのeventを渡すbindingは固有の名前にする。 */
export const EMIT_BINDING = "__harnessforceRecorderEmit";
/** canvasのworkerがCSPで止まったことを録画の列へ残すcustom eventの名前。 */
export const CSP_BLOCKED_TAG = "harnessforce:canvas-blocked-by-csp";
/** consoleの1件の値に残す文字数 */
export const MAX_CONSOLE_VALUE_LENGTH = 1000;
/** 1つのpageで録るconsoleと例外の件数。上限で打ち切ったことを知らせる1件を含む。 */
export const MAX_CONSOLE_EVENTS = 1000;

const require = createRequire(import.meta.url);
const recordEntry = require.resolve("@rrweb/record");
const recordDir = dirname(recordEntry);

export const RRWEB_VERSION: string = JSON.parse(
	readFileSync(join(recordDir, "..", "package.json"), "utf8"),
).version;

// UMDが`window`へglobalを足さないよう、`module`を与えてlocalに受ける。
function loadUmd(path: string, name: string): string {
	return `const ${name} = (() => {
	const module = { exports: {} };
	const exports = module.exports;
	(function () {
${readFileSync(path, "utf8")}
	}).call(window);
	return module.exports;
})();`;
}

// package名は、knipが依存の利用を追えるようにliteralで書く。
const umdBeside = (entry: string, packageName: string) =>
	join(dirname(entry), `${packageName}.umd.min.cjs`);

const librarySource = [
	loadUmd(join(recordDir, "record.umd.min.cjs"), "recordModule"),
	loadUmd(
		umdBeside(
			require.resolve("@rrweb/rrweb-plugin-console-record"),
			"rrweb-plugin-console-record",
		),
		"consoleModule",
	),
	loadUmd(
		umdBeside(
			require.resolve("@rrweb/rrweb-plugin-network-record"),
			"rrweb-plugin-network-record",
		),
		"networkModule",
	),
].join("\n");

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
		maxConsoleValueLength: MAX_CONSOLE_VALUE_LENGTH,
		maxConsoleEvents: MAX_CONSOLE_EVENTS,
	};
	return `(() => {
	const options = ${JSON.stringify(options)};
${librarySource}
	const record = recordModule.record;
	if (typeof record !== "function") return;

	// 検証のbrowserが最初に開く何も無いpageは、journeyのpageではない。
	if (window === window.top && window.location.href === "about:blank") return;

	if (window !== window.top) {
		// 同じoriginのiframeは親の記録が録るため、listに無い限りここでは録らない。
		if (!options.crossOriginFrames.includes(window.location.origin)) return;
	}

	// record()はpageのloadまで録り始めず、pluginを渡すと最初のscriptのconsoleと例外を取り逃がす。
	// そのため各pluginのobserverをここで直接動かし、rrwebのplugin event（type 6）の形で渡す。
	if (window === window.top) {
		const emitPlugin = (plugin, payload) =>
			window[options.binding]({
				type: 6,
				data: { plugin, payload },
				timestamp: Date.now(),
			});
		let consoleEvents = 0;
		consoleModule.getRecordConsolePlugin().observer(
			(log) => {
				// pluginの件数の上限は例外とrejectを数えないため、件数と打ち切りの知らせはここで持つ。
				if (consoleEvents >= options.maxConsoleEvents) return;
				consoleEvents += 1;
				const entry =
					consoleEvents === options.maxConsoleEvents
						? {
								level: "warn",
								trace: [],
								payload: [JSON.stringify("The number of log records reached the threshold.")],
							}
						: log;
				emitPlugin(consoleModule.PLUGIN_NAME, {
					...entry,
					// Symbolのようにpluginが文字列にできない値は、undefinedで届く。
					payload: entry.payload.map((value) =>
						(value ?? "[unserializable]").slice(0, options.maxConsoleValueLength),
					),
				});
			},
			window,
			{ lengthThreshold: options.maxConsoleEvents },
		);
		const withoutQueryAndFragment = (url) => url.split(/[?#]/)[0];
		// headerとbodyを取らない既定では、network pluginはfetchとXMLHttpRequestを包まない。
		networkModule.getRecordNetworkPlugin().observer(
			(data) => emitPlugin(networkModule.PLUGIN_NAME, data),
			window,
			{
				transformRequestFn: (request) => ({
					...request,
					name: withoutQueryAndFragment(request.name),
				}),
			},
		);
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
