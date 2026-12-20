import { readFile } from "node:fs/promises";
import { win32 } from "node:path";
import {
	envValue,
	findCommand,
	isInExcludedDirectory,
} from "@harnessforce/agent-core/process/lookup";
import type { Env } from "@harnessforce/agent-core/types";
import { powershellPath } from "../allow/agent-process.js";
import type { Keychain } from "./keychain.js";
import { createKeyctlKeyring } from "./keyctl.js";
import { createMacosStore } from "./macos-keychain.js";
import { runCommand } from "./os-command.js";
import { createOsKeychain } from "./os-keychain.js";
import { createSecretServiceDBus } from "./secret-service-dbus.js";
import {
	createSecretServiceLock,
	sessionBusAddress,
} from "./secret-service-lock.js";
import { createWindowsStore } from "./windows-keychain.js";

// 端末のkeychain（correlation.md「keychainの読み書きの手段」）。commandは名前のまま探させず、
// correlation.md「commandの解決」の規則で絶対pathへ解決する。
export function createSystemKeychain(options: {
	platform: NodeJS.Platform;
	env: Env;
	processCwd: string;
	uid: number;
}): Keychain {
	const { platform, env, processCwd } = options;
	const context = { platform, env, bases: [processCwd] };
	switch (platform) {
		case "darwin":
			return createOsKeychain({
				platform,
				store: createMacosStore(runCommand),
			});
		case "win32":
			return createOsKeychain({
				platform,
				store: createWindowsStore({
					run: runCommand,
					// `SystemRoot`が無い、相対path、または除外するdirectoryの中にある場合は、keychainを使えない。
					powershell: async () => {
						const file = powershellPath(env);
						const systemRoot = envValue(env, "SystemRoot", "win32");
						if (file === undefined || systemRoot === undefined)
							return undefined;
						return (await isInExcludedDirectory(
							win32.join(systemRoot, "x"),
							context,
						))
							? undefined
							: file;
					},
				}),
			});
		case "linux": {
			const address = sessionBusAddress(env);
			const lock = createSecretServiceLock({
				address,
				uid: options.uid,
				readComm: (pid) => readFile(`/proc/${pid}/comm`, "utf8"),
			});
			return createOsKeychain({
				platform,
				kernel: createKeyctlKeyring({
					findKeyctl: () => findCommand("keyctl", context),
					run: runCommand,
				}),
				secretService: createSecretServiceDBus({
					address,
					uid: options.uid,
					lock,
				}),
			});
		}
		default:
			return createOsKeychain({ platform });
	}
}
