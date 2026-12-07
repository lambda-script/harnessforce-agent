import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import {
	BODY_MARKERS,
	CONTENT_MARKERS,
	DISALLOWED_MARKERS,
	findLeaks,
	SECRET_MARKERS,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { describe, expect, it, onTestFinished } from "vitest";
import { CONTEXT } from "../fixture.js";
import { startModelStub } from "./model-stub.js";
import { realDevice } from "./real-device.js";

// client-collection-control.md「送信の実物の回帰test」: 実物のCodex（`codex exec`）を組み合わせごとに1 session動かし、
// hookのHTTPとOTLPを手元の受け口で捕まえる。`pnpm egress:real`で回す（agentを起動するため、CIでは回さない）。

describe.each(EGRESS_SCENARIOS)("real Codex: $name", (scenario) => {
	const { isSessionSent, isConfigAndUsageSent } = scenario.expects;

	it("lets out from the hooks only what the decision allows", async () => {
		const device = await realDevice(scenario);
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
			{ env: { EGRESS_MODEL_KEY: "egress-stub" } },
		);
		// sessionがmodelの応答まで進んだこと。進んでいなければ、何も出ないことは証拠にならない。
		expect(`${session.stdout}${session.stderr}`).toContain(
			CONTENT_MARKERS.response,
		);
		expect(model.requestCount()).toBeGreaterThanOrEqual(1);

		// CodexのOTLPは、転送口（後の単位）ができるまでこの検査の対象にしない。hookのHTTPだけを見る。
		const isOtlp = (path: string) => /^\/v1\/(logs|traces|metrics)$/.test(path);
		const hooks = device
			.sessionRequests()
			.filter((request) => !isOtlp(request.path));
		const ingest = device
			.ingestRequests()
			.filter((request) => !isOtlp(request.path));
		const paths = [...new Set(ingest.map((request) => request.path))].sort();
		expect(
			findLeaks(hooks, [
				...SECRET_MARKERS,
				...BODY_MARKERS,
				...DISALLOWED_MARKERS,
			]),
		).toEqual([]);
		if (!isSessionSent) {
			expect(paths).toEqual([]);
			return;
		}
		const key = `Bearer ${device.hf.ingestKey(CONTEXT.workspaceId)}`;
		expect(
			ingest.filter((request) => request.headers.authorization !== key),
		).toEqual([]);
		expect(paths).toContain("/v1/sessions");
		expect(paths.includes("/v1/config-snapshots")).toBe(isConfigAndUsageSent);
		for (const request of ingest.filter(
			(item) => item.path === "/v1/sessions/locations",
		))
			for (const { locations } of JSON.parse(request.body) as {
				locations: { repository: string }[];
			}[])
				expect(locations.map((location) => location.repository)).toEqual([
					CONTEXT.repository,
				]);
	});
});
