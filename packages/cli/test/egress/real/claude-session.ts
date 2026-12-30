import { fileURLToPath } from "node:url";
import {
	CONTENT_MARKERS,
	SECRET_SHAPED,
} from "@harnessforce/test-support/egress/sensitive";
import { onTestFinished } from "vitest";
import { startModelStub } from "./model-stub.js";
import type { RealDevice } from "./real-device.js";

const PLUGIN_DIR = fileURLToPath(
	new URL(
		"../../../../../plugins/harnessforce/dist/marketplace/plugins/harnessforce",
		import.meta.url,
	),
);

/**
 * 実物のClaude Codeを1 session動かす。promptとtoolの入力と出力と応答に、合成した機微なdataの目印を入れる。
 * `via`を渡すと、その引数の`harnessforce`からagentを起動する（`harnessforce run --issue <ID> --`）。
 */
export async function claudeSession(
	device: RealDevice,
	options: {
		cwd?: string;
		via?: readonly string[];
		// sessionのBash commandが移る先。既定はもう一方のrepositoryである。
		moveTo?: string;
		// sessionを起動するshellの環境変数に足すもの。
		env?: Record<string, string>;
		// 読み込むplugin。既定は、手元のmarketplaceのbuildである。
		pluginDir?: string;
		// `claude`へ足す引数。
		args?: readonly string[];
	} = {},
) {
	const model = await startModelStub({
		// もう一方のrepositoryへ移る。許可していないrepositoryの作業位置は送らない。
		command: `cd ${options.moveTo ?? device.otherCwd} && printf '%s\\n' ${CONTENT_MARKERS.toolOutput} # ${CONTENT_MARKERS.toolInput} ${SECRET_SHAPED.awsAccessKey}`,
		reply: `${CONTENT_MARKERS.response} ${SECRET_SHAPED.password}`,
	});
	onTestFinished(() => model.close());
	const agent = [
		"claude",
		"-p",
		`${CONTENT_MARKERS.prompt} ${SECRET_SHAPED.githubToken}`,
		"--plugin-dir",
		options.pluginDir ?? PLUGIN_DIR,
		"--allowedTools",
		"Bash",
		...(options.args ?? []),
	];
	const [command, ...args] = options.via
		? ["harnessforce", ...options.via, ...agent]
		: agent;
	const session = await device.spawn(command as string, args, {
		...(options.cwd ? { cwd: options.cwd } : {}),
		env: {
			...options.env,
			ANTHROPIC_BASE_URL: model.url,
			ANTHROPIC_API_KEY: "sk-ant-egress-stub",
			// この端末のglobalのagentを更新しない。
			DISABLE_AUTOUPDATER: "1",
		},
	});
	return {
		session,
		// modelの応答まで進んだsession。進んでいなければ、何も出ないことは証拠にならない。
		isCompleted:
			session.stdout.includes(CONTENT_MARKERS.response) &&
			model.requestCount() >= 2,
		isAgentStarted: model.requestCount() > 0,
	};
}
