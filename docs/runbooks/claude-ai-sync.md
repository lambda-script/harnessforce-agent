# Checking the claude.ai sync

Claude Code cloud sessions install the plugins that claude.ai synced from the `harnessforce-agent`
marketplace, not the ones on a computer. A release reaches cloud sessions only when claude.ai's sync accepts
both plugins. Do this after every release, and after any change to `.claude-plugin/marketplace.json`
(see [the Claude Code marketplace spec](../specs/claude-code-marketplace.md)). An agent cannot open the
claude.ai pages; a person does steps 2 to 4.

1. Before merging, on the commit to be released:

   ```sh
   claude plugin validate .
   claude plugin validate distribution/harnessforce --strict
   claude plugin validate distribution/harnessforce-mcp --strict
   HOME="$(mktemp -d)" sh -c 'claude plugin marketplace add "$PWD" &&
     claude plugin install harnessforce@harnessforce-agent &&
     claude plugin install harnessforce-mcp@harnessforce-agent &&
     claude plugin list'
   ```

   Each `validate` prints `Validation passed`, both installs succeed, and `claude plugin list` shows both
   plugins with the version in `plugins/harnessforce/package.json`.
2. After the release (or the merge to `main`), open the `harnessforce-agent` marketplace in claude.ai's plugin
   settings (claude.ai/customize/plugins) and sync it.
3. The sync shows no failed plugins. A message such as "2 件のプラグインが検証に失敗しました" (two plugins
   failed validation) means the release does not reach cloud sessions: record the message and the source
   form in `docs/troubleshooting/`, and change the sources before the next release.
4. Start a new Claude Code cloud session and run `claude plugin list`. `harnessforce` and
   `harnessforce-mcp` show the released version. A session started before the sync keeps the old version.
