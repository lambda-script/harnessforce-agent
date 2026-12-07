import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// hookの代わり: 指定の方法でbeaconを起動し、すぐ終わる。stdoutはpipeで、親が終わりまで読む。
const [variant, beaconFile, logFile] = process.argv.slice(2);
const beacon = fileURLToPath(new URL("./beacon.mjs", import.meta.url));
const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const powershell = join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
const args = [beacon, beaconFile].map((arg) => `"${arg}"`).join(" ");
const env = { ...process.env, HF_NODE: process.execPath, HF_ARGS: args, HF_LOG: logFile };
const guarded = (body) =>
	`try { ${body} } catch { Add-Content -Path $env:HF_LOG -Value ("${variant}: " + $_.Exception.Message) }`;
const startProcess = guarded(
	"Start-Process -WindowStyle Hidden -FilePath $env:HF_NODE -ArgumentList $env:HF_ARGS",
);
const dotnet = guarded(
	"$i = New-Object System.Diagnostics.ProcessStartInfo; $i.FileName = $env:HF_NODE; $i.Arguments = $env:HF_ARGS; $i.UseShellExecute = $true; $i.WindowStyle = 'Hidden'; [System.Diagnostics.Process]::Start($i) | Out-Null",
);
const ps = (command) => ["-NoProfile", "-NonInteractive", "-Command", command];
const detached = { detached: true, stdio: "ignore", windowsHide: true, env };
const note = (text) => appendFileSync(logFile, `${variant}: ${text}\n`);

if (variant === "direct") spawn(process.execPath, [beacon, beaconFile], detached).unref();
if (variant === "ps-detached-start-process") spawn(powershell, ps(startProcess), detached).unref();
if (variant === "ps-detached-dotnet") spawn(powershell, ps(dotnet), detached).unref();
if (variant === "ps-waited-start-process") {
	const result = spawnSync(powershell, ps(startProcess), { stdio: "ignore", windowsHide: true, env });
	note(`powershell exited ${result.status} ${result.error?.message ?? ""}`);
}
if (variant === "ps-waited-dotnet") {
	const result = spawnSync(powershell, ps(dotnet), { stdio: "ignore", windowsHide: true, env });
	note(`powershell exited ${result.status} ${result.error?.message ?? ""}`);
}
if (variant === "cmd-start-b")
	spawn(join(system, "cmd.exe"), ["/d", "/s", "/c", `start "" /b "${process.execPath}" ${args}`], { ...detached, windowsVerbatimArguments: true }).unref();
if (variant === "cmd-start-min")
	spawn(join(system, "cmd.exe"), ["/d", "/s", "/c", `start "" /min "${process.execPath}" ${args}`], { ...detached, windowsVerbatimArguments: true }).unref();
if (variant === "cmd-waited-start-min") {
	const result = spawnSync(join(system, "cmd.exe"), ["/d", "/s", "/c", `start "" /min "${process.execPath}" ${args}`], { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true, env });
	note(`cmd exited ${result.status} ${result.error?.message ?? ""}`);
}
