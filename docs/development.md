# Development

Requirements: Node.js from [`.node-version`](../.node-version) and pnpm (the version in `packageManager`,
for example through `corepack enable`).

```sh
pnpm install
HARNESSFORCE_BUILD_URL=http://localhost:3000 pnpm check
```

`pnpm check` runs lint (Biome), knip, typecheck, tests (Vitest) and build through Turborepo, as CI does.
`HARNESSFORCE_BUILD_URL` is the optional `apps/web` base URL baked into the CLI and the plugin as their
default; without it the build uses `https://harnessforce.dev`. `http://localhost:3000` is the value CI uses. CI also runs the tests on Node.js 24,
and on macOS and Windows when the diff touches code whose result depends on the system or before a publish (see
[Release checks](specs/release-checks.md#the-test-suites); `gh workflow run ci.yml --ref <branch>` runs
everything). It also runs the built CLI and hook on Node.js 18, and runs the Release workflow's
`pnpm run version-packages` on a throwaway changeset.

The table of preset defaults in `README.md`, `packages/cli/README.md` and `SECURITY.md` is generated from `packages/cli/src/config/presets.ts`. After changing a default, run `pnpm --filter @harnessforce/cli docs:defaults`; a test fails while a table differs from the code.

Turborepo runs at most a quarter of the logical processors' worth of packages at once (`concurrency` in `turbo.json`). Each Vitest
already starts about one worker per core, so more packages at once overload a small machine: on the 4-core Windows runner, three packages
at once kept the CPU at 100%, one `git` process in the `agent-core` tests took 158 ms instead of 69 ms, and tests passed the 5-second limit.
CI keeps this limit on every system. With two packages at once or six workers, the macOS tests ran up to 40 seconds faster but failed in some runs,
in tests that depend on wall-clock time or on the cleanup of a temporary directory.
CI splits the Windows tests over two runners with Vitest's `--shard`: they are the slowest job, and running the
tests, not preparing the runner, takes most of it. The `main` ruleset requires checks by job name, and a skipped
matrix job does not report its expanded name, so a job with a required name has no matrix:
`test (windows-latest, node from .node-version)` reports the result of the two shards.
The macOS tests start only after the `static` job (lint, knip, typecheck, build and the CLI contract scripts) passes, because a macOS
minute costs about ten Linux minutes and about two thirds of the failures of `pnpm check` in CI were in these checks.

| Path | Contents |
| --- | --- |
| `packages/*` | Workspace packages (see [Packages](../README.md#packages)) |
| `plugins/harnessforce` | Plugin source and its build (`build.mjs`) |
| `.claude-plugin/marketplace.json` | The `harnessforce-agent` marketplace for Claude Code |
| `.agents/plugins/marketplace.json` | The same marketplace for Codex, kept identical to the Claude Code one |
| `directory/codex/` | Source of the package for the [Codex plugin directory](runbooks/codex-directory-submission.md) |
| `scripts/` | Release and packaging scripts |
| `tests/` | Repository-wide contract tests |
| `docs/runbooks/` | Operator procedures |
| `AGENTS.md` | Pointers for coding agents (Codex and Claude Code) to this guide and CONTRIBUTING.md |

See [CONTRIBUTING.md](../CONTRIBUTING.md) before opening a pull request.

## Pointing `harnessforce` at another environment

Customers only use the production Harnessforce, so the override below is not in the usage that
`harnessforce` prints or in the user-facing READMEs. It is for developers and testers.

- `harnessforce login --url <base URL>` connects to another `apps/web` (`https:`, or `http:` for `localhost`,
  `127.0.0.1` and `[::1]`). The URL is recorded as `env.HARNESSFORCE_URL` in the Claude Code user
  settings and its origin is pinned in the keychain. `harnessforce login` then prints
  `Connecting to <URL> (not the default production endpoint)` before its success message; it prints nothing extra when the
  connection is the build default.
- `HARNESSFORCE_URL` in the environment overrides the recorded Read API base URL for `harnessforce run` and
  `harnessforce import`. The API token is still sent only to the origin pinned by `harnessforce login`.
- Neither moves the MCP server of the `harnessforce-mcp` plugin, which is `<HARNESSFORCE_BUILD_URL>/mcp`
  with no variable, because claude.ai does not expand variables in a plugin's `.mcp.json`. Instead, on a
  machine where `harnessforce login --url` chose another environment, `harnessforce login` and
  `harnessforce config set mcp on` leave the plugin off in Claude Code and add the MCP server `harnessforce`
  at `<base URL>/mcp` to the user scope with `claude mcp add --scope user`. They remove that server when the
  machine logs in to the build default again or turns the MCP server off. Codex already uses the URL
  `harnessforce login` writes to `config.toml`. A plugin built for the environment (see
  [Building the local marketplace](runbooks/local-marketplace.md)) points at it without the user scope server.
- The default connection is a build input: `HARNESSFORCE_BUILD_URL=<apps/web base URL> pnpm build`
  (`https://harnessforce.dev` when unset). The plugin build uses the same value for its MCP server URL. See
  [Building the local marketplace](runbooks/local-marketplace.md).
