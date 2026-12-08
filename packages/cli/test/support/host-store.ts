import type * as Store from "../../src/forward/store.js";

type StoreModule = typeof Store;

// 転送口の置き場所の権限は、実際のfileを、渡されたplatformの仕組み（POSIXのmode、Windowsの`icacls`）で確かめる。
// testは`platform: "linux"`を渡すが、Windowsのrunnerではfileのmodeが常に0o666と読め、置き場所を「利用者以外が読める」と
// 判定して止まる。実際のfileを使う確かめは、そのmachineのplatformの仕組みで行う。
// 逆に、Windows以外のmachineで`platform: "win32"`を渡したときは`icacls`を呼べないため、権限の確かめだけを通す。
const hostOs = (): Store.Platform => {
	if (process.platform !== "win32")
		return { platform: process.platform, env: {} };
	const { USERNAME, USERDOMAIN, SystemRoot } = process.env;
	return {
		platform: "win32",
		env: {
			...(USERNAME && { USERNAME }),
			...(USERDOMAIN && { USERDOMAIN }),
			...(SystemRoot && { SystemRoot }),
		},
	};
};

const isWindowsHost = process.platform === "win32";

/** `vi.mock("…/src/forward/store.js", (importOriginal) => hostStore(importOriginal))`で使う。 */
export async function hostStore(
	importOriginal: () => Promise<StoreModule>,
): Promise<StoreModule> {
	const actual = await importOriginal();
	return {
		...actual,
		prepareMaterial: (homeDir, os, nowMs) =>
			actual.prepareMaterial(homeDir, isWindowsHost ? hostOs() : os, nowMs),
		materialForServing: (homeDir, os, nowMs) =>
			actual.materialForServing(homeDir, isWindowsHost ? hostOs() : os, nowMs),
		isForwardDirPrivate: (homeDir, os) => {
			if (isWindowsHost) return actual.isForwardDirPrivate(homeDir, hostOs());
			return os.platform === "win32"
				? Promise.resolve(true)
				: actual.isForwardDirPrivate(homeDir, os);
		},
	};
}
