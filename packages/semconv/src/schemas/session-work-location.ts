import { type Static, Type } from "@sinclair/typebox";
import {
	Agent,
	CommitSha,
	closed,
	Instant,
	RepositorySlug,
	schemaId,
	Token,
} from "./common.js";

// semantic-conventions.md「Session work location」: 1つの要素が持つ組の上限。
export const MAX_WORK_LOCATIONS = 10;
// 1つの要素が持つcommitの上限。超えるcommitは、clientが複数の要素に分けて送る。
export const MAX_WORK_COMMITS = 100;

export const WorkLocationPairSchema = Type.Object(
	{ repository: RepositorySlug, branch: Token() },
	closed,
);
export type WorkLocationPair = Static<typeof WorkLocationPairSchema>;

// sessionが作ったcommit。commit message、author、差分を持たせない。
export const WorkCommitSchema = Type.Object(
	{ repository: RepositorySlug, sha: CommitSha, observed_at: Instant },
	closed,
);
export type WorkCommit = Static<typeof WorkCommitSchema>;

// 組はpathとcommitを持たない。同じ組を重ねない。commitを送らない版のclientのため、commitsは省略できる。
// 同じrepositoryの同じSHAを重ねないことは、`observed_at`だけが違う2件をuniqueItemsが区別するため、受け取る側が検査する。
export const SessionWorkLocationSchema = Type.Object(
	{
		agent: Agent,
		agent_session_id: Token(),
		locations: Type.Array(WorkLocationPairSchema, {
			minItems: 1,
			maxItems: MAX_WORK_LOCATIONS,
			uniqueItems: true,
		}),
		commits: Type.Optional(
			Type.Array(WorkCommitSchema, {
				minItems: 1,
				maxItems: MAX_WORK_COMMITS,
				uniqueItems: true,
			}),
		),
	},
	{ $id: schemaId("session-work-location"), ...closed },
);
export type SessionWorkLocation = Static<typeof SessionWorkLocationSchema>;
