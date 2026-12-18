// 修正済みのNode.jsの版の一覧。security releaseのたびに直すのはここだけで、警告の判定とCLIのenginesがこの一覧から導かれる。
// 26.15.1より前の26.xはV8のJSON.parseのmemory破壊（CVE-2026-143945、CVSS 9.8）を含む。22.24.0と24.24.0は同じ月のsecurity release。
// 一覧に無い古いmajor（保守の終わった版）は、より新しい最初の修正済みの版へ上げるよう案内する。
export const PATCHED_NODE_VERSIONS = ["22.24.0", "24.24.0", "26.15.1"] as const;

type Version = readonly [major: number, minor: number, patch: number];

const parse = (text: string): Version | undefined => {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text);
	return match
		? [Number(match[1]), Number(match[2]), Number(match[3])]
		: undefined;
};

const PATCHED = PATCHED_NODE_VERSIONS.map((text) => ({
	text,
	version: parse(text) as Version,
}));

const isOlder = (a: Version, b: Version): boolean => {
	for (let i = 0; i < 3; i += 1) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff < 0;
	}
	return false;
};

/**
 * 修正前のNode.jsなら、上げる先の版。修正後、一覧の最新のmajorより新しいmajor、読めない版はundefined。
 */
export function nodeUpgradeTarget(nodeVersion: string): string | undefined {
	const running = parse(nodeVersion);
	if (!running) return undefined;
	const [major] = running;
	const line = PATCHED.find(({ version }) => version[0] >= major);
	if (!line) return undefined;
	const isSameMajor = line.version[0] === major;
	return isSameMajor && !isOlder(running, line.version) ? undefined : line.text;
}

/** 起動したNode.jsが修正前の版なら、今の版と上げる先の版を言う1行。動作は止めない。 */
export function vulnerableNodeLine(nodeVersion: string): string | undefined {
	const target = nodeUpgradeTarget(nodeVersion);
	return target === undefined
		? undefined
		: `Node.js ${nodeVersion} has unfixed security issues. Update Node.js to ${target} or later`;
}

/** `engines.node`に書く範囲。修正済みの系統だけを許す。 */
export function nodeEnginesRange(): string {
	return PATCHED_NODE_VERSIONS.map((text, i) =>
		i === PATCHED_NODE_VERSIONS.length - 1 ? `>=${text}` : `^${text}`,
	).join(" || ");
}
