# OpenAI plugin directory の package の決まり

取得日: 2026-12-29

目的: [申請用の package](../runbooks/codex-directory-submission.md) が満たす外部の決まりと出典を残す。
`tests/build-codex-directory.test.ts` はこの値を固定する。

cloud の session の network が developers.openai.com を許可していなかったため、下の値は公式の page を対象にした
web 検索の抜粋と要約で読んだ。page の全文は読んでいない。申請の画面が違う値を示したら、画面に従ってこの文書を直す。

出典の略記:

- `sub` = <https://developers.openai.com/plugins/deploy/submission>
- `err` = <https://developers.openai.com/plugins/deploy/submission-errors>
- `build` = <https://developers.openai.com/plugins/build/plugins>

## package の形

| 決まり | 出典 |
| --- | --- |
| manifest は package の root の `plugin.json`（`$schema` は `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`）。listing の値は `extensions.com.openai.interface` に置く。`.codex-plugin/plugin.json` は互換の形として残る | `build`、`sub` |
| MCP server は root の `mcp.json` に置き、`type` は `streamable-http`、OAuth の設定は server の `extensions.com.openai.auth` | `build`、`sub` |
| `oauth` は `authorizationUrl`、`tokenUrl`、`client.mode`（`provided`、`dcr`、`cimd`）が要る。`cimd` と `dcr` の client には client の認証情報を入れない | `build`、`err` |
| lifecycle の hook か app の参照（`apps`、`.app.json`）を持つ package は申請できない | `sub` |
| 公開する remote MCP は、API key、固定の bearer token、空でない `headers` を使えない | `sub` |

## 値の上限

| 値 | 申請の最終の上限 | 出典 |
| --- | --- | --- |
| `name` | 64 文字。小文字、数字、hyphen | `sub`、`err` |
| `version` | semantic versioning | `err` |
| `description` | 1,024 文字 | `err` |
| `keywords` | 25 個 | `err` |
| `displayName`、`shortDescription` | 30 文字、1 行 | `sub`、`err` |
| `longDescription` | 4,000 文字 | `sub` |
| `developerName` | 80 文字 | `sub`、`err` |
| `defaultPrompt` | 3 個、各 128 文字。MCP server の `@` の指定は不可 | `sub`、`err` |
| website、support、privacy、terms の URL | 4 つとも必須。HTTPS、認証情報なし、1,024 文字 | `sub`、`err` |
| `logo`、`composerIcon` | 必須。正方形、PNG、JPEG、WebP、SVG、48〜4096 px、5 MiB | `err` |

## 審査

| 決まり | 出典 |
| --- | --- |
| 確認済みの個人か組織の名前で申請し、Apps Management の Write の権限が要る | `sub` |
| 全 tool に `readOnlyHint`、`openWorldHint`、`destructiveHint` と、それぞれの理由が要る | `sub` |
| domain の確認: 画面が出す token を `/.well-known/openai-apps-challenge` がそのまま返す | `sub` |
| sample data を持つ審査用の account。MFA、email と SMS の code、magic link、private network を要さない | `sub` |
| 動く例 5 件と断る例 3 件、録画の URL、release notes | `sub` |

## 無いもの

取得日の検索では、package の upload、申請、公開を行う API は `sub` と `err` に見つからなかった。画面の操作だけを前提にする。
