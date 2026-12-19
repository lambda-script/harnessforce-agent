import type { Env } from "./types.js";
import { parseAllowedUrl } from "./url.js";

// agent-coverage.md「cloudの動作」: Claude CodeのcloudのVMは`CLAUDE_CODE_REMOTE`を`true`にし、手元では`true`にならない。
export const isClaudeCodeCloud = (env: Env): boolean =>
	env.CLAUDE_CODE_REMOTE === "true";

const PRODUCTION_HOST = "harnessforce.dev";

/**
 * environments.md「接続先」: buildの接続先（`apps/web`）から、同じ環境の`apps/ingest`のbaseを導く。productionは
 * `harnessforce.dev`と`ingest.harnessforce.dev`、他の環境は`<環境>.harnessforce.dev`と`<環境>-ingest.harnessforce.dev`である。
 * cloudのsessionはこのbaseにだけ送る。導けない接続先（localhostなど、cloudのVMから届かないもの）ではundefined。
 */
export function cloudIngestBaseFor(webUrl: string): URL | undefined {
	const url = parseAllowedUrl(webUrl);
	if (url?.protocol !== "https:") return undefined;
	if (url.hostname === PRODUCTION_HOST)
		return new URL(`https://ingest.${PRODUCTION_HOST}`);
	const environment = url.hostname.slice(0, -`.${PRODUCTION_HOST}`.length);
	return url.hostname.endsWith(`.${PRODUCTION_HOST}`) &&
		/^[a-z0-9-]+$/.test(environment)
		? new URL(`https://${environment}-ingest.${PRODUCTION_HOST}`)
		: undefined;
}
