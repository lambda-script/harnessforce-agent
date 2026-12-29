# Releasing

Publishing to npmjs is disabled until the production domain is recorded in the Harnessforce
`docs/specs/infrastructure/environments.md` (the connection destination section) and the npm scope exists. Until the domain is
recorded, that spec keeps distributing the plugin and the CLI to the public out of scope.

## Enabling publishing (once)

1. Confirm the production domain is recorded in `environments.md`. Do not continue before it is.
2. Create the `@harnessforce` npm organization on npmjs.com.
3. The `Release` workflow authenticates to npm only through trusted publishing (OIDC); the repository
   holds no npm token. npm attaches a trusted publisher only to a package that already exists, so a
   maintainer with 2FA publishes each of `@harnessforce/semconv`, `@harnessforce/cli` and
   `@harnessforce/claude-code-plugin` once as a
   placeholder: from an empty directory holding only a `package.json` with that `name`, the version
   `0.0.0-bootstrap.0` and the same `repository` as `packages/<name>/package.json`, run
   `npm publish --access public`.
4. In repository Settings → Environments, create the `release` environment that the `Release` job runs in, and
   set its Deployment branches and tags to Selected branches and tags with the single branch rule `main`. Then
   attach the trusted publisher to each package, bound to that environment (npm 11.15.0 or later, 2FA required):
   `npm trust github @harnessforce/<name> --repository lambda-script/harnessforce-agent --file release.yml --environment release --allow-publish`
   npm then accepts only an OIDC token from `release.yml` running in the `release` environment, and GitHub runs
   that environment only from `main`, so a `release.yml` pushed to any other branch cannot publish. Do not attach
   a trusted publisher without `--environment release`, and do not widen the environment's branch rule.
5. The `Release` job opens the version pull request with a token of the org App `lambdascript-github-auth`
   (org secrets `GITHUBAPP_AUTH_APP_ID` and `GITHUBAPP_AUTH_APP_PRIVATE_KEY`), scoped to this repository's
   Contents and Pull requests. A pull request opened with `GITHUB_TOKEN` gets CI runs that wait for approval.
   An org owner gives the App Contents: Read and write and Pull requests: Read and write
   (Organization settings → Developer settings → GitHub Apps → `lambdascript-github-auth` → Permissions & events),
   then accepts the new permissions on the installation (Organization settings → GitHub Apps → Configure).
   The installation's repository access and both secrets must include this repository.
6. Do not set `HARNESSFORCE_BUILD_URL`. The `Release` workflow does not pass it, so the build bakes the
   production default `https://harnessforce.dev` into `@harnessforce/cli` and the plugin
   (`packages/cli/scripts/build-config.mjs`); a staging or local URL is for development builds only.
   `pnpm run release` runs `scripts/check-publish-build.mjs` between the build and `changeset publish`; it
   fails unless `packages/cli/dist/build-config.json` has `isDefault: true` and the plugin's `.mcp.json`
   defaults to `https://harnessforce.dev`, so a build with another connection URL is never published.
7. Confirm the packages do not expose `hf`. The Hugging Face CLI uses that name, so `packages/cli/package.json`
   lists only `harnessforce` in `bin`. `scripts/check-first-release.mjs` fails the `Release` workflow while an
   unpublished package still exposes `hf`.
8. `gh variable set NPM_PUBLISH_ENABLED --body true -R lambda-script/harnessforce-agent`
9. Re-run the latest `Release` workflow on `main`. It publishes 0.1.0 with provenance and fails
   unless `npm view @harnessforce/<name>@0.1.0 version` resolves for `semconv`, `cli` and `claude-code-plugin`.
   The Harnessforce spec (`semantic-conventions.md`) makes 0.1.0 the first published version, and the
   Harnessforce service switches to `@harnessforce/semconv` once 0.1.0 is on npm.
   Until `@harnessforce/<name>@0.1.0` is on npm, do not add a changeset for that package: the changes
   up to the first release are all part of 0.1.0. With no changeset pending, `changesets/action` publishes the
   version in `package.json` instead of opening a version pull request.
   `scripts/check-first-release.mjs` runs before `changesets/action` and fails the workflow when a
   package without 0.1.0 on npm is not at 0.1.0 or has a pending changeset.
10. Confirm the provenance badge on each package page on npmjs.com, then deprecate the placeholders:
   `npm deprecate @harnessforce/<name>@0.0.0-bootstrap.0 "placeholder for trusted publishing setup"`

