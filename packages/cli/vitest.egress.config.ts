import { defineConfig } from "vitest/config";

// 送信の実物の回帰testのうち、実物のagentを起動するもの（`pnpm egress:real`）。
export default defineConfig({
	test: {
		include: ["test/egress/real/*.real.ts"],
		globalSetup: ["test/egress/real/setup.ts"],
		testTimeout: 180_000,
		fileParallelism: false,
	},
});
