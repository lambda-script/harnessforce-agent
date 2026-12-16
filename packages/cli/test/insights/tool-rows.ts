// toolの呼び出しと、その`is_error`の結果の行（claude-code.md「失敗と停止の記録」）。
type Options = {
	// 行の最上位の`toolDenialKind`。実行されて失敗した呼び出しは持たない。
	denial?: string;
	hasToolUse?: boolean;
	isError?: boolean;
	command?: string;
};

export function toolRows(startedAtMs: number) {
	let count = 0;
	return (
		tool: string,
		content: unknown,
		options: Options = {},
	): Record<string, unknown>[] => {
		count += 1;
		const id = `toolu_${count}`;
		const timestamp = new Date(startedAtMs + count * 10).toISOString();
		const use = {
			type: "assistant",
			timestamp,
			message: {
				content: [
					{
						type: "tool_use",
						id,
						name: tool,
						input: { command: options.command ?? "x" },
					},
				],
			},
		};
		const result = {
			type: "user",
			timestamp,
			...(options.denial === undefined
				? {}
				: { toolDenialKind: options.denial }),
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: id,
						is_error: options.isError ?? true,
						content,
					},
				],
			},
		};
		return options.hasToolUse === false ? [result] : [use, result];
	};
}
