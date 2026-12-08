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

// client-collection-control.md「送信の実物の回帰test」: 実物のCodex（`codex exec`）を組み合わせごとに1 session動かし、
// hookのHTTPとOTLPを手元の受け口で捕まえる。`pnpm egress:real`で回す（agentを起動するため、CIでは回さない）。

async function waitFor(isDone: () => boolean, limitMs = 20_000) {
	const until = Date.now() + limitMs;
	while (!isDone() && Date.now() < until)
		await new Promise((resolve) => setTimeout(resolve, 200));
}

describe.each(EGRESS_SCENARIOS)("real Codex: $name", (scenario) => {
	const { isSessionSent, isConfigAndUsageSent } = scenario.expects;
	const sendsContent = scenario.config(CONTEXT).send_content === true;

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
			{ env: { EGRESS_MODEL_KEY: "egress-stub" } },
		);
		// sessionがmodelの応答まで進んだこと。進んでいなければ、何も出ないことは証拠にならない。
		expect(`${session.stdout}${session.stderr}`).toContain(
			CONTENT_MARKERS.response,
		);
		expect(model.requestCount()).toBeGreaterThanOrEqual(1);

		// hookのHTTPと、転送口が送ったOTLPの両方を見る。
		const isOtlp = (path: string) => /^\/v1\/(logs|traces|metrics)$/.test(path);
		// 転送口は、Codexの終了の後に、保持したrecordを下流へ送る。許可したsessionでは、logsが届くまで待つ。
		if (isSessionSent)
			await waitFor(() =>
				device.ingestRequests().some((request) => request.path === "/v1/logs"),
			);
		const ingest = device.ingestRequests();
		const otlp = ingest.filter((request) => isOtlp(request.path));
		const hooks = device
			.sessionRequests()
			.filter((request) => !isOtlp(request.path));
		const paths = [...new Set(ingest.map((request) => request.path))].sort();
		expect(
			findLeaks(hooks, [
				...SECRET_MARKERS,
				...BODY_MARKERS,
				...DISALLOWED_MARKERS,
			]),
		).toEqual([]);
		// 許可していないsessionのOTLPは、1件も端末から出ない。
		if (!isSessionSent) {
			expect(paths).toEqual([]);
			return;
		}
		// 転送口が動かなければ、以下の検査は何も見ずに通る。許可したsessionのlogsが届いたことを先に確かめる。
		expect(otlp.map((request) => request.path)).toContain("/v1/logs");
		// client-collection-control.md「metadataだけの構成」: 登録は、端末の選択から書いた送信の構成を持つ。
		const registrations = ingest
			.filter((request) => request.path === "/v1/sessions")
			.flatMap(
				(request) =>
					JSON.parse(request.body) as { send_configuration?: unknown }[],
			);
		expect(registrations.length).toBeGreaterThan(0);
		for (const registration of registrations)
			expect(registration.send_configuration).toEqual({
				otlp: { logs: true, traces: true, metrics: true },
				content: { prompts: sendsContent, model_and_tools: sendsContent },
				config_and_usage: isConfigAndUsageSent,
			});
		// 許可したsessionでも、識別子と作業位置の属性は、一覧に無いため転送口が削る。
		for (const request of otlp)
			for (const name of ["user.email", "user.account_id"])
				expect(Buffer.from(request.body, "latin1").includes(name), name).toBe(
					false,
				);
		// 本文を送る構成のOTLPは、promptとtoolの入力を本文として運ぶ。許可していないrepositoryのremoteとbranchは、
		// どの構成でも運ばない。本文を送らない構成は、目印をまったく運ばない。
		expect(
			findLeaks(
				otlp,
				sendsContent
					? [
							DISALLOWED_REPOSITORY.owner,
							DISALLOWED_REPOSITORY.name,
							DISALLOWED_REPOSITORY.branch,
						]
					: [...SECRET_MARKERS, ...BODY_MARKERS, ...DISALLOWED_MARKERS],
			),
		).toEqual([]);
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
