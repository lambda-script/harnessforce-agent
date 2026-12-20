import { type Static, Type } from "@sinclair/typebox";
import { Agent, closed, Token } from "../schemas/common.js";

// read-api.md「互換性」: agentが`GET /api/v1/workspace`の応答から読む項目の正本。
// 本体の検査では`openResult`で未知のfieldを許す開いたobjectとして、agentの検査では閉じたobjectとして当てる。

export const CONTENT_VISIBILITIES = [
	"all_members",
	"owners_admins_and_sender",
	"sender_only",
] as const;
export const CONTENT_RETENTION_DAYS = [7, 14, 30] as const;

const WorkspaceContent = Type.Object(
	{
		prompts: Type.Boolean(),
		model_and_tools: Type.Boolean(),
		visibility: Type.Union(CONTENT_VISIBILITIES.map((v) => Type.Literal(v))),
		retention_days: Type.Union(
			CONTENT_RETENTION_DAYS.map((days) => Type.Literal(days)),
		),
	},
	closed,
);

export const WorkspaceResponseSchema = Type.Object(
	{
		session_import_days: Type.Integer({ minimum: 1 }),
		content: WorkspaceContent,
	},
	closed,
);
export type WorkspaceResponse = Static<typeof WorkspaceResponseSchema>;

// client-collection-control.md「serverのAPI」: `harnessforce link`と`harnessforce status`が呼ぶ4本の要求の正本。
// 要求（query、body）は閉じたobjectとし、本体が受け付ける形と一致させる。応答はCLIが読む項目だけを持ち、本体の検査では
// `openResult`で開いたobjectとして当てる。errorの`code`は、各要求で本体が返しうるもの（認証、rate limit、依存の停止を除く）。

