// improvement-loop.md「送る値（固定語彙）」のカテゴリを判定する、公開の語彙リスト。
// analyzer_versionの一部であり、ここを変えたらanalyze.tsのANALYZER_VERSIONを上げる。
// 判定に使うpromptとcommandの本文は端末の外へ出ず、判定の結果の件数だけを送る。

// 内容を持たない続行の指示（`continue`）。NFKCで正規化し、小文字にして、末尾の句読点を除いた全体と比べる。
export const CONTINUE_PHRASES: ReadonlySet<string> = new Set([
	"continue",
	"go",
	"go ahead",
	"go on",
	"keep going",
	"proceed",
	"next",
	"yes",
	"y",
	"ok",
	"okay",
	"sure",
	"lgtm",
	"続けて",
	"続けてください",
	"続行",
	"続行して",
	"進めて",
	"進めてください",
	"お願いします",
	"はい",
	"うん",
	"いいよ",
	"どうぞ",
	"继续",
	"繼續",
	"请继续",
	"請繼續",
	"继续吧",
	"繼續吧",
	"好的",
	"好",
	"可以",
	"行",
	"是的",
	"嗯",
]);

const CI_TERM_SOURCE = "(?:\\bci\\b|github actions)";

// CIを指す語。単独ではCIの失敗の中継に数えない（"What is GitHub Actions?"）。
export const CI_TERM = new RegExp(CI_TERM_SOURCE, "i");

// 失敗を示す語。CIを指す語と同じ行で近くにあるときだけ`ci_relay`に当たる。言語ごとに間隔を変える。
const CI_FAILURE_WORDS = [
	{
		failure: "\\b(?:fail(?:ed|ing|ures?|s)?|red|broke|broken|errors?)\\b",
		gap: 40,
	},
	{ failure: "(?:落ち|失敗|エラー|こけ|コケ|通らな)", gap: 20 },
	{
		failure:
			"(?:失败|失敗|报错|報錯|出错|出錯|错误|錯誤|挂了|掛了|红了|紅了|没过|沒過|不通过|不通過)",
		gap: 20,
	},
] as const;

// CIの失敗の内容を人が渡したprompt（`ci_relay`）。CIを指す語と失敗を示す語の両方を要する。
export const CI_RELAY_PATTERNS: readonly RegExp[] = [
	...CI_FAILURE_WORDS.flatMap(({ failure, gap }) => [
		new RegExp(`${CI_TERM_SOURCE}[^\\n]{0,${gap}}${failure}`, "i"),
		new RegExp(`${failure}[^\\n]{0,${gap}}${CI_TERM_SOURCE}`, "i"),
	]),
	// GitHub ActionsやCIのlogそのもの。CIの失敗を単独で示す。
	/##\[error\]/,
	/process completed with exit code [1-9]/i,
	/\bchecks? (have |has )?failed\b/i,
];

// Pull Requestのreviewの指摘を人が渡したprompt（`review_relay`）。
export const REVIEW_RELAY_PATTERNS: readonly RegExp[] = [
	/\breview(er)?\b[^\n]{0,40}\b(comments?|feedback|suggest(s|ed|ion)?|asks?|requested)\b/i,
	/\brequested changes\b/i,
	/レビュー[^\n]{0,20}(指摘|コメント|フィードバック)/,
	/(指摘|コメント)[^\n]{0,20}レビュー/,
	/(评审|評審|审查|審查|代码审查|代碼審查|\breviewers?)[^\n]{0,20}(意见|意見|评论|評論|反馈|反饋|建议|建議)/i,
	/(意见|意見|评论|評論|反馈|反饋)[^\n]{0,20}(评审|評審|审查|審查)/,
];

// ループの一巡を判定するcommand（Bash toolの`command`）。
export const COMMANDS = {
	test: /\b(vitest|jest|pytest|mocha|rspec|phpunit)\b|\b(go|cargo|bun|deno) test\b|\bplaywright test\b|\b(npm|pnpm|yarn)\b[^|;&\n]*\btest\b/,
	lint: /\b(eslint|biome|tsc|ruff|mypy|golangci-lint|clippy|stylelint)\b|\bprettier\b[^|;&\n]*--check\b|\b(npm|pnpm|yarn)\b[^|;&\n]*\b(lint|typecheck|check-types|type-check)\b/,
	ciCheck: /\bgh (run (view|watch)|pr checks)\b/,
	reviewFetch:
		/\bgh pr view\b[^|;&\n]*--comments\b|\bgh api\b[^|;&\n]*\/(comments|reviews)\b/,
	issueFetch: /\bgh issue view\b/,
	prCreate: /\bgh pr create\b/,
	push: /\bgit push\b/,
	dependencyUpdate:
		/\b(npm|pnpm|yarn|bun) (up|update|upgrade)\b|\b(npm|pnpm|yarn|bun) (add|install|i) [^|;&\n]*@(latest|next|\^?\d)|\bncu\b|\bcargo update\b|\bgo get -u\b|\bpip install (-U|--upgrade)\b|\b(bundle|poetry) update\b/,
} as const;

// CIの確認の出力のうち、失敗を示すもの。
export const CI_FAILURE_OUTPUT = /\b(fail(ed|ing|ure|s)?|error)\b/i;

// 修正とみなすtool。
export const EDIT_TOOLS: ReadonlySet<string> = new Set([
	"Edit",
	"MultiEdit",
	"Write",
	"NotebookEdit",
]);

// Issueを取得するMCPのtool（Harnessforceの`get_issue`など）。
export const ISSUE_TOOL = /^mcp__.+__get_issue$/;
