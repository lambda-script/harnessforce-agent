# Verifying the CLI by running it

How to see a change to `harnessforce` work in the real CLI without touching your own login, keychain or
Workspace. [`.claude/verification.json`](../../.claude/verification.json) points agents here.

**Do not run `packages/cli/dist/bin.js` in your own home, not even with `--version`.** Every command may
rewrite the fixed CLI location (`~/.local/share/harnessforce`) that your agents' hooks start, and the
published build reads your OS keychain. Use the two entries below: they run the same source with a file as
the keychain, a separate home, and a default connection (`http://127.0.0.1:9`) that nothing answers.

## Launch

`claude` and `codex` must be on `PATH`; neither needs a login.

```sh
HARNESSFORCE_BUILD_URL=http://localhost:3000 pnpm build
pnpm --filter @harnessforce/cli exec vitest run --config vitest.egress.config.ts login.real
```

The second command builds the isolated CLI (`packages/cli/egress-dist`) and logs it in, twice, to a
Harnessforce stand-in on this machine. Run both again after every change to the source.

## Doctor

```sh
git rev-parse HEAD && git status --short   # the commit the build came from, with no uncommitted change
packages/cli/test/egress/real/isolated-cli.sh .verification/home --version
```

The version must be the one in `packages/cli/package.json`.

## Drive

| What changed | Command |
| --- | --- |
| `login`, and the files it writes | `pnpm --filter @harnessforce/cli exec vitest run --config vitest.egress.config.ts login.real` |
| What leaves the machine: hooks, forwarder, `allow`, `otel-headers`, sending settings | `pnpm egress:real` (starts the real Claude Code and Codex against local stand-ins) |
| Commands that need no login: `--help`, `config`, `check`, `status`, `top`, `logout`, argument errors | `packages/cli/test/egress/real/isolated-cli.sh .verification/home <command>` |

- For a screen that asks questions or redraws (`top`, for example), start `isolated-cli.sh` through the
  `drive-terminal.sh` of lambda-harness.
- `isolated-cli.sh` has no server to log in to. For behavior after a login that no test covers, add a
  `packages/cli/test/egress/real/*.real.ts` test: `realDevice` gives it a logged-in home and the requests
  the server received.
- `login` may look up the latest plugin release on `registry.npmjs.org` and `api.github.com`,
  without credentials. On Linux, `unshare -rn sh -c 'ip link set lo up; <command>'` runs the `login.real`
  test and `isolated-cli.sh` with no network but this machine. Do not run `pnpm egress:real` that way: the
  real Claude Code does not finish and its tests time out.

## Evidence

Keep the output and exit code of each command under `.verification/evidence/`, which Git ignores.

## Cleanup

`rm -rf .verification/home`. The tests remove their own homes.
