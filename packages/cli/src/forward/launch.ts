import { spawn } from "node:child_process";
import type { Env } from "@harnessforce/agent-core/types";
import { powershellPath } from "../allow/agent-process.js";

// client-collection-control.md「転送口の起動」: `harnessforce forward`を、起動した側の終わりを越えて生きる形で起動する。

export type ForwardLaunch = {
	platform: NodeJS.Platform;
	env: Env;
	// 自身を起動し直すcommand（nodeの実行file、nodeの引数、CLIのscript）。
	self: { execPath: string; args: readonly string[] };
	// 起動した経路。転送口が健全性の確かめの応答に含める。
	startedBy: string;
};

// PowerShellの起動と`Process.Start`の上限。hookの上限（10秒）の内に収める。
const WINDOWS_LAUNCH_TIMEOUT_MS = 6_000;

// 引数を1つの文字列にする。pathは`"`を含まず、末尾の`\`は`"`を打ち消すため重ねる。
const quoteWindowsArgument = (argument: string) =>
	`"${argument.replace(/(\\+)$/, "$1$1")}"`;

// .NETの`Process.Start`を先に試す。制限された言語のmodeでは使えないため、失敗したら`Start-Process`を使う。
// `Start-Process`は数秒かかることがある（runnerで2〜3秒）。
const WINDOWS_SCRIPT = [
	"$ErrorActionPreference = 'Stop'",
	"try {",
	"  $i = New-Object System.Diagnostics.ProcessStartInfo",
	"  $i.FileName = $env:HARNESSFORCE_FORWARD_FILE",
	"  $i.Arguments = $env:HARNESSFORCE_FORWARD_ARGUMENTS",
	"  $i.UseShellExecute = $true",
	"  $i.WindowStyle = 'Hidden'",
	"  [System.Diagnostics.Process]::Start($i) | Out-Null",
	"} catch {",
	"  Start-Process -WindowStyle Hidden -FilePath $env:HARNESSFORCE_FORWARD_FILE -ArgumentList $env:HARNESSFORCE_FORWARD_ARGUMENTS",
	"}",
].join("\n");

/**
 * 転送口を起動し、受け始めるのを待たない。起動を頼めたらtrue。
 *
 * LinuxとmacOSでは、新しいsession（`setsid`）で、stdioをnull deviceにして起動する。Codexはhelperが終わるたびに
 * helperのprocess groupへSIGKILLを送り、helperのstdoutを終わりまで読むためである。
 *
 * Windowsでは、PowerShellからShellExecuteで起動し、PowerShellの終わりを待つ。Node.jsの`spawn`は継承できるhandleを
 * すべて子へ渡し、`cmd.exe`の`start`も同じである。そうして起動した転送口は、Codexが読むstdoutとstderrのpipeを握り続け、
 * Codexの出力を読む側が終わらなくなる（Windowsのrunnerで確かめた）。ShellExecuteで起動したprocessはhandleを受け継がない。
 * 窓は出さない。PowerShellを待つのは、Node.jsがdetachedでない子を自身の終了で終わらせるためであり、detachedで起動した
 * PowerShellはprocessを起動できなかった（同）。
 */
export async function launchForwarder(launch: ForwardLaunch): Promise<boolean> {
	const args = [
		...launch.self.args,
		"forward",
		"--started-by",
		launch.startedBy,
	];
	if (launch.platform !== "win32") return launchDetached(launch, args);
	const powershell = powershellPath(launch.env);
	if (powershell === undefined) return false;
	return new Promise((resolve) => {
		try {
			const child = spawn(
				powershell,
				["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
				{
					stdio: "ignore",
					windowsHide: true,
					timeout: WINDOWS_LAUNCH_TIMEOUT_MS,
					env: {
						...launch.env,
						HARNESSFORCE_FORWARD_FILE: launch.self.execPath,
						HARNESSFORCE_FORWARD_ARGUMENTS: args
							.map(quoteWindowsArgument)
							.join(" "),
					},
				},
			);
			child.on("exit", (code) => resolve(code === 0));
			child.on("error", () => resolve(false));
		} catch {
			resolve(false);
		}
	});
}

function launchDetached(
	launch: ForwardLaunch,
	args: readonly string[],
): boolean {
	try {
		const child = spawn(launch.self.execPath, [...args], {
			detached: true,
			stdio: "ignore",
			env: launch.env,
		});
		// 起動できない場合の`error`は非同期に届く。listenerが無いとhelperが例外で落ちる。
		child.on("error", () => {});
		child.unref();
		return true;
	} catch {
		return false;
	}
}
