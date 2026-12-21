# Plugin sources that Claude Code and claude.ai accept

External facts that [the Claude Code marketplace spec](../specs/claude-code-marketplace.md) relies on.
Each fact carries the date it was read and its source. When a source changes, update the value and the date.

| Fact | Read on | Source |
| --- | --- | --- |
| A plugin source is a relative path, `github`, `url`, `git-subdir`, `npm`, `archive` or `command`. `github`, `url` and `git-subdir` take `ref` ("a branch or tag") and `sha` ("a full 40-character lowercase commit SHA"). No restriction on the characters of `ref` is stated. | 2026-12-21 | <https://code.claude.com/docs/en/plugins/marketplace-reference.md> |
| Organization sync: "each plugin source must be of type `github`, `url`, or `git-subdir`, or a relative path that starts with `./`." `npm` is not in the list. | 2026-12-21 | <https://claude.com/docs/plugins/org-sync.md#plugin-sources-that-organization-sync-accepts> |
| Organization sync: "To include private plugins, place the plugin folders inside the marketplace repository and reference them with a relative path." | 2026-12-21 | <https://claude.com/docs/plugins/org-sync.md#plugin-sources-that-organization-sync-accepts> |
| Publishing through your own marketplace: the example entry is `{ "name": "deploy-helper", "source": "./" }`, the plugin in the marketplace's own repository. | 2026-12-21 | <https://code.claude.com/docs/en/plugins/publish.md> |
| The directory's submission form: "If the branch name contains a slash, type the name in this field or enter `owner/repo@branch` in **Repository**". | 2026-12-21 | <https://claude.com/docs/plugins/submit> |
| Cloud sessions: "To use a plugin in a cloud session, add it to your claude.ai account at claude.ai/customize/plugins, then start a new session." Plugins installed on a computer at user or local scope are not available there. | 2026-12-21 | <https://code.claude.com/docs/en/plugins/install.md> |

Not stated in any of these pages (read 2026-12-21): which plugin source types a marketplace that a person
adds to their own claude.ai account accepts, what the sync's "failed validation" checks, and whether a
`ref` that contains `@` or `/` is accepted.
