import {
	codexCommandHeads,
	type FixedCliContext,
	fixedCommand,
	helperFormOf,
	isLoginCommandHead,
	otelHeadersHelperFor,
} from "@harnessforce/agent-core/cli-location";
import type { Env } from "@harnessforce/agent-core/types";
import type { CommandHeads } from "./codex-config.js";

// correlation.md「CLIの固定の場所」: `harnessforce login`が端末の設定に書くcommandと、それを見分ける規則。
export type LoginCommands = {
	otelHeadersHelper: string;
	codexHeads: CommandHeads;
};

export const fixedCliContext = (deps: {
	platform: NodeJS.Platform;
	env: Env;
	homeDir: string;
}): FixedCliContext => ({
	platform: deps.platform,
	env: deps.env,
	homeDir: deps.homeDir,
});

// 起動用のscriptが今のCLIを指していれば絶対pathで、そうでなければ名前で書く。
export async function loginCommands(
	context: FixedCliContext,
): Promise<LoginCommands> {
	const command = await fixedCommand(context);
	return {
		otelHeadersHelper: otelHeadersHelperFor(command),
		codexHeads: codexCommandHeads(command, context.platform),
	};
}

// logoutとloginが、前に書いた項目を見分ける。書いた後に固定の場所が使えなくなっても見分けられるよう、pathの形だけで判定する。
export const recognizers = (context: FixedCliContext) => ({
	isLoginHelper: (value: unknown) => helperFormOf(value, context) !== undefined,
	isOurHead: (head: string) => isLoginCommandHead(head, context),
});
