import {
	CONTENT_MARKERS,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { onTestFinished } from "vitest";
import { startModelStub } from "./model-stub.js";
import type { RealDevice } from "./real-device.js";

/**
 * 実物のCodex（`codex exec`）を1 session動かす。promptとtoolの入力と出力と応答に、合成した機微なdataの目印を入れる。
 * `env`は、このsessionだけに足す環境変数（`CODEX_HOME`など）。
 */
export async function codexSession(
	device: RealDevice,
	options: { env?: Record<string, string> } = {},
) {
	const model = await startModelStub({
		command: `cd ${device.otherCwd} && printf '%s\\n' ${CONTENT_MARKERS.toolOutput} # ${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.awsAccessKey}`,
		reply: `${CONTENT_MARKERS.response} ${SECRET_SHAPED.password}`,
	});
	onTestFinished(() => model.close());
	const session = await device.spawn(
		"codex",
		[
			"exec",
			"--skip-git-repo-check",
			// `harnessforce login`が`config.toml`へ書いたhookを、対話での承認なしに動かす。
			"--dangerously-bypass-hook-trust",
			// 既定のmodelではtoolが送られず、tool_resultなどのOTLPのeventが出ない。
			"-m",
			"gpt-5.1-codex",
			"-c",
			'model_provider="egress"',
			"-c",
			'model_providers.egress.name="egress"',
			"-c",
			`model_providers.egress.base_url="${model.url}/v1"`,
			"-c",
			'model_providers.egress.wire_api="responses"',
			"-c",
			'model_providers.egress.env_key="EGRESS_MODEL_KEY"',
			`${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
		],
		{ env: { EGRESS_MODEL_KEY: "egress-stub", ...options.env } },
	);
	return { session, model };
}
