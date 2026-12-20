import { KEYCHAIN_SERVICE, type KeychainItem } from "./keychain.js";
import type { RunCommand } from "./os-command.js";

// correlation.md「keychainの読み書きの手段」のWindows。PowerShellからAdvapi32の`CredReadW`、`CredWriteW`、`CredDeleteW`、
// `CredEnumerateW`を呼ぶ。前の版の`@napi-rs/keyring`（windows-native-keyring-store）と同じく、generic credentialの
// TargetNameを`<account>.harnessforce`、UserNameをaccount、passwordをUTF-16のlittle-endianで保存する。
export type WindowsStore = {
	get(account: string, timeoutMs: number): Promise<string | undefined>;
	set(account: string, secret: string, timeoutMs: number): Promise<void>;
	delete(account: string, timeoutMs: number): Promise<void>;
	list(timeoutMs: number): Promise<readonly KeychainItem[]>;
};

export const windowsTarget = (account: string) =>
	`${account}.${KEYCHAIN_SERVICE}`;

// PowerShellの終了コード。項目が無い（ERROR_NOT_FOUND）。
const NOT_FOUND = 3;

// scriptは$Op、$Target、$User、$Secret（base64のUTF-8）を受け取り、結果をbase64のUTF-8で1行ずつ書く。
// CRED_PERSIST_ENTERPRISEは前の版と同じ保存の範囲。
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HarnessforceCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("Advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
  [DllImport("Advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWriteW(ref CREDENTIAL credential, int flags);
  [DllImport("Advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("Advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredEnumerateW(string filter, int flags, out int count, out IntPtr credentials);
  [DllImport("Advapi32.dll")]
  public static extern void CredFree(IntPtr buffer);
}
'@
function Out-Text([string]$text) { [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))) }
function Read-Blob($cred) {
  $bytes = New-Object byte[] $cred.CredentialBlobSize
  if ($cred.CredentialBlobSize -gt 0) { [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $bytes.Length) }
  [Text.Encoding]::Unicode.GetString($bytes)
}
$GENERIC = 1
switch ($Op) {
  'get' {
    $ptr = [IntPtr]::Zero
    if (-not [HarnessforceCred]::CredReadW($Target, $GENERIC, 0, [ref]$ptr)) {
      if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 1168) { exit 3 }
      exit 1
    }
    $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][HarnessforceCred+CREDENTIAL])
    Out-Text (Read-Blob $cred)
    [HarnessforceCred]::CredFree($ptr)
  }
  'set' {
    $bytes = [Text.Encoding]::Unicode.GetBytes([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Secret)))
    $blob = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blob, $bytes.Length)
    $cred = New-Object HarnessforceCred+CREDENTIAL
    $cred.Type = $GENERIC; $cred.TargetName = $Target; $cred.UserName = $User
    $cred.CredentialBlobSize = $bytes.Length; $cred.CredentialBlob = $blob; $cred.Persist = 3
    $ok = [HarnessforceCred]::CredWriteW([ref]$cred, 0)
    [Runtime.InteropServices.Marshal]::FreeHGlobal($blob)
    if (-not $ok) { exit 1 }
  }
  'delete' {
    if (-not [HarnessforceCred]::CredDeleteW($Target, $GENERIC, 0)) {
      if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 1168) { exit 0 }
      exit 1
    }
  }
  'list' {
    $count = 0; $ptr = [IntPtr]::Zero
    if (-not [HarnessforceCred]::CredEnumerateW('*.${KEYCHAIN_SERVICE}', 0, [ref]$count, [ref]$ptr)) {
      if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 1168) { exit 0 }
      exit 1
    }
    for ($i = 0; $i -lt $count; $i++) {
      $item = [Runtime.InteropServices.Marshal]::ReadIntPtr($ptr, $i * [IntPtr]::Size)
      $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($item, [type][HarnessforceCred+CREDENTIAL])
      if ($cred.Type -ne $GENERIC) { continue }
      Out-Text $cred.TargetName
      Out-Text (Read-Blob $cred)
    }
    [HarnessforceCred]::CredFree($ptr)
  }
}
exit 0
`;

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const fromBase64 = (line: string) =>
	Buffer.from(line, "base64").toString("utf8");

// 標準入力へ渡す1行。PowerShellは`-Command -`の標準入力を行ごとに実行するため、scriptをbase64にして1行で評価させる。
// 値はscriptの変数としてbase64で埋め込み、引用符の扱いに依らない。秘密は引数に載らない。
export function powershellInput(
	op: "get" | "set" | "delete" | "list",
	account: string,
	secret = "",
): string {
	const preamble = [
		`$Op = '${op}'`,
		`$Target = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(windowsTarget(account))}'))`,
		`$User = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(account)}'))`,
		`$Secret = '${base64(secret)}'`,
	].join("\n");
	return `Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(`${preamble}\n${SCRIPT}`)}')))\n`;
}

export const POWERSHELL_ARGS = [
	"-NoProfile",
	"-NonInteractive",
	"-Command",
	"-",
];

export function createWindowsStore(options: {
	// PowerShellの絶対path。使えなければundefined（correlation.md「keychainの読み書きの手段」）。
	powershell: () => Promise<string | undefined>;
	run: RunCommand;
}): WindowsStore {
	const invoke = async (
		op: "get" | "set" | "delete" | "list",
		account: string,
		timeoutMs: number,
		secret?: string,
	) => {
		const file = await options.powershell();
		if (!file) throw new Error("PowerShell is unavailable");
		const result = await options.run(file, POWERSHELL_ARGS, {
			timeoutMs,
			input: powershellInput(op, account, secret),
		});
		if (result.code !== 0 && !(op === "get" && result.code === NOT_FOUND))
			throw new Error(`credential ${op} failed: ${result.stderr.trim()}`);
		return result;
	};
	const lines = (stdout: Buffer) =>
		stdout
			.toString("utf8")
			.split(/\r?\n/)
			.filter((line) => line.length > 0);

	return {
		async get(account, timeoutMs) {
			const result = await invoke("get", account, timeoutMs);
			if (result.code === NOT_FOUND) return undefined;
			const [line] = lines(result.stdout);
			if (line === undefined) throw new Error("credential get printed nothing");
			return fromBase64(line);
		},
		async set(account, secret, timeoutMs) {
			await invoke("set", account, timeoutMs, secret);
		},
		async delete(account, timeoutMs) {
			await invoke("delete", account, timeoutMs);
		},
		async list(timeoutMs) {
			const output = lines((await invoke("list", "", timeoutMs)).stdout);
			const items: KeychainItem[] = [];
			const suffix = `.${KEYCHAIN_SERVICE}`;
			for (let i = 0; i + 1 < output.length; i += 2) {
				const target = fromBase64(output[i] ?? "");
				if (!target.endsWith(suffix)) continue;
				items.push({
					account: target.slice(0, -suffix.length),
					secret: fromBase64(output[i + 1] ?? ""),
				});
			}
			return items;
		},
	};
}
