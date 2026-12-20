import { describe, expect, it } from "vitest";
import { powershellPath } from "../../src/allow/agent-process.js";
import { runCommand } from "../../src/credentials/os-command.js";
import { powershellArgs } from "../../src/credentials/windows-keychain.js";

// TEMPORARY: CIのWindowsでPowerShellの1回の操作のどこに時間がかかるかを測る。原因が分かったら消す。
const encoded = (script: string) => [
	"-NoProfile",
	"-NonInteractive",
	"-EncodedCommand",
	Buffer.from(script, "utf16le").toString("base64"),
];

const STARTUP =
	"$__sw = [Diagnostics.Stopwatch]::StartNew(); [Console]::Error.WriteLine('T startup-before-script ' + [int]((Get-Date) - (Get-Process -Id $PID).StartTime).TotalMilliseconds)\n";

const instrument = (args: string[]) => {
	const index = args.indexOf("-EncodedCommand") + 1;
	const script = Buffer.from(args[index] ?? "", "base64")
		.toString("utf16le")
		.replace(
			"$Native = $builder.CreateType()",
			"$Native = $builder.CreateType(); [Console]::Error.WriteLine('T emit ' + $__sw.ElapsedMilliseconds)",
		)
		.replace(
			"switch ($Op) {",
			"[Console]::Error.WriteLine('T before-op ' + $__sw.ElapsedMilliseconds)\nswitch ($Op) {",
		)
		.replace(
			/\nexit 0\n$/,
			"\n[Console]::Error.WriteLine('T after-op ' + $__sw.ElapsedMilliseconds)\nexit 0\n",
		);
	return encoded(STARTUP + script);
};

describe.runIf(process.platform === "win32")(
	"TEMPORARY PowerShell timing",
	() => {
		it("measures", async () => {
			const file = powershellPath(process.env) as string;
			const lines: string[] = [];
			const measure = async (label: string, args: string[]) => {
				const started = Date.now();
				try {
					const result = await runCommand(file, args, { timeoutMs: 120_000 });
					lines.push(
						`${label}: ${Date.now() - started}ms code=${result.code} out=${JSON.stringify(result.stdout.toString("utf8").slice(0, 300))} err=${JSON.stringify(result.stderr.slice(0, 600))}`,
					);
				} catch (error) {
					lines.push(`${label}: ${Date.now() - started}ms ${String(error)}`);
				}
			};
			await measure("bare-command", [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"exit 0",
			]);
			await measure("bare-command-2", [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"exit 0",
			]);
			await measure("bare-encoded", encoded(`${STARTUP}exit 0`));
			await measure(
				"info",
				encoded(
					`${STARTUP}$PSVersionTable.PSVersion.ToString(); [Environment]::OSVersion.VersionString; try { Get-MpComputerStatus | Select-Object AMServiceEnabled,RealTimeProtectionEnabled,IsTamperProtected | Format-List | Out-String } catch { 'mp: ' + $_ }; try { (Get-MpPreference).DisableScriptScanning } catch {}; [Console]::Error.WriteLine('T end ' + $__sw.ElapsedMilliseconds)`,
				),
			);
			await measure(
				"get-missing",
				instrument(powershellArgs("get", "hf-diagnose-missing:ingest-key")),
			);
			await measure(
				"get-missing-2",
				instrument(powershellArgs("get", "hf-diagnose-missing:ingest-key")),
			);
			await measure("list", instrument(powershellArgs("list", "")));
			console.log(`POWERSHELL-TIMING\n${lines.join("\n")}`);
			expect(lines.length).toBe(7);
		}, 900_000);
	},
);
