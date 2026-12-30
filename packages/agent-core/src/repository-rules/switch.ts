import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "../object.js";

// client-collection-control.md: 組織が配る構成のfile。macOSとLinuxだけで読む。
export const organizationFileFor = (
	platform: NodeJS.Platform,
): string | undefined =>
	platform === "win32" ? undefined : "/etc/harnessforce/managed.json";

// 無ければ空のobject、読めなければundefined。
async function readObject(
	path: string | undefined,
): Promise<Record<string, unknown> | undefined> {
	if (path === undefined) return {};
	try {
		const value: unknown = JSON.parse(await readFile(path, "utf8"));
		return isObject(value) ? value : undefined;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
	}
}

/**
 * catch-layers.md「規則を作る処理」の止め方。組織の値が端末の設定に勝つ。設定が無ければ、`metadata`の構成と
 * config snapshotを送らない端末では動かさない。読めないfileは、利用者の利用枠を使わない側の`off`と読む。
 */
export async function isRepositoryRulesOn({
	homeDir,
	organizationFile,
	configDir,
}: {
	homeDir: string;
	organizationFile: string | undefined;
	// agentのconfig directory。そのdirectoryのscopeは、端末の設定を狭めるだけである。
	configDir?: string;
}): Promise<boolean> {
	const [organization, device] = await Promise.all([
		readObject(organizationFile),
		readObject(join(homeDir, ".harnessforce", "config.json")),
	]);
	if (!organization || !device) return false;
	if ("repository_rules" in organization)
		return organization.repository_rules === true;
	const scopes = isObject(device.scopes) ? device.scopes : {};
	const scope = configDir === undefined ? undefined : scopes[configDir];
	if (
		isObject(scope) &&
		(scope.preset === "metadata" || scope.omit_config_and_usage === true)
	)
		return false;
	if (device.omit_config_and_usage === true) return false;
	if ("repository_rules" in device) return device.repository_rules === true;
	return device.preset !== "metadata";
}
