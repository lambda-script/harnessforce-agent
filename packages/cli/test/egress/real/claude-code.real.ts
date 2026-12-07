import { fileURLToPath } from "node:url";
import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import {
	BODY_MARKERS,
	CONTENT_MARKERS,
	DISALLOWED_MARKERS,
	DISALLOWED_REPOSITORY,
	findLeaks,
	SECRET_MARKERS,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { describe, expect, it, onTestFinished } from "vitest";
import { CONTEXT } from "../fixture.js";
import { startModelStub } from "./model-stub.js";
import { realDevice } from "./real-device.js";

// client-collection-control.md「送信の実物の回帰test」: 実物のClaude Codeを組み合わせごとに1 session動かし、hookのHTTPとOTLPを
// 手元の受け口で捕まえる。`pnpm egress:real`で回す（agentを起動するため、CIでは回さない）。

const PLUGIN_DIR = fileURLToPath(
	new URL(
		"../../../../../plugins/harnessforce/dist/marketplace/plugins/harnessforce",
		import.meta.url,
	),
);

describe.each(EGRESS_SCENARIOS)("real Claude Code: $name", (scenario) => {
	const { isSessionSent, isConfigAndUsageSent } = scenario.expects;
	const sendsContent = scenario.config(CONTEXT).send_content === true;

	it("lets out only what the decision allows", async () => {
		const device = await realDevice(scenario);
		const model = await startModelStub({
			// もう一方のrepositoryへ移る。許可していないrepositoryの作業位置は送らない。
			command: `cd ${device.otherCwd} && printf '%s\\n' ${CONTENT_MARKERS.toolOutput} # ${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.awsAccessKey}`,
			reply: `${CONTENT_MARKERS.response} ${SECRET_SHAPED.password}`,
		});
		onTestFinished(() => model.close());

		const session = await device.spawn(
			"claude",
			[
				"-p",
				`${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
				"--plugin-dir",
				PLUGIN_DIR,
				"--allowedTools",
				"Bash",
			],
			{
				env: {
					ANTHROPIC_BASE_URL: model.url,
					ANTHROPIC_API_KEY: "sk-ant-egress-stub",
					DISABLE_AUTOUPDATER: "1",
				},
			},
		);
		// sessionがmodelの応答まで進んだこと。進んでいなければ、何も出ないことは証拠にならない。
		expect(session.stdout).toContain(CONTENT_MARKERS.response);
		expect(model.requestCount()).toBeGreaterThanOrEqual(2);

		const requests = device.sessionRequests();
		const ingest = device.ingestRequests();
		const paths = [...new Set(ingest.map((request) => request.path))].sort();
		const isOtlp = (path: string) => /^\/v1\/(logs|traces|metrics)$/.test(path);
		const sensitive = [...SECRET_MARKERS, ...BODY_MARKERS];
		// hookのHTTPは、構成によらず本文も許可していないrepositoryも運ばない。
		expect(
			findLeaks(
				requests.filter((request) => !isOtlp(request.path)),
				[...sensitive, ...DISALLOWED_MARKERS],
			),
		).toEqual([]);
		// 本文を送る構成のOTLPは、toolの入力（もう一方のrepositoryへ移るcommandのpath）を本文として運ぶ。
		// 許可していないrepositoryのremoteとbranchは、どの構成でも運ばない。
		expect(
			findLeaks(
				requests.filter((request) => isOtlp(request.path)),
				sendsContent
					? [
							DISALLOWED_REPOSITORY.owner,
							DISALLOWED_REPOSITORY.name,
							DISALLOWED_REPOSITORY.branch,
						]
					: [...sensitive, ...DISALLOWED_MARKERS],
			),
		).toEqual([]);
		if (!isSessionSent) {
			expect(paths).toEqual([]);
			return;
		}
		const key = `Bearer ${device.hf.ingestKey(CONTEXT.workspaceId)}`;
		expect(
			ingest.filter((request) => request.headers.authorization !== key),
		).toEqual([]);
		expect(paths).toEqual(expect.arrayContaining(["/v1/sessions", "/v1/logs"]));
		// 作業位置は、Claude Codeがhookへ`scratchpad_dir`を渡すsessionでだけ送られる（`-p`は渡さない）。
		// 送られた場合は、許可したrepositoryだけを持つ。
		for (const request of ingest.filter(
			(item) => item.path === "/v1/sessions/locations",
		))
			for (const { locations } of JSON.parse(request.body) as {
				locations: { repository: string }[];
			}[])
				expect(locations.map((location) => location.repository)).toEqual([
					CONTEXT.repository,
				]);
		expect(paths.includes("/v1/config-snapshots")).toBe(isConfigAndUsageSent);
	});
});
