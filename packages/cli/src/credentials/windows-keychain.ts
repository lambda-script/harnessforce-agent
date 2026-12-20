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

// scriptは$Op、$Target、$Userを受け取り、setでは標準入力の1行目から秘密（base64のUTF-8）を読む。
// 結果は`>`に続くbase64のUTF-8で1行ずつ書く。
// `>`は、hostが同じ行の前に書く制御文字と、空の値の行を、値と見分けるためである。
// `Add-Type`は起動のたびにC#をcompileし、CIのWindowsでは1回の操作が30秒を超えた。compileを要さない
// Reflection.EmitでP/Invokeを定義し、CREDENTIALWはmarshalせずにoffsetで読み書きする。
// cmdletは1つも呼ばない。最初のcmdlet（`New-Object`も含む）はmoduleの自動読み込みを起こし、CIのWindowsでは
// その準備（"Preparing modules for first use."）に毎回約17秒かかった。PowerShellの起動とCredential Managerの
// 呼び出しは合わせて1秒に満たない。自動読み込みは止め、cmdletが紛れ込めば遅くならずに失敗させる。
// CRED_PERSIST_ENTERPRISEは前の版と同じ保存の範囲。
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$Dll = 'Advapi32.dll'
$Marshal = [Runtime.InteropServices.Marshal]
$name = [Reflection.AssemblyName]::new('HarnessforceCred')
$module = [Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly($name, 'Run').DefineDynamicModule('HarnessforceCred')
$builder = $module.DefineType('HarnessforceCred', 'Public,Class')
$dllImport = [Runtime.InteropServices.DllImportAttribute]
$fields = [Reflection.FieldInfo[]]@($dllImport.GetField('SetLastError'), $dllImport.GetField('CharSet'))
# DefinePInvokeMethodは.NET（PowerShell 7）でDllImportのSetLastErrorを落とすため、DefineMethodとDllImportの属性で定義する。
function Add-Native([string]$entry, [type]$returns, [type[]]$parameters) {
  $method = $builder.DefineMethod($entry, 'Public,Static,PinvokeImpl', $returns, $parameters)
  $method.SetCustomAttribute([Reflection.Emit.CustomAttributeBuilder]::new($dllImport.GetConstructor([type[]]@([string])), [object[]]@($Dll), $fields, [object[]]@($true, [Runtime.InteropServices.CharSet]::Unicode)))
  $method.SetImplementationFlags('PreserveSig')
}
$IntRef = [int].MakeByRefType()
$PtrRef = [IntPtr].MakeByRefType()
Add-Native 'CredReadW' ([bool]) @([string], [int], [int], $PtrRef)
Add-Native 'CredWriteW' ([bool]) @([IntPtr], [int])
Add-Native 'CredDeleteW' ([bool]) @([string], [int], [int])
Add-Native 'CredEnumerateW' ([bool]) @([string], [int], $IntRef, $PtrRef)
Add-Native 'CredFree' ([void]) @([IntPtr])
$Native = $builder.CreateType()
# CREDENTIALWのoffset。FILETIMEは4 byteの境界に並ぶ。
if ([IntPtr]::Size -eq 8) { $O = @{ Type = 4; Target = 8; BlobSize = 32; Blob = 40; Persist = 48; User = 72; Size = 80 } }
else { $O = @{ Type = 4; Target = 8; BlobSize = 24; Blob = 28; Persist = 32; User = 48; Size = 52 } }
function Out-Text([string]$text) { [Console]::Out.WriteLine('>' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))) }
function Read-Blob([IntPtr]$cred) {
  $size = $Marshal::ReadInt32($cred, $O.BlobSize)
  $bytes = [byte[]]::new($size)
  if ($size -gt 0) { $Marshal::Copy($Marshal::ReadIntPtr($cred, $O.Blob), $bytes, 0, $size) }
  [Text.Encoding]::Unicode.GetString($bytes)
}
$GENERIC = 1
# PowerShellは文の間に自身のP/Invokeで最後のerrorを上書きしうるため、呼び出しと同じ式で読む。
$NOT_FOUND = 1168
switch ($Op) {
  'get' {
    $ptr = [IntPtr]::Zero
    $ok, $err = $Native::CredReadW($Target, $GENERIC, 0, [ref]$ptr), $Marshal::GetLastWin32Error()
    if (-not $ok) {
      if ($err -eq $NOT_FOUND) { exit 3 }
      exit 1
    }
    Out-Text (Read-Blob $ptr)
    $Native::CredFree($ptr)
  }
  'set' {
    $bytes = [Text.Encoding]::Unicode.GetBytes([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())))
    $cred = $Marshal::AllocHGlobal($O.Size)
    $blob = $Marshal::AllocHGlobal([Math]::Max($bytes.Length, 1))
    $target = $Marshal::StringToHGlobalUni($Target)
    $user = $Marshal::StringToHGlobalUni($User)
    try {
      for ($i = 0; $i -lt $O.Size; $i += 4) { $Marshal::WriteInt32($cred, $i, 0) }
      if ($bytes.Length -gt 0) { $Marshal::Copy($bytes, 0, $blob, $bytes.Length) }
      $Marshal::WriteInt32($cred, $O.Type, $GENERIC)
      $Marshal::WriteIntPtr($cred, $O.Target, $target)
      $Marshal::WriteInt32($cred, $O.BlobSize, $bytes.Length)
      $Marshal::WriteIntPtr($cred, $O.Blob, $blob)
      $Marshal::WriteInt32($cred, $O.Persist, 3)
      $Marshal::WriteIntPtr($cred, $O.User, $user)
      $ok = $Native::CredWriteW($cred, 0)
    } finally {
      $Marshal::FreeHGlobal($cred); $Marshal::FreeHGlobal($blob); $Marshal::FreeHGlobal($target); $Marshal::FreeHGlobal($user)
    }
    if (-not $ok) { exit 1 }
  }
  'delete' {
    $ok, $err = $Native::CredDeleteW($Target, $GENERIC, 0), $Marshal::GetLastWin32Error()
    if (-not $ok) {
      if ($err -eq $NOT_FOUND) { exit 0 }
      exit 1
    }
  }
  'list' {
    $count = 0; $ptr = [IntPtr]::Zero
    $ok, $err = $Native::CredEnumerateW('*.${KEYCHAIN_SERVICE}', 0, [ref]$count, [ref]$ptr), $Marshal::GetLastWin32Error()
    if (-not $ok) {
      if ($err -eq $NOT_FOUND) { exit 0 }
      exit 1
    }
    for ($i = 0; $i -lt $count; $i++) {
      $item = $Marshal::ReadIntPtr($ptr, $i * [IntPtr]::Size)
      if ($Marshal::ReadInt32($item, $O.Type) -ne $GENERIC) { continue }
      Out-Text ($Marshal::PtrToStringUni($Marshal::ReadIntPtr($item, $O.Target)))
      Out-Text (Read-Blob $item)
    }
    $Native::CredFree($ptr)
  }
}
exit 0
`;

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const fromBase64 = (line: string) =>
	Buffer.from(line, "base64").toString("utf8");

// scriptは`-EncodedCommand`で引数に載せ、秘密だけを標準入力で渡す。秘密はargvに載らない。
// `-Command -`で標準入力からscriptを読ませると、CIのWindows PowerShell 5.1ではscriptの中身に依らず1回の操作が
// 10秒を超えて終わらなかった。引数でscriptを渡す他の起動（agent-process.ts、forward/launch.ts）は同じrunnerで数秒内に終わる。
// 値はscriptの変数としてbase64で埋め込み、引用符の扱いに依らない。
export function powershellArgs(
	op: "get" | "set" | "delete" | "list",
	account: string,
): string[] {
	const preamble = [
		`$Op = '${op}'`,
		`$Target = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(windowsTarget(account))}'))`,
		`$User = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(account)}'))`,
	].join("\n");
	return [
		"-NoProfile",
		"-NonInteractive",
		"-EncodedCommand",
		Buffer.from(`${preamble}\n${SCRIPT}`, "utf16le").toString("base64"),
	];
}

const powershellInput = (secret: string) => `${base64(secret)}\n`;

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
		const result = await options.run(file, powershellArgs(op, account), {
			timeoutMs,
			input: secret === undefined ? "" : powershellInput(secret),
		});
		if (result.code !== 0 && !(op === "get" && result.code === NOT_FOUND))
			throw new Error(`credential ${op} failed: ${result.stderr.trim()}`);
		return result;
	};
	const lines = (stdout: Buffer) =>
		stdout
			.toString("utf8")
			.split(/\r?\n/)
			.filter((line) => line.includes(">"))
			.map((line) => line.slice(line.lastIndexOf(">") + 1));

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
