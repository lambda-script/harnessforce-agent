export function releasePrProblems(
	changes: readonly {
		status: string;
		path: string;
		before?: string;
		after?: string;
	}[],
): string[];
