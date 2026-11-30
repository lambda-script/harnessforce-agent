type Row = {
	command: string;
	location: string;
	versions: { package: string; first: string; last?: string };
};

export function keyOf(row: Pick<Row, "command" | "location">): string;
export function keptRowProblems(
	mainRows: readonly Row[],
	pullRequestRows: readonly Row[],
): string[];
export function readMainLedger(options: {
	isCi: boolean;
	git: (args: readonly string[]) => Promise<string>;
}): Promise<{ rows: Row[] } | { skipped: string }>;
