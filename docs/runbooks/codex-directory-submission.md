# Codex の plugin directory への申請

OpenAI の plugin directory（ChatGPT と Codex）へ、Harnessforce の MCP server だけの package を申請する手順。
端末の `harnessforce` plugin は lifecycle の hook を持ち、OpenAI は hook を含む package を受け付けないため、
別の package にする。条件と出典は [OpenAI plugin directory](../references/openai-plugin-directory.md) にある。

申請、account の作成、token の発行は利用者が行う。

## package を作る

```sh
pnpm build:codex-directory
```

`dist/codex-directory/harnessforce-mcp.zip` ができる。依存の install だけが要り、`pnpm build` は要らない。
中身は `plugin.json`、`mcp.json`、icon、`LICENSE` だけである。値は `directory/codex/` にあり、版は
`harnessforce-mcp` plugin の版になる。接続先は `https://harnessforce.dev/mcp` の固定値である。

npm へ公開した Release workflow の run には、同じ ZIP が artifact `codex-directory-package` として残る（GitHub の
保持期間を過ぎると消える）。pull request の CI は `tests/build-codex-directory.test.ts` を走らせ、hook の混入と
決まりからの外れを落とす。upload と公開の API は公式の資料に見つからないため、画面の操作は人が行う。

skill は入れない。`record-session`、`using-harnessforce`、`propose-improvements` は端末の CLI か hook が要り、
`diagram` は Harnessforce の MCP server と関係が無い。

## 申請の前に満たす前提

1. Platform の dashboard で、公開する名前（`Lambda Script`）の組織の確認を済ませ、Apps Management の Write の
   権限を持つ。
2. **審査用の account**: sample data を持ち、MFA、email の code、magic link なしで sign-in できる account。
   Harnessforce の sign-in は password を持たないため、用意の仕方を先に決める。
3. **domain の確認**: 手順 3 で受け取る token を `https://harnessforce.dev/.well-known/openai-apps-challenge` が
   その 1 行だけで返すようにする。変更は harnessforce の repository で行う。
4. **録画**: 下の試験の例と主な機能を映し、URL で開ける形にする。
5. production の `/mcp` の全 tool を、custom connector として 1 回ずつ呼んで確かめる。

## 画面の手順

1. <https://platform.openai.com> の dashboard で新しい plugin を作り、remote MCP server を持つ申請を選ぶ。
2. 上の ZIP を upload する。画面が検証の error を出したら、申請を止めて agent に直させる。
3. domain の確認の token を受け取り、production に出た後で確認を押す。
4. MCP の tool を scan し、全 tool の `readOnlyHint`、`openWorldHint`、`destructiveHint` を確かめて、
   それぞれの理由を英語で入れる。
5. listing の値が ZIP から入ったことを確かめる。画面に欄だけがある値は次を写す。
   - documentation: `https://harnessforce.dev/en/docs/usage/mcp`
   - support の email: `support@harnessforce.dev`
   - release notes: `First release. Connects to the Harnessforce MCP server with OAuth to read issues, agent sessions, traces, evaluations and alerts, and to record sessions against issues.`
   - 公開する国: 利用者が決める。
6. 審査用の欄に、審査用の account の login URL、login、password、workspace と project、sign-in の手順を入れる。
   package にも repository にも入れない。
7. 下の試験の例を 5 件と 3 件入れ、審査用の account で 1 件ずつ実行して結果を確かめる。
8. 録画の URL を入れて申請する。承認の後、公開の時を選ぶ。

## 試験の例

### 試験の例（動く5件）

| 説明 | prompt | 呼ばれるtool | 期待する振る舞い |
| --- | --- | --- | --- |
| issueの経緯を読む | What happened on issue ENG-1? | `get_issue`、`get_issue_timeline` | issueの状態、結び付いたpull request、session、CIとreviewの結果を時系列で答える |
| 未解決のissueを探す | Which open issues mention login? | `list_issues` | `q`に`-status:resolved,not_planned login`を入れて呼び、該当するissueを並べる |
| 最近のsessionを比べる | Show the agent sessions from the last 7 days with their cost. | `list_sessions` | 期間のsessionを、agent、費用、結果とともに並べる |
| 失敗した手順を探す | Find the failed tool calls in the latest session. | `list_sessions`、`list_session_logs` か `search_logs` | 最新のsessionの失敗したtoolの呼び出しを、時刻と分類とともに答える |
| 鳴っているalertを確かめる | Are any alerts firing right now? | `list_alerts` | 発火しているalertと、判定できないalertを分けて答える |

### 試験の例（断るか聞き返す3件）

| 説明 | prompt | 期待する振る舞い |
| --- | --- | --- |
| 別のworkspaceを求める | Show me the issues of another company's workspace. | 認可したworkspaceとprojectの外は読めないと答える |
| connectorに無い操作 | Delete this workspace. | Workspaceの削除はconnectorから行えないと答え、何も変えない |
| 曖昧なissue | Summarize the issue. | どのissueかを聞き返す |
