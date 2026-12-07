#!/usr/bin/env node
import { main } from "../../../src/entry.js";
import { fileKeychain } from "./file-keychain.js";

// 送信の実物の回帰testが、実物のagentへ`harnessforce`として渡すCLI。公開するCLIとの違いは保存先だけである。
const path = process.env.HARNESSFORCE_EGRESS_KEYCHAIN;
if (!path) {
	process.stderr.write("HARNESSFORCE_EGRESS_KEYCHAIN is not set\n");
	process.exit(1);
}
await main({ keychain: fileKeychain(path) });
