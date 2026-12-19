type Marketplace = {
	plugins: {
		name: string;
		source?: { source?: string; package?: string; path?: string };
	}[];
};

export const MARKETPLACE_FILES: readonly string[];
export function workspaceVersions(): Map<string, string>;
export function distributedPackages(): Map<string, string>;
export function releaseTag(name: string, version: string): string;
export function withVersions<T extends Marketplace>(
	marketplace: T,
	versions: ReadonlyMap<string, string>,
	distributed?: ReadonlyMap<string, string>,
): T;
