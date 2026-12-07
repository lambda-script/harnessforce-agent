import { readDeviceSettings } from "../config/device-settings.js";
import { forwardEligibility } from "../forward/config.js";
import { checkHealth } from "../forward/health.js";
import { readClientMaterial } from "../forward/store.js";

// client-collection-control.md「Codex」: `harnessforce status`が、Codexの転送口の状態を1行で示す。
// 転送口を使わない端末（Codexを選んでいない、loginしていない）では何も示さない。
export async function forwarderLine(
	homeDir: string,
): Promise<string | undefined> {
	const eligibility = forwardEligibility(await readDeviceSettings(homeDir));
	if (eligibility.kind === "off") return undefined;
	const material = await readClientMaterial(homeDir);
	if (!material)
		return "Codex forwarder: not set up. Run `harnessforce login` again";
	const health = await checkHealth({
		port: eligibility.port,
		caCert: material.caCert,
		token: material.token,
		agentProcess: undefined,
	});
	switch (health.kind) {
		case "ok":
			return `Codex forwarder: running on 127.0.0.1:${eligibility.port}`;
		case "absent":
			return "Codex forwarder: not running. It starts with the next Codex session";
		case "refused":
			return "Codex forwarder: running, but it refused the token of this device. Run `harnessforce login` again";
		case "untrusted":
			return `Codex forwarder: port ${eligibility.port} is used by another process. Run \`harnessforce login\` again to choose another port`;
	}
}
