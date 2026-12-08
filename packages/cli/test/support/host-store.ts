import type * as Store from "../../src/forward/store.js";

type StoreModule = typeof Store;

// 転送口の置き場所の権限は、実際のfileを、渡されたplatformの仕組み（POSIXのmode、Windowsの`icacls`）で確かめる。
// testの渡すplatformと、testを動かすmachineの仕組みが合わないとき、権限の確かめだけを通し、他は実物を使う。
// - Windows以外のmachineで`platform: "win32"`を渡すと、`icacls`を呼べない。
// - Windowsのmachineで`platform: "linux"`を渡すと、fileのmodeが常に0o666と読め、置き場所を「利用者以外が読める」と判定する。
// Windowsのmachineで`icacls`を呼ぶ確かめはtestの時間を超えるため、ここでも呼ばない（envを渡さず、ACLを書き換えない）。
const isWindowsHost = process.platform === "win32";

const isMismatched = (os: Store.Platform) =>
	isWindowsHost || os.platform === "win32";

const WITHOUT_ACL: Store.Platform = { platform: "win32", env: {} };

/** `vi.mock("…/src/forward/store.js", async (importOriginal) => (await import(…)).hostStore(importOriginal))`で使う。 */
export async function hostStore(
	importOriginal: () => Promise<StoreModule>,
): Promise<StoreModule> {
	const actual = await importOriginal();
	return {
		...actual,
		prepareMaterial: (homeDir, os, nowMs) =>
			actual.prepareMaterial(homeDir, isWindowsHost ? WITHOUT_ACL : os, nowMs),
		materialForServing: (homeDir, os, nowMs) =>
			actual.materialForServing(
				homeDir,
				isWindowsHost ? WITHOUT_ACL : os,
				nowMs,
			),
		isForwardDirPrivate: (homeDir, os) =>
			isMismatched(os)
				? Promise.resolve(true)
				: actual.isForwardDirPrivate(homeDir, os),
	};
}