## Every release

1. After the first release, each pull request that changes what users of `@harnessforce/cli`,
   `@harnessforce/semconv` or `@harnessforce/claude-code-plugin` see carries a changeset (`pnpm changeset`). Before it, see step 8 above. Private packages (`@harnessforce/agent-core`,
   `@harnessforce/test-support`) are never published and need none.
   Write a separate changeset for `@harnessforce/semconv`: one that names it together with another package stops
   the `Release` workflow until it is split in two.
2. Merging to `main` makes the `Release` workflow open or update up to two pull requests, one per release. Why
   they are separate is in [the release spec](../specs/releasing.md).

   | Pull request | Branch | Releases |
   | --- | --- | --- |
   | `chore: version semconv` | `changeset-release/semconv` | `@harnessforce/semconv` alone |
   | `chore: version packages` | `changeset-release/main` | `@harnessforce/cli` and the two plugins |

3. Merge `chore: version semconv` whenever its schemas are ready to be public, whatever is pending for the CLI and
   the plugins. A person merges it, because npm does not let a published version be replaced. The `semconv` job
   then publishes it and does not wait for the real-agent check.
4. While semconv has unreleased changes, the other pull request is titled `[WIP] chore: version packages`. Do not
   merge it: release semconv first, and the same `Release` run removes the `[WIP]`. If it was merged anyway, the
   `release` job stops before it publishes anything. Merge `chore: version semconv`, and that run publishes the CLI
   and the plugins after semconv. If the job stopped because the semconv version is not on npm, fix the `semconv`
   job and re-run the workflow.
