import { rawPlugin } from "@harnessforce/agent-core/raw-plugin";
import { defineConfig } from "tsdown";

// 送信の実物の回帰testのCLI（test/egress/real/bin.ts）。公開するCLI（tsdown.config.ts）と同じ形でbundleし、npm packageに入らないdirectoryへ出力する。
export default defineConfig({
	entry: { bin: "test/egress/real/bin.ts" },
	outDir: "egress-dist",
	format: "esm",
	platform: "node",
	target: "node18",
	fixedExtension: false,
	plugins: [rawPlugin()],
	dts: false,
	deps: {
		neverBundle: ["@harnessforce/semconv"],
		alwaysBundle: [
			/^@harnessforce\/agent-core\//,
			/^@harnessforce\/recorder\/format$/,
		],
	},
});
