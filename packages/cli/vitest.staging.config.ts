import { defineConfig } from "vitest/config";
import egress from "./vitest.egress.config.js";

// docs/specs/release-checks.md「stagingでの動作確認」: `pnpm egress:real`と同じ端末とagentを、stagingのsecretがある
// releaseの確認でだけ動かす。
export default defineConfig({
	test: {
		...egress.test,
		include: ["test/egress/real/*.staging.ts"],
		testTimeout: 480_000,
	},
});
