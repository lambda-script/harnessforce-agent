# Release checks

A release of the CLI and the plugin updates users' machines, which then send to the Harnessforce that is in
production at that moment. If the release sends to a path production does not serve, every updated machine fails
that request on every turn. These checks stop such a release without a person comparing the two sides.

## When they run

The `Egress (real agents)` workflow runs both checks when its caller passes `release-checks: true`:

- **On the release pull request** (`changeset-release/main`), as the `release-checks` job of `CI`. `ci-result`
  needs that job, and the `main` ruleset requires `ci-result`, so a failed check blocks the merge.
- **On `main`, before `Release` publishes the CLI and the plugins.** Production can change between the check on the pull request and the
  merge. A push with a changeset still pending publishes nothing, so it runs only the real-agent egress test;
  otherwise an ordinary merge would fail while the server is still being prepared.

## The test suites

macOS and Windows runners cost several times as much as Linux, and most diffs give the same result on every
system. So a pull request runs them only when its diff touches code whose result depends on the system, and
`Release` runs everything before it publishes.

| Changed files | Test suites |
| --- | --- |
| Only documents (`docs/`, the Markdown files at the root, the README and CHANGELOG of a package) | None. The checks that read those documents still run |
| Only files that no shipped code reads at run time (the root `tests/` and `scripts/`, `distribution/`, changesets, plugin evals, marketplace and lint settings) | The Ubuntu `check` job |
| Anything else, including a file no rule names | All of Linux: `check`, Node.js 24 and the Node.js 18 runtime |
| Code whose result depends on the system (below) | Linux, macOS and Windows |

Code depends on the system when it matches one of these. `scripts/check-scope.mjs` is where they are applied.

| Changed files | Why |
| --- | --- |
| JavaScript or TypeScript under `packages/` or `plugins/`, outside `test/`, that before or after the change contains `process.platform`, `win32`, `darwin`, `child_process`, a signal name, `chmod`, `symlink` or `execPath`, or imports `fs`, `path`, `os` or `net` | It branches on the system, starts a process, or handles paths, files, permissions or sockets, which differ between systems. Read from the content so that no list has to be kept by hand |
| A test file (`packages/*/test/`, `plugins/*/test/`) with one of those words, `execPath` excepted | It has lines that only one system runs, or behaves differently on it. Its imports of `fs` and `path` do not count: almost every test makes a temporary directory with them, so counting them would run all three systems for most diffs |
| A shell script (`*.sh`) under `packages/` or `plugins/` | Each system has its own shell |
| `credentials/` in the CLI, source and tests | Each system has its own keychain |
| `run/` and `forward/` in the CLI and `process/` in agent-core, source and tests | Processes, signals, ports and file locks |
| `plugins/*/build.mjs`, `plugins/*/hooks/`, `plugins/*/codex/` | What gets installed, and the commands an agent runs through the system's shell |
| `.node-version`, `.github/workflows/ci.yml` | They change what runs on every system |

Dependency manifests and the lockfile run Linux only: no published package has a native dependency. A difference
that these rules miss fails before publishing instead of on the pull request.

Static checks run on every pull request. A push to `main` does not run `CI`: it would repeat the tests of the
pull request, and nothing reaches npm without the run below.

On a push that can publish to npm (one of the two releases, semconv or the clients, has no pending changeset and
has a version that npm does not have), `Release` calls the `CI` workflow, which runs every check, including the
tests on macOS, Windows and Node.js 24. `@harnessforce/semconv`, the CLI and the plugins publish only after it
passed. When a run of `CI` started by hand already passed on the same commit, `Release` uses that result. Only
those runs count: a pull request run succeeds although it skipped suites. Start one with
`gh workflow run ci.yml --ref <branch>`.

## The path check

`scripts/check-ingest-paths.mjs` runs before the real agents start.

- **The paths are derived, never listed by hand.** They are the members of `IngestPath` in
  `packages/agent-core/src/ingest.ts`, plus every ingest path in the build output of the CLI and the plugin.
  The build output is needed because some requests (OTLP, recordings, analysis reports) do not use that type.
- **It sends `GET` with no body and no credentials.** Production answers 405 to a `GET` on a path it serves only
  for `POST`, and 404 on a path it does not have. Nothing is stored.
- **It first asks for a path that cannot exist** and fails unless the answer is 404. Without that, a server that
  answers every path alike would pass.
- **An answer that decides nothing is a failure**, after three attempts: a check that could not run has not passed.
- The output names each path production does not accept.

## The staging check

`packages/cli/test/egress/real/release.staging.ts` runs after `pnpm egress:real`, on the same temporary home,
real Claude Code and Codex, and model stand-in. It does not repeat that test: it adds what a local receiver
cannot show, whether a real server accepts and returns what was sent.

- **It runs what will be published.** The CLI and the plugin are packed from the commit and installed from the
  tarballs. Only the default connection differs: the build points to localhost, so nothing can reach production.
- **Login stays local; only ingest goes to staging.** The local stand-in issues synthetic keys and relays ingest
  requests to staging with the staging key. The agents, their settings and their logs never hold the real key.
- **It sends to every member of `IngestPath`.** A path that nothing was sent to is a failure, so a new path makes
  the check fail until the check exercises it. Staging must accept every item.
- **It reads back through `GET /api/v1/sessions`**, for up to two minutes, and fails unless every session it sent
  is listed. The public API returns sessions only, so for turns, waits, work locations, config snapshots and usage
  summaries the evidence is that staging accepted every item.
- **It sends no conversation text.** It uses the combination that turns content off, with a made-up repository.
- **It runs only where `CI` is `true`.** The packed CLI saves its key in the OS keychain, which must not be a
  user's own.

## Secrets

| Repository secret | What it must be |
| --- | --- |
| `HARNESSFORCE_STG_INGEST_KEY` | A user ingest key for a staging Workspace. Staging refuses session imports from a Workspace key |
| `HARNESSFORCE_STG_API_TOKEN` | A read token for the sessions of the same Workspace that Harnessforce issues for CI and that does not expire between releases |

A missing secret fails the check and names the secret. It is never skipped, and no value is printed.

**What `harnessforce login` stores cannot be the API token.** Its access token expires after 1 hour. Its refresh token
is replaced at every exchange, so a fixed secret would work once, and CI does not get the permission to rewrite its
own secrets. CI does not log in either: that needs a person in a browser, and staging challenges automated ones.

**Both secrets are registered before these checks become required.** Without a lasting token every release stops,
whatever it contains.

## Not covered

- A change that two pull requests break only together reaches `main` untested until the next publish or manual run.
- The Claude Code marketplace installs `distribution/` from `main`, not a release (see
  [the marketplace spec](./claude-code-marketplace.md)). A plugin change merged to `main` reaches those users before
  these checks run.
- Grok Build and Claude Code cloud sessions are not started. Their paths are still in the path check.
