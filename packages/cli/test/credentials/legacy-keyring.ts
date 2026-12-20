import { createRequire } from "node:module";

// 前の版のCLIがkeychainを読み書きした`@napi-rs/keyring`。前の版が保存したkeyを、入れ直さずに読めることを確かめるために、
// testでだけ使う（correlation.md「keychainの読み書きの手段」）。
type LegacyEntry = {
	getPassword(): string | null;
	setPassword(password: string): void;
	deleteCredential(): boolean;
};

type LegacyModule = {
	Entry: new (
		service: string,
		account: string,
		options?: { linux?: { store?: "secret-service" | "keyutils" } },
	) => LegacyEntry;
};

const require = createRequire(import.meta.url);

export function loadLegacyKeyring(): LegacyModule | undefined {
	try {
		return require("@napi-rs/keyring") as LegacyModule;
	} catch {
		return undefined;
	}
}

// 端末の実際のkeychainに書くため、他のtestや利用者の項目と重ならないWorkspaceの名前にする。
export const testWorkspace = () =>
	`hf-test-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
