import { Type } from "@sinclair/typebox";
import { INSTANT_PATTERN, tokenPattern } from "../values.js";

// 互換性の単位はmajor（semantic-conventions.md「互換性」）。$idにはmajorだけを含める。
export const SEMCONV_MAJOR = 0;
export const schemaId = (name: string) =>
	`urn:harnessforce:semconv:${SEMCONV_MAJOR}:${name}`;

export const Instant = Type.String({
	format: "date-time",
	pattern: INSTANT_PATTERN,
});
export const CalendarDate = Type.String({
	format: "date",
	pattern: "^\\d{4}-\\d{2}-\\d{2}$",
});
export const Sha256Hex = Type.String({ pattern: "^[0-9a-f]{64}$" });
export const CommitSha = Type.String({
	pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$",
});
// <host>/<owner>/<name>（semantic-conventions.md「repositoryの正規化」）。owner/nameだけの2segmentは拒否する。
export const RepositorySlug = Type.String({
	pattern: "^[a-z0-9.-]+/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$",
});
export const SemVer = Type.String({
	pattern: "^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$",
});
// 長さの上限と下限はmaxLengthとminLengthではなくpatternに持たせる。maxLengthを併せて置くと、UTF-16の単位で数える
// validatorでは256 code pointのtokenを拒否してしまうため（values.tsのtokenPattern）。
export const Token = (maxLength = 256) =>
	Type.String({ pattern: tokenPattern(maxLength) });
export const Count = Type.Integer({ minimum: 0 });
export const AGENTS = [
	"claude_code",
	"codex",
	"antigravity",
	"opencode",
	"grok_build",
] as const;
export const Agent = Type.Union(AGENTS.map((a) => Type.Literal(a)));
export const closed = { additionalProperties: false } as const;
