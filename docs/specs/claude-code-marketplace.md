# The Claude Code marketplace

`.claude-plugin/marketplace.json` is the `harnessforce-agent` marketplace for Claude Code. Claude Code on a
computer, claude.ai's sync, and Claude Code cloud sessions (which install what claude.ai synced) all read it.

## Decisions

- **Each plugin's source is a relative path to its folder in this repository**:
  `./distribution/harnessforce` and `./distribution/harnessforce-mcp`, the committed build output
  (`scripts/write-distribution.mjs`).
  - Why: claude.ai's sync refused both plugins while their sources were `git-subdir` with the release tag as
    `ref` (`@harnessforce/claude-code-plugin@0.16.0`), and cloud sessions stayed on 0.14.0, the last version
    whose source was `npm`. The documentation does not say which part was refused (see
    [the references](../references/claude-plugin-sources.md)). A relative path is the form claude.ai documents
    for plugins in the marketplace's own repository, and it has neither a source type nor a `ref` to refuse.
  - Why not `npm`: organization sync and the directory do not accept `npm` sources.
- **A relative source has no version.** It reads the folder at the same commit as the marketplace file, so
  the marketplace at a release tag installs that release, and pinning a device to a tag keeps working.
  `scripts/write-marketplace-versions.mjs` writes versions only into `npm` sources (the Codex marketplace).

- **Each plugin carries its listing icon**, the Harnessforce mark, as a square PNG of 512 to 2048 px under
  2 MB: `assets/icon.png`, named by the manifest's `icon` field, in `harnessforce-mcp`, and
  `.claude-plugin/icon.png` in `harnessforce`.
  - Why: the directory does not accept SVG, and it takes the icon only the first time a plugin is saved or
    submitted in the developer portal, so the icon has to be in the plugin before that.
- **`distribution/harnessforce-mcp` holds only what Claude Code or the directory reads**:
  `.claude-plugin/plugin.json`, `.mcp.json`, `assets/icon.png`, `README.md` and `LICENSE`. The manifest names
  `.mcp.json` in `mcpServers`, and has only fields of the
  [plugin manifest reference](https://code.claude.com/docs/en/plugins-reference). The Codex files are only in
  the npm package, which is what Codex installs.
  - Why: the directory's validation of this folder at commit `cd957bf6` blocked the submission over files
    and fields it does not expect. Its two messages are not in the public documentation, so the folder keeps
    nothing whose reader is not documented.

## What this gives up

With `git-subdir` and the tag as `ref`, the marketplace on `main` installed the last release. With a relative
path, it installs `distribution/` on `main`. Pull requests that change the plugin rebuild `distribution/`
with the version unchanged, so between such a merge and the next release, Claude Code and claude.ai can install
code that `main`'s CI tested but that the `Release` workflow's real-agent egress check has not yet run on, under
the previous version number. This was chosen because the plugins otherwise do not reach claude.ai or cloud
sessions at all.

## Invariants

- Every source in `.claude-plugin/marketplace.json` is `./distribution/<plugin name>` (`tests/plugin.test.ts`).
- No source carries a version or a `ref`.
