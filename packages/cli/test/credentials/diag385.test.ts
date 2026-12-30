// issue #385の計測用。原因が分かったら消す。
import { it } from "vitest";
import { powershellPath } from "../../src/allow/agent-process.js";
import { runCommand } from "../../src/credentials/os-command.js";
import { createWindowsStore } from "../../src/credentials/windows-keychain.js";
import { testWorkspace } from "./legacy-keyring.js";

const stamp = (name: string) =>
	`[Console]::Error.WriteLine('@${name} ' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())`;

const instrument = (args: readonly string[]) => {
	const at = args.indexOf("-EncodedCommand") + 1;
	const script = Buffer.from(args[at] ?? "", "base64")
		.toString("utf16le")
		.replace("$Dll = ", `${stamp("script")}\n$Dll = `)
		.replace("$builder.CreateType()\n", `$builder.CreateType()\n${stamp("types")}\n`)
		.replace(/exit 0\n$/, `${stamp("done")}\nexit 0\n`);
	return args.map((arg, i) =>
		i === at ? Buffer.from(script, "utf16le").toString("base64") : arg,
	);
};

it.runIf(process.platform === "win32" && process.env.DIAG385)(
	"diag385",
	async () => {
		let op = "";
		const rows: { op: string; total: number; line: string }[] = [];
		const store = createWindowsStore({
			powershell: async () => powershellPath(process.env),
			run: async (file, args, options) => {
				const spawned = Date.now();
				const result = await runCommand(file, instrument(args), {
					...options,
					timeoutMs: 60_000,
				});
				const total = Date.now() - spawned;
				const marks = [...result.stderr.matchAll(/@(\w+) (\d+)/g)].map(
					(m) => `${m[1]}=${Number(m[2]) - spawned}`,
				);
				rows.push({ op, total, line: `${marks.join(" ")} exit=${total}` });
				return result;
			},
		});
		const account = `${testWorkspace()}:ingest-key`;
		for (let i = 0; i < Number(process.env.DIAG385); i++) {
			op = "set";
			await store.set(account, "hf_ik_x", 60_000);
			op = "get";
			await store.get(account, 60_000);
			op = "list";
			await store.list(60_000);
			op = "delete";
			await store.delete(account, 60_000);
		}
		const sorted = rows.map((r) => r.total).sort((a, b) => a - b);
		const q = (p: number) => sorted[Math.floor(p * (sorted.length - 1))];
		console.log(`DIAG n=${rows.length} p50=${q(0.5)} p99=${q(0.99)} max=${q(1)}`);
		rows.forEach((r, i) => {
			if (i < 4 || r.total > 2_000) console.log(`DIAG #${i} ${r.op} ${r.line}`);
		});
	},
	600_000,
);
