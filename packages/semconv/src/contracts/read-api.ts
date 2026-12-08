import { type Static, Type } from "@sinclair/typebox";
import { closed } from "../schemas/common.js";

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
