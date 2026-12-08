import net from "node:net";
import type { Env } from "@harnessforce/agent-core/types";
import { readDeviceSettings } from "../config/device-settings.js";
import {
	DEFAULT_FORWARD_PORT,
	DEFAULT_FORWARD_PORT_WSL,
	forwardPortOf,
} from "./config.js";
import { checkHealth } from "./health.js";
import { readClientMaterial } from "./store.js";

// client-collection-control.md「転送口へ向ける設定」: loginが決める受け口の番号。

const FIRST_RANDOM_PORT = 10_000;
const RANDOM_PORT_RANGE = 10_000;
const MAX_RANDOM_TRIES = 20;

const isWsl = (env: Env) => Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);

/** `127.0.0.1`の番号を排他で取れるか。 */
export const isPortFree = (port: number): Promise<boolean> =>
	new Promise((resolve) => {
		const server = net.createServer();
		server.once("error", () => resolve(false));
		server.listen({ host: "127.0.0.1", port, exclusive: true }, () =>
			server.close(() => resolve(true)),
		);
	});

/**
 * 受け口の番号を決める。記録した番号が、空いている、または自分の転送口が受けているなら、そのまま使う。
 * 既定の番号（WSLの中は別の番号）が使われていれば、空いた別の番号を選ぶ。
 */
export async function chooseForwardPort(
	env: Env,
	homeDir: string,
	isFree: (port: number) => Promise<boolean> = isPortFree,
): Promise<number | undefined> {
	const recorded = forwardPortOf(await readDeviceSettings(homeDir));
	const preferred =
		recorded ?? (isWsl(env) ? DEFAULT_FORWARD_PORT_WSL : DEFAULT_FORWARD_PORT);
	if (await isFree(preferred)) return preferred;
	const material = await readClientMaterial(homeDir);
	if (
		recorded !== undefined &&
		material &&
		(
			await checkHealth({
				port: recorded,
				...material,
				agentProcess: undefined,
			})
		).kind === "ok"
	)
		return recorded;
	for (let tries = 0; tries < MAX_RANDOM_TRIES; tries += 1) {
		const candidate =
			FIRST_RANDOM_PORT + Math.floor(Math.random() * RANDOM_PORT_RANGE);
		if (await isFree(candidate)) return candidate;
	}
	return undefined;
}
