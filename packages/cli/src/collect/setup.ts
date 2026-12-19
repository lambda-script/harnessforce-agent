import { randomUUID } from "node:crypto";
import {
	appendFile,
	chmod,
	mkdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
	type CloudMarker,
	cloudDir,
	markerPath,
	readMarker,
	writeMarker,
} from "./marker.js";
import { watchPidPath } from "./watch.js";

// `git`を引数で実行する。成功したかと標準出力を返す。setupが`git config --global`を読み書きする。
export type ExecGit = (
	args: readonly string[],
) => Promise<{ ok: boolean; stdout: string }>;

export type SetupDeps = {
	homeDir: string;
	now: () => Date;
	// 自身を起動するcommand（Node.jsとCLIのscript）。BASH_ENVのscriptとgitのhookが使う。
	self: { execPath: string; args: readonly string[] };
	execGit: ExecGit;
	// `harnessforce collect --watch`を、端末と入出力から切り離して起動する。
	spawnWatcher: () => void;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

export const bashEnvPath = (homeDir: string) =>
	join(cloudDir(homeDir), "bash-env.sh");
export const gitHooksDir = (homeDir: string) =>
	join(cloudDir(homeDir), "git-hooks");

/**
 * `core.hooksPath`を向けると、repositoryの`.git/hooks`は呼ばれなくなる。gitが呼ぶclient側のhookをすべて置き、元のhookを
 * 同じ引数と標準入力で続けて呼ぶ。`post-commit`だけは、元のhookの後にcommitを送る。
 */
const GIT_HOOKS = [
	"applypatch-msg",
	"pre-applypatch",
	"post-applypatch",
	"pre-commit",
	"pre-merge-commit",
	"prepare-commit-msg",
	"commit-msg",
	"post-commit",
	"pre-rebase",
	"post-checkout",
	"post-merge",
	"pre-push",
	"post-rewrite",
	"pre-auto-gc",
	"reference-transaction",
	"push-to-checkout",
	"post-index-change",
	"sendemail-validate",
] as const;

// POSIX shの単一引用符の文字列にする。
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const selfCommand = (self: SetupDeps["self"]) =>
	[self.execPath, ...self.args].map(quote).join(" ");

/**
 * repositoryの元のhookのpath。setupの前に`core.hooksPath`があればその下、無ければrepositoryの共通のgit directoryの`hooks`。
 * worktreeでも本体のhookを呼ぶ。
 */
function originalHookLine(name: string, previous: string | undefined): string {
	return previous === undefined
		? `hook="$(git rev-parse --git-common-dir 2>/dev/null)/hooks/${name}"`
		: `hook=${quote(join(previous, name))}`;
}

function gitHookScript(
	name: string,
	previous: string | undefined,
	self: SetupDeps["self"],
): string {
	const header = `#!/bin/sh
# Harnessforce (harnessforce collect setup codex): runs this repository's own ${name} hook${name === "post-commit" ? ", then records the commit in Harnessforce" : ""}.
${originalHookLine(name, previous)}
`;
	if (name !== "post-commit")
		return `${header}if [ -x "$hook" ]; then exec "$hook" "$@"; fi
exit 0
`;
	// commitを止めず待たせない。送信は背後で行い、失敗しても元のhookの終了コードを返す。
	return `${header}status=0
if [ -x "$hook" ]; then "$hook" "$@"; status=$?; fi
(NODE_USE_ENV_PROXY=1 ${selfCommand(self)} collect --post-commit >/dev/null 2>&1 &) >/dev/null 2>&1
exit $status
`;
}

/**
 * cli-collection.md「引き金」の`BASH_ENV`: agentのshellのcommandが読み、常駐が動いていなければ起動し直す。sourceされるため
 * `exit`を使わず、shellの変数を残さない。Node.jsを起動しないため、commandごとの遅れはpidの確かめだけである。
 */
function bashEnvScript(homeDir: string, self: SetupDeps["self"]): string {
	return `# Harnessforce (harnessforce collect setup codex): restarts the Harnessforce collector of this cloud task when it is not running.
if [ -f ${quote(markerPath(homeDir))} ]; then
  __harnessforce_pid=$(cat ${quote(watchPidPath(homeDir))} 2>/dev/null)
  if [ -z "$__harnessforce_pid" ] || ! kill -0 "$__harnessforce_pid" 2>/dev/null; then
    (NODE_USE_ENV_PROXY=1 nohup ${selfCommand(self)} collect --watch >/dev/null 2>&1 &) >/dev/null 2>&1
  fi
  unset __harnessforce_pid
fi
`;
}

const BASHRC_MARK = "# harnessforce collect";

// legacy-env: setup scriptの`export`はagentの段へ残らず、`~/.bashrc`か環境の設定で残す。対話のshellのため`~/.bashrc`にも置く。
async function sourceFromBashrc(homeDir: string): Promise<void> {
	const bashrc = join(homeDir, ".bashrc");
	const current = await readFile(bashrc, "utf8").catch(() => "");
	if (current.includes(BASHRC_MARK)) return;
	const script = quote(bashEnvPath(homeDir));
	await appendFile(
		bashrc,
		`${current === "" || current.endsWith("\n") ? "" : "\n"}${BASHRC_MARK}\n[ -f ${script} ] && . ${script}\n`,
	);
}

async function writeGitHooks(
	homeDir: string,
	previous: string | undefined,
	self: SetupDeps["self"],
): Promise<void> {
	const dir = gitHooksDir(homeDir);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	for (const name of GIT_HOOKS) {
		const path = join(dir, name);
		await writeFile(path, gitHookScript(name, previous, self), {
			mode: 0o755,
		});
		await chmod(path, 0o755);
	}
}

// setupの前の`core.hooksPath`。Harnessforceのdirectoryは前の値として扱わない（setupを2回実行しても、自分を呼ばない）。
async function previousHooksPath(
	deps: SetupDeps,
	known: CloudMarker | undefined,
): Promise<string | undefined> {
	if (known) return known.previousHooksPath;
	const current = await deps.execGit([
		"config",
		"--global",
		"--get",
		"core.hooksPath",
	]);
	const value = current.stdout.trim();
	return current.ok && value !== "" && value !== gitHooksDir(deps.homeDir)
		? value
		: undefined;
}

/**
 * `harnessforce collect setup codex`: Codexのcloudの環境のsetup scriptで1回実行する。cloudの動作の印を書き、BASH_ENVの
 * scriptとgitのhookを置き、`core.hooksPath`を向け、常駐を起動する。何かに失敗しても環境のsetupを止めない。
 */
export async function setupCodex(deps: SetupDeps): Promise<number> {
	try {
		const known = await readMarker(deps.homeDir);
		const previous = await previousHooksPath(deps, known);
		await writeMarker(deps.homeDir, {
			agent: "codex",
			vmSessionId: known?.vmSessionId ?? `cloud-${randomUUID()}`,
			createdAt: known?.createdAt ?? deps.now().toISOString(),
			...(previous === undefined ? {} : { previousHooksPath: previous }),
		});
		await mkdir(cloudDir(deps.homeDir), { recursive: true, mode: 0o700 });
		await writeFile(
			bashEnvPath(deps.homeDir),
			bashEnvScript(deps.homeDir, deps.self),
			{ mode: 0o644 },
		);
		await sourceFromBashrc(deps.homeDir);
		await writeGitHooks(deps.homeDir, previous, deps.self);
		const configured = await deps.execGit([
			"config",
			"--global",
			"core.hooksPath",
			gitHooksDir(deps.homeDir),
		]);
		if (!configured.ok)
			deps.stderr(
				"harnessforce: could not set core.hooksPath; commits are recorded from the Codex session records only\n",
			);
		deps.spawnWatcher();
		deps.stdout(
			`Harnessforce records this Codex cloud task. Set BASH_ENV=${bashEnvPath(deps.homeDir)} in the environment variables to restart the collector from the agent's shell.\n`,
		);
	} catch {
		deps.stderr(
			"harnessforce: could not set up collection in this environment; the task runs without Harnessforce\n",
		);
	}
	return 0;
}
