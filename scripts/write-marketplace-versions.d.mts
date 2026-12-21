type Marketplace = {
	plugins: {
		name: string;
		source?: string | { source?: string; package?: string };
	}[];
};

export const MARKETPLACE_FILES: readonly string[];
export function workspaceVersions(): Map<string, string>;
export function withVersions<T extends Marketplace>(
	marketplace: T,
	versions: ReadonlyMap<string, string>,
): T;
