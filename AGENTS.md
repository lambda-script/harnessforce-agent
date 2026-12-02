# AGENTS.md

Instructions for coding agents, such as Codex and Claude Code, that work in this repository. This is the
only instruction file: Claude Code reads `AGENTS.md` when a repository has no `CLAUDE.md` (Claude Code
2.1.277 or later), so the repository has no `CLAUDE.md` with a second copy.

- [CONTRIBUTING.md](CONTRIBUTING.md) is the source for how to change this repository: setup, the
  `HARNESSFORCE_BUILD_URL=http://localhost:3000 pnpm check` gate, test first, one problem per pull
  request, comments that explain why, Node.js 18 for the published packages, commit and branch names,
  and changesets.
- [docs/development.md](docs/development.md) maps the repository and explains how to point
  `harnessforce` at another environment.
- [README.md](README.md#architecture) explains how the plugin, the Codex configuration, the CLI and
  Harnessforce fit together.
- [docs/runbooks/](docs/runbooks/) holds the procedures for the local marketplace and releases.
- Comments and tests that cite a section such as `correlation.md「Codexのplugin」` refer to the
  Harnessforce product specification, which is not in this repository. A change that departs from it
  is agreed before it is implemented (see [CONTRIBUTING.md](CONTRIBUTING.md#before-you-start)).
