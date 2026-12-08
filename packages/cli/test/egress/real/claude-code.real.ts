import { EGRESS_SCENARIOS } from "@harnessforce/test-support/egress/scenarios";
import {
	BODY_MARKERS,
	DISALLOWED_MARKERS,
	DISALLOWED_REPOSITORY,
	findLeaks,
	SECRET_MARKERS,
} from "@harnessforce/test-support/egress/sensitive";
import { describe, expect, it } from "vitest";
import { CONTEXT } from "../fixture.js";
import { claudeSession } from "./claude-session.js";
import { realDevice } from "./real-device.js";

// client-collection-control.md「送信の実物の回帰test」: 実物のClaude Codeを組み合わせごとに1 session動かし、hookのHTTPとOTLPを
// 手元の受け口で捕まえる。`pnpm egress:real`で回す（agentを起動するため、CIでは回さない）。

describe.each(EGRESS_SCENARIOS)("real Claude Code: $name", (scenario) => {
	const { isSessionSent, isConfigAndUsageSent } = scenario.expects;
	const sendsContent = scenario.config(CONTEXT).send_content === true;

	it("lets out only what the decision allows", async () => {
		const device = await realDevice(scenario);
		expect((await claudeSession(device)).isCompleted).toBe(true);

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
