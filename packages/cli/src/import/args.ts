import { isAbsolute } from "node:path";
import { givenTwice, unexpectedArgument } from "../help.js";

export type ImportArgs = {
	json: boolean;
	// 利用者が命令行に明示した記録の基点。processの環境変数やrepositoryのsettingsからは決めない。
	claudeConfigDir: string | undefined;
	codexHome: string | undefined;
};

const PATH_FLAGS = {
	"--claude-config-dir": "claudeConfigDir",
	"--codex-home": "codexHome",
} as const;

// `harnessforce import [--json] [--claude-config-dir <dir>] [--codex-home <dir>]`の引数。受け付けない形はその理由。
export function parseImportArgs(
	args: readonly string[],
): ImportArgs | { error: string } {
	const parsed: ImportArgs = {
		json: false,
		claudeConfigDir: undefined,
		codexHome: undefined,
	};
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--json") {
			if (parsed.json) return { error: givenTwice(arg) };
			parsed.json = true;
			continue;
		}
		if (!Object.hasOwn(PATH_FLAGS, arg))
			return { error: unexpectedArgument(arg) };
		const key = PATH_FLAGS[arg as keyof typeof PATH_FLAGS];
		const value = args[i + 1];
		if (parsed[key] !== undefined) return { error: givenTwice(arg) };
		if (value === undefined || value.startsWith("--"))
			return { error: `"${arg}" needs a value` };
		if (!isAbsolute(value)) return { error: `"${arg}" needs an absolute path` };
		parsed[key] = value;
		i += 1;
	}
	return parsed;
}