5. Merging `chore: version packages` runs `pnpm run release` (`turbo run build && changeset publish`), which
   publishes the CLI and the plugins with provenance through trusted publishing.
   Before that job, and before the pull request is updated, the workflow runs `pnpm egress:real` (the
   `Egress (real agents)` workflow), so a failed run stops this release. It starts the real agents in a temporary
   home against a local receiver and fails when something a combination must not send leaves the machine. The same
   workflow runs every Monday with the latest agent versions, and on pull requests that change the egress tests:
   read a failed scheduled run before the next release.
   This pull request and the run that publishes it also check that production accepts every path the release sends
   to, and that staging accepts and returns what the packed CLI and plugin send
   ([Release checks](../specs/release-checks.md)). When the path check names a path, deploy the server that serves
   it to production, then re-run the failed job. Do not merge the version pull request around it. When the staging
   check says that staging refused `HARNESSFORCE_STG_API_TOKEN`, register a new one that meets
   [the conditions of the secret](../specs/release-checks.md#secrets); a token from `harnessforce login` does not.
6. Both jobs then run `scripts/verify-published.mjs`, which fails unless every published version
   resolves with `npm view <name>@<version> version`. A merged version pull request alone does not
   mean the release succeeded: check that the `Release` run is green.
7. After the `release` job, the `directory` job moves the branch the Claude plugin directory follows. If the run
   failed, see [When the branch did not move](#when-the-branch-did-not-move).

## The Claude plugin directory

The directory publishes `distribution/harnessforce` and `distribution/harnessforce-mcp` from the branch
`directory`, not from `main` ([why](../specs/releasing.md)). The `directory` job of `Release` creates the branch
and moves it after a successful release of the CLI and the plugins. The branch holds only `distribution/`. Do not
commit to it or merge it. The Claude Code marketplace of this repository still installs from `main`.

### The first submission (once, by a person)

The steps are those of [the submit page](https://claude.com/docs/plugins/submit). Do them after the first release
whose `directory` job passed, because the branch does not exist before that. You need a claude.ai account with a
connected GitHub account that has push access to this repository, and admin access for the webhook.

Open <https://claude.ai/directory/manage> and do these once for each of the two folders:

1. **Submit new** → **Plugin bundle**.
2. Source: repository `lambda-script/harnessforce-agent`, **Plugin path** `distribution/harnessforce` (then
   `distribution/harnessforce-mcp`), **Branch or tag** `directory`. Leave none of them empty: an empty branch
   follows `main`. **Validate**, and fix blocking findings in a pull request and a release.
3. Listing details, Data handling and Compliance: check what was read from `plugin.json` and the README, answer
   the questions and accept the acknowledgements.
4. Review and submit: under **How new versions reach the directory**, keep **GitHub push webhook**, turn on
   **Auto-publish passing versions**, then **Submit for review**.
5. On **Plugin submitted for review**, select **Set up push updates** to add the webhook. It can be added later
   from the listing's **Settings** tab, **Updates** → **Set up**.

On the **Settings** tab, confirm that **Tracked branch or tag** is `directory` and that **Publish new versions
automatically** is on. The repository and the folder cannot be changed after submitting; a wrong one needs a new
submission.

After the next release, the **Versions** tab lists a new commit of `directory`. If it does not, select **Check for
new commits**, and check the webhook's recent deliveries under the repository's Settings → Webhooks. A version that
is held or does not pass leaves the published one in place.

### When the branch did not move

It stays on the previous release while a release has not finished publishing.

- Use **Re-run failed jobs** on the `Release` run. It publishes what is missing and then moves the branch.
- **Re-run all jobs** does not move it once every version is on npm, because nothing is left to release. Then, on
  the released commit (the tag `@harnessforce/claude-code-plugin@<version>`), a maintainer runs
  `node scripts/publish-directory-branch.mjs`. It refuses while a version of that commit is not on npm.

## The plugin package

`@harnessforce/claude-code-plugin` is `plugins/harnessforce`. Its `publishConfig.directory` makes
`pnpm publish` pack `plugins/harnessforce/dist/npm`, the plugin build output, instead of the source
directory. That output holds no CLI tarball and no `bin`; its `/harnessforce:setup` installs
`@harnessforce/cli` from npm. The same build also writes `dist/marketplace`, the local marketplace form
that does bundle the tarballs (see [Building the local marketplace](./local-marketplace.md)); only
`dist/npm` is published.

`@harnessforce/claude-code-mcp-plugin` is `plugins/harnessforce-mcp`, the MCP server on its own, built and
published the same way. The two plugins are a changesets `fixed` group, so they always have the same
version; a changeset for `@harnessforce/claude-code-plugin` bumps both.

The marketplace definition for Codex (`.agents/plugins/marketplace.json`) installs both plugins from npm
at a fixed version: each source is `{"source": "npm", "package": "<package>", "version": "<version>"}`.
The one for Claude Code (`.claude-plugin/marketplace.json`) installs them from the folders
`distribution/harnessforce` and `distribution/harnessforce-mcp`, the committed build output, by relative
path: each source is `"./distribution/<plugin>"`. The directory listing and the organization sync (Sync from
GitHub) do not accept npm sources, and claude.ai's sync refused the earlier `git-subdir` sources with the
release tag as `ref`; see [the Claude Code marketplace spec](../specs/claude-code-marketplace.md).
`pnpm run version-packages` runs `scripts/write-marketplace-versions.mjs` after `changeset version`, then
builds and runs `scripts/write-distribution.mjs`, so `chore: version packages` writes the bumped versions
into the Codex marketplace and rebuilds `distribution/` with the new version, and `changeset publish` tags that commit
(`@harnessforce/claude-code-plugin@<version>`). `scripts/check-release-pr.mjs` accepts a change under
`distribution/` only when it replaces the old version with the new one and changes nothing else.
A relative source reads `distribution/` at the same commit as the marketplace, so the tag's marketplace
installs the version it was released with, which is what a device that pins the plugin to the tag installs.
`main`'s marketplace installs `distribution/` on `main`, which pull requests rebuild between releases.
Between the merge of the version pull request and the end of the `Release` run, the Codex marketplace on
`main` names a version npm does not have yet; if the run fails, revert the marketplace to the previous
version first. Do not point a source back at the source tree, and do not leave an npm source without a version.

After a release, check that claude.ai syncs it: [Checking the claude.ai sync](./claude-ai-sync.md).

### Adding `@harnessforce/claude-code-mcp-plugin` (once)

The package did not exist when publishing was enabled. Before the first release that contains it, a
maintainer with 2FA does steps 3 and 4 of [Enabling publishing](#enabling-publishing-once) for
`@harnessforce/claude-code-mcp-plugin`: publish the `0.0.0-bootstrap.0` placeholder with
`repository.directory` `plugins/harnessforce-mcp`, then attach the trusted publisher bound to the
`release` environment. `scripts/check-first-release.mjs` lets it start at the version of its `fixed`
group instead of 0.1.0, because `@harnessforce/claude-code-plugin` is already on npm. Without the
trusted publisher, `changeset publish` fails for it and `scripts/verify-published.mjs` fails the run.
