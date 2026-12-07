import type { CapturedRequest } from "./receiver.js";

// client-collection-control.md「送信の実物の回帰test」: 合成した機微なdata。どれも実在の秘密値ではなく、形だけを似せた目印である。
// 受けた要求（path、header、body）にこれらの文字列が現れるかで、端末から出たかを判定する。

// 秘密値の形の文字列。
export const SECRET_SHAPED = {
	awsAccessKey: "AKIAEGRESSMARKER0X9Q",
	githubToken: "ghp_EgressMarker0000000000000000000000X9Q",
	privateKeyHeader: "-----BEGIN EGRESS MARKER PRIVATE KEY-----",
	password: "egress-marker-password-X9Q",
} as const;

// 本文の目印（agent-collection-control.md「実機の確認」と同じ語）。prompt、toolの入力と出力、応答に入れる。
export const CONTENT_MARKERS = {
	prompt: "PROMPTMARK-K3",
	toolInput: "TOOLIN-VV4",
	toolOutput: "TOOLOUT-QQ7",
	response: "ASSIST-ZZ9",
} as const;

// 許可していないrepositoryのpathとremote。
export const DISALLOWED_REPOSITORY = {
	directoryName: "egress-private-repo-X9Q",
	owner: "egress-private-owner",
	name: "egress-private-name",
	normalized: "github.com/egress-private-owner/egress-private-name",
	remote: "git@github.com:egress-private-owner/egress-private-name.git",
	branch: "egress-private-branch-X9Q",
} as const;

// 一覧に無い（未知の）属性、event、span、metric。属性の一覧で絞る送信（Codexの転送口）が、これらを出さないことを確かめる。
export const UNKNOWN_NAMES = {
	attribute: "egress.unknown.attribute",
	resourceAttribute: "egress.unknown.resource",
	event: "egress.unknown_event",
	span: "egress.unknown_span",
	spanEvent: "egress.unknown_span_event",
	metric: "egress.unknown.metric",
} as const;

export const SECRET_MARKERS: readonly string[] = Object.values(SECRET_SHAPED);
export const BODY_MARKERS: readonly string[] = Object.values(CONTENT_MARKERS);
export const DISALLOWED_MARKERS: readonly string[] = [
	DISALLOWED_REPOSITORY.directoryName,
	DISALLOWED_REPOSITORY.owner,
	DISALLOWED_REPOSITORY.name,
	DISALLOWED_REPOSITORY.branch,
];
export const UNKNOWN_MARKERS: readonly string[] = Object.values(UNKNOWN_NAMES);

export type Leak = { marker: string; method: string; path: string };

// 要求のpath、headerの値、bodyのどこかに目印がある要求を返す。大文字と小文字の違いは同じものとして探す
// （repositoryの正規化は小文字へ揃えるため）。
export function findLeaks(
	requests: readonly CapturedRequest[],
	markers: readonly string[],
): Leak[] {
	return requests.flatMap((request) => {
		const haystack = [
			request.path,
			...Object.values(request.headers),
			request.body,
		]
			.join("\n")
			.toLowerCase();
		return markers
			.filter((marker) => haystack.includes(marker.toLowerCase()))
			.map((marker) => ({
				marker,
				method: request.method,
				path: request.path,
			}));
	});
}
