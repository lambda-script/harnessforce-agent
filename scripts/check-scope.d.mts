export declare function scopeOf(
	files: readonly string[],
	contentsOf: (file: string) => readonly string[],
): {
	tests: boolean;
	runtimes: boolean;
	native: boolean;
};
