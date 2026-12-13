import type { Env } from "@harnessforce/agent-core/types";
import type { SendConfiguration } from "@harnessforce/semconv";
import { readScopedSettings, sendContentOf } from "../config/scopes.js";
import { type Agent, parseDeviceChoices } from "./choices.js";

/**
 * client-collection-control.md「metadataだけの構成」: session registrationの送信の構成を、端末の選択から書く。
 * loginはClaude CodeとCodexのどちらにもlogs、traces、metricsを送らせ、本文の区分は端末の本文の送信の設定に従わせる。
 * 端末の選択は、sessionのconfig directoryのscopeで狭めたものである（同「config directoryごとの設定」）。
 * 送信の構成を読めない端末は、送る側を名乗らないよう本文と、config snapshotと利用の要約を送らないものとする。
 */
export async function readSendConfiguration(
	homeDir: string,
	agent: Agent,
	env: Env,
): Promise<SendConfiguration> {
	const settings = await readScopedSettings(homeDir, agent, env);
	const sendContent = sendContentOf(settings) === true;
	const choices = parseDeviceChoices(settings);
	return {
		otlp: { logs: true, traces: true, metrics: true },
		content: { prompts: sendContent, model_and_tools: sendContent },
		config_and_usage: !choices.omitConfigAndUsage,
	};
}
