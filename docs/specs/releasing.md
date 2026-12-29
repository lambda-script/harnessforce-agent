# Releases

This repository publishes a contract, `@harnessforce/semconv`, and the clients that send by it:
`@harnessforce/cli` and the plugins. The Harnessforce service reads the contract from npm too. How to run a release
is in [the runbook](../runbooks/releasing.md).

## Decisions

- **semconv has its own release pull request and its own publish job.**
  - Why: adding a type or a schema changes no client's behavior, but the service cannot start accepting it until it
    is on npm. In one shared release, a schema waited for the CLI and the plugins to be ready.
- **A semconv release does not bump the CLI or the plugins.** The CLI depends on an exact semconv version, so a CLI
  already on npm keeps the version it was tested with, and the next CLI release picks up the new one.
- **The CLI and the plugins are published only when `main`'s semconv is on npm**: its version is published and no
  semconv changeset is pending. Their pull request exists meanwhile, marked `[WIP]`.
  - Why: the CLI loads semconv from npm at run time, but `main`'s tests run against the semconv source. Publishing
    against an older semconv could ship a CLI that does not start.
  - Why every pending semconv changeset counts, even one the CLI does not use: whether the CLI depends on it cannot
    be told from the changesets, and releasing semconv first is cheap.
- **The real-agent egress check gates the CLI and the plugins, not semconv.**
  - Why: the check observes what leaves a machine when the real agents run with the CLI and the plugins. semconv
    holds types and schemas and sends nothing, and its release puts no new CLI or plugin on a machine. The next
    release of the CLI and the plugins runs the check with that semconv.
  - [The path check and the staging check](./release-checks.md) run in the same job, so they gate the same release.
- **Both jobs are in `release.yml` and run in the `release` environment.** npm's trusted publisher accepts only
  that workflow file and that environment.
- **A release that publishes keeps the
  [Codex directory package](../runbooks/codex-directory-submission.md) as an artifact of its run.**
  - Why: OpenAI's public documentation shows no API to upload or publish it, so a person uploads the ZIP of the
    released version.

## Invariants

- A release pull request changes the versions of semconv, or of the CLI and the plugins, never both, and leaves the
  other release's changesets in place.
- A pending changeset of one release does not stop the other's pull request from being opened or updated, and a
  pending CLI or plugin changeset does not stop semconv from being published.
- A changeset names semconv or the other packages, not both. The workflow stops on one that does.
- In one run, semconv is published before the CLI and the plugins.

## Not covered

- Which semconv versions the service accepts from older clients. The Harnessforce specification owns that
  ("Client updates").