// 応答のid。本体は小文字にそろえて返す。
const Uuid = Type.String({
	pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
// 要求のid。本体は`z.uuid()`で、大文字と小文字を区別せず、versionが1〜8でvariantがRFC 9562のもの（とnilとmax）を受け、
// 小文字にそろえて使う。
const RequestUuid = Type.String({
	pattern:
		"^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$",
});
// 本体は名前を`String.prototype.trim`で整えてから判定する。その空白の集合（White_SpaceにU+FEFFを足し、U+0085を除く）。
const TRIMMED_SPACE =
	"\\t-\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
const CODE_POINT = "(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^\\uD800-\\uDFFF])";
const NON_SPACE_CODE_POINT = `(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^${TRIMMED_SPACE}\\uD800-\\uDFFF])`;
// 前後の空白を除いて1〜100 code pointの名前。途中の空白は数える。
const PROJECT_NAME_PATTERN = `^[${TRIMMED_SPACE}]*(?:${NON_SPACE_CODE_POINT}|${NON_SPACE_CODE_POINT}${CODE_POINT}{0,98}${NON_SPACE_CODE_POINT})[${TRIMMED_SPACE}]*$`;
// `<owner>/<name>`か`github.com/<owner>/<name>`。前後の空白は本体が除く。`.`だけの段は本体が拒否する。
const REPOSITORY_QUERY_PATTERN = `^[${TRIMMED_SPACE}]*(?:[Gg][Ii][Tt][Hh][Uu][Bb]\\.[Cc][Oo][Mm]/)?(?!\\.+/)[A-Za-z0-9._-]+/(?!\\.+[${TRIMMED_SPACE}]*$)[A-Za-z0-9._-]+[${TRIMMED_SPACE}]*$`;
const Instant = Type.String({ format: "date-time" });
const ProjectRef = Type.Object(
	{ id: Uuid, key: Type.String(), name: Type.String() },
	closed,
);

/**
 * すべての要求が返しうる`code`（read-api.md エラー）。`internal`は本体が想定しない失敗に返す。Workspaceが無い場合の
 * `tenancy.workspaceNotFound`は404の`not_found`に対応し、どの要求でも返しうるため各要求の`errorCodes`に持つ。
 */
export const REPOSITORY_LINK_COMMON_ERROR_CODES = [
	"unauthorized",
	"rate_limited",
	"internal",
	"unavailable",
] as const;

export const RepositoryStatusResponseSchema = Type.Object(
	{
		/** 正規化した名前（`github.com/<owner>/<name>`）。別名で問い合わせても現在の名前を返す。 */
		repository: Type.String(),
		imported: Type.Boolean(),
		repository_id: Type.Union([Uuid, Type.Null()]),
		project: Type.Union([ProjectRef, Type.Null()]),
		pending_request: Type.Union([
			Type.Object(
				{
					id: Uuid,
					project: ProjectRef,
					requested_at: Instant,
					requested_by_me: Type.Boolean(),
				},
				closed,
			),
			Type.Null(),
		]),
		declined_request: Type.Union([
			Type.Object(
				{
					project: Type.Object(
						{ key: Type.String(), name: Type.String() },
						closed,
					),
					requested_at: Instant,
					declined_at: Instant,
				},
				closed,
			),
			Type.Null(),
		]),
		/** 取り込んでいないrepositoryだけが持つ、GitHub Appの導入（またはrepositoryの追加）の画面。 */
		install_url: Type.Union([Type.String({ format: "uri" }), Type.Null()]),
	},
	closed,
);
export type RepositoryStatusResponse = Static<
	typeof RepositoryStatusResponseSchema
>;

export const REPOSITORY_LINK_REQUESTS = {
	repository_status: {
		method: "GET",
		path: "/api/v1/cli/repository-status",
		query: Type.Object(
			{
				repository: Type.String({ pattern: REPOSITORY_QUERY_PATTERN }),
			},
			closed,
		),
		body: null,
		statuses: [200],
		response: RepositoryStatusResponseSchema,
		errorCodes: ["invalid_request", "forbidden", "not_found"],
	},
	create_project: {
		method: "POST",
		path: "/api/v1/projects",
		query: null,
		body: Type.Object(
			{
				key: Type.String({ pattern: "^[A-Z][A-Z0-9]{1,9}$" }),
				name: Type.String({ pattern: PROJECT_NAME_PATTERN }),
			},
			closed,
		),
		statuses: [201],
		response: ProjectRef,
		errorCodes: ["invalid_request", "forbidden", "not_found", "conflict"],
	},
	set_repository_project: {
		method: "PUT",
		path: "/api/v1/repositories/{id}/project",
		query: null,
		body: Type.Object({ project_id: RequestUuid }, closed),
		statuses: [200],
		response: Type.Object({ repository_id: Uuid, project_id: Uuid }, closed),
		errorCodes: ["invalid_request", "forbidden", "not_found"],
	},
	request_assignment: {
		method: "POST",
		path: "/api/v1/repositories/{id}/assignment-requests",
		query: null,
		body: Type.Object({ project_id: RequestUuid }, closed),
		/** 201は作った依頼、200は同じrepositoryで既に待っている依頼。 */
		statuses: [201, 200],
		response: Type.Object(
			{
				id: Uuid,
				repository_id: Uuid,
				project_id: Uuid,
				status: Type.Literal("pending"),
				requested_at: Instant,
			},
			closed,
		),
		/** `conflict`は、repositoryが既にProjectに割り当てられている場合。 */
		errorCodes: ["invalid_request", "forbidden", "not_found", "conflict"],
	},
} as const;

export type RepositoryLinkRequestName = keyof typeof REPOSITORY_LINK_REQUESTS;

// client-collection-control.md「CLIで記録する」: `harnessforce session`が呼ぶ4本の要求の正本。MCPの`get_issue`、
// `list_issues`、`start_session`、`complete_session`と同じ処理を、`harnessforce login`のApiTokenで呼ぶ。
// 要求は閉じたobjectとし、応答はCLIが読む項目だけを持つ（本体の検査では`openResult`で開く）。

/** すべての要求が返しうる`code`（read-api.md エラー）。 */
export const ISSUE_SESSION_COMMON_ERROR_CODES = [
	"unauthorized",
	"rate_limited",
	"unavailable",
] as const;

const IssueIdentifier = Token(300);

export const ISSUE_SESSION_REQUESTS = {
	get_issue: {
		method: "GET",
		path: "/api/v1/issues/{identifier}",
		query: null,
		body: null,
		statuses: [200],
		/** `project`は、IssueのProjectとrepositoryのProjectを比べるために読む。 */
		response: Type.Object(
			{
				identifier: IssueIdentifier,
				title: Type.String(),
				project: Type.Object(
					{ key: Type.String(), name: Type.String() },
					closed,
				),
			},
			closed,
		),
		errorCodes: ["not_found"],
	},
	search_issues: {
		method: "GET",
		path: "/api/v1/issues",
		/** `project`は固定のscopeで、`q`か`sort`と併せて必須。`list_issues`と同じ`issue.explore`を呼ぶ。 */
		query: Type.Object(
			{
				project: Type.String({ minLength: 1 }),
				q: Type.String(),
				sort: Type.Literal("updated"),
			},
			closed,
		),
		body: null,
		statuses: [200],
		response: Type.Object(
			{
				items: Type.Array(
					Type.Object(
						{
							id: Uuid,
							identifier: IssueIdentifier,
							title: Type.String(),
							updated_at: Instant,
						},
						closed,
					),
				),
				next_cursor: Type.Union([Type.String(), Type.Null()]),
			},
			closed,
		),
		errorCodes: ["invalid_request", "not_found"],
	},
	start_session: {
		method: "POST",
		path: "/api/v1/sessions",
		query: null,
		/** repository、branch、commitは渡さない。同じsessionをhookが登録して埋める（`start_session`と同じ）。 */
		body: Type.Object(
			{
				issue_identifier: IssueIdentifier,
				agent: Agent,
				agent_session_id: Token(),
			},
			closed,
		),
		/** 201は新しく作った登録、200は既にある登録への再度の登録。 */
		statuses: [201, 200],
		response: Type.Object({ session_id: Uuid }, closed),
		/** `conflict`は、tokenの所有者が同じsessionの登録を記録できない場合（他の人のsession）。 */
		errorCodes: ["invalid_request", "forbidden", "not_found", "conflict"],
	},
	complete_session: {
		method: "POST",
		path: "/api/v1/sessions/{id}/complete",
		query: null,
		body: Type.Object({}, closed),
		statuses: [200],
		response: Type.Object({ session_id: Uuid, completed_at: Instant }, closed),
		errorCodes: ["invalid_request", "forbidden", "not_found", "conflict"],
	},
} as const;

export type IssueSessionRequestName = keyof typeof ISSUE_SESSION_REQUESTS;

// correlation.md「送り直し」: `harnessforce import --resend`が、送信済みとしたsessionがHarnessforceに有るかを判定する
// 一覧の要求の正本。要求のqueryは閉じたobjectとし、本体が受け付ける形の部分集合（CLIが送る名前）とする。応答はCLIが
// 判定に読む`agent`と`agent_session_id`だけを持ち、本体の検査では`openResult`で開く。

// 本体は1〜100の10進の整数だけを受け付ける。先頭の0は拒否する。
const PageLimit = Type.String({ pattern: "^(?:[1-9][0-9]?|100)$" });
// 本体が受け付けるoffset付きの日時。秒と小数（millisecondまで）は任意。存在しない日付は本体が拒否する。
const OffsetDateTime = Type.String({
	pattern:
		"^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$",
});

export const SESSION_RESEND_REQUESTS = {
	list_sessions: {
		method: "GET",
		path: "/api/v1/sessions",
		query: Type.Object(
			{
				from: Type.Optional(OffsetDateTime),
				to: Type.Optional(OffsetDateTime),
				limit: Type.Optional(PageLimit),
				cursor: Type.Optional(Type.String({ pattern: "^[A-Za-z0-9_-]+$" })),
			},
			closed,
		),
		body: null,
		statuses: [200],
		/** `agent`は文字列のまま比べる。telemetryから導いたSessionは`claude_code`と`codex`以外のagentも持ちうる。 */
		response: Type.Object(
			{
				items: Type.Array(
					Type.Object(
						{ agent: Type.String(), agent_session_id: Type.String() },
						closed,
					),
				),
				next_cursor: Type.Union([Type.String(), Type.Null()]),
			},
			closed,
		),
		errorCodes: ["invalid_request", "not_found"],
	},
} as const;

export type SessionResendRequestName = keyof typeof SESSION_RESEND_REQUESTS;
