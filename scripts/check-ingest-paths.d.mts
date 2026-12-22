export function answerOf(status: number): "missing" | "served" | "unknown";
export function ingestPathProblems(
	paths: readonly string[],
	base: string,
	options?: {
		fetchImpl?: (url: URL, init: RequestInit) => Promise<Response>;
		wait?: (ms: number) => Promise<unknown>;
	},
): Promise<string[]>;
