import type { Env } from "@harnessforce/agent-core/types";
import type { SendConfiguration } from "@harnessforce/semconv";
import { readScopedSettings, sendContentOf } from "../config/scopes.js";
import {
	parseDeviceChoices,
	type SessionAgent,
	selectionAgentOf,
} from "./choices.js";

/**
 * client-collection-control.md「metadataだけの構成」: session registrationの送信の構成を、端末の選択から書く。
 * loginはClaude CodeとCodexのどちらにもlogs、traces、metricsを送らせ、本文の区分は端末の本文の送信の設定に従わせる。
 * 端末の選択は、sessionのconfig directoryのscopeで狭めたものである（同「config directoryごとの設定」）。
 * 送信の構成を読めない端末は、送る側を名乗らないよう本文と、config snapshotと利用の要約を送らないものとする。
 */
export async function readSendConfiguration(
	homeDir: string,
	agent: SessionAgent,
	env: Env,
): Promise<SendConfiguration> {
	const settings = await readScopedSettings(homeDir, agent, env);
	const sendContent = sendContentOf(settings) === true;
	const choices = parseDeviceChoices(settings);
	// agent-coverage.md「Grok Build」「Antigravity」: この2つのsessionはOTLPも本文も送らない。
	const sendsTelemetry = agent === selectionAgentOf(agent);
	const sendsContent = sendsTelemetry && sendContent;
	return {
		otlp: {
			logs: sendsTelemetry,
			traces: sendsTelemetry,
			metrics: sendsTelemetry,
		},
		content: { prompts: sendsContent, model_and_tools: sendsContent },
		config_and_usage: !choices.omitConfigAndUsage,
	};
}
