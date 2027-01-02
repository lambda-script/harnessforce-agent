export function publishDirectoryBranch(input: {
	cwd: string;
	isPublished: (spec: string) => Promise<boolean>;
}): Promise<string | undefined>;
