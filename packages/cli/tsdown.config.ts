import { rawPlugin } from "@harnessforce/agent-core/raw-plugin";
import { defineConfig } from "tsdown";

export default defineConfig({
	entry: { bin: "src/bin.ts" },
	format: "esm",
	platform: "node",
	// correlation.md「実行環境」: hookは端末のNode.js 18以上でharnessforceを起動する。
	target: "node18",
	fixedExtension: false,
	plugins: [rawPlugin()],
	// harnessforceはcommandとしてだけ公開し、型を公開しない。
	dts: false,
	deps: {
		// semconvは利用者が同じpackageを直接読むため共有する。
		neverBundle: ["@harnessforce/semconv"],
		// agent-coreとrecorderはnpmへ公開しないsourceのpackageであり、利用者の環境では解決できない。
		alwaysBundle: [
			/^@harnessforce\/agent-core\//,
			/^@harnessforce\/recorder\/format$/,
		],
	},
});
