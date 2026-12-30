// issue #385の計測用。原因が分かったら消す。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
		.replace(
			"$builder.CreateType()\n",
			`$builder.CreateType()\n${stamp("types")}\n`,
		)
		.replace(/exit 0\n$/, `${stamp("done")}\nexit 0\n`);
	return args.map((arg, i) =>
		i === at ? Buffer.from(script, "utf16le").toString("base64") : arg,
	);
};

// turboのstrictな環境で走った回は、渡った環境変数の名前を残す。素のvitestの回は、その環境を再現して比べる。
const ENV_FILE = "diag-env.json";

it.runIf(process.platform === "win32" && !process.env.DIAG385)(
	"diag385 env",
	() => {
		writeFileSync(ENV_FILE, JSON.stringify(Object.keys(process.env)));
	},
);

it.runIf(
	process.platform === "win32" && process.env.DIAG385 && existsSync(ENV_FILE),
)(
	"diag385",
	async () => {
		const passed = new Set(
			(JSON.parse(readFileSync(ENV_FILE, "utf8")) as string[]).map((k) =>
				k.toUpperCase(),
			),
		);
		const full = Object.entries(process.env);
		const strict = full.filter(([k]) => passed.has(k.toUpperCase()));
		const missing = full
			.map(([k]) => k)
			.filter((k) => !passed.has(k.toUpperCase()));
		console.log(`DIAG passed=${[...passed].sort().join(",")}`);
		console.log(`DIAG missing=${missing.sort().join(",")}`);
		const system = missing.filter(
			(k) =>
				!/^(GITHUB_|RUNNER_|ACTIONS_|npm_|ANDROID|JAVA|AZURE|GOROOT|VC|SE|CONDA|PHP|DOTNET|CHROME|EDGE|GECKO|M2|GRADLE|ANT|AGENT_|Image|PG|MAVEN|SBT|COBERTURA|PIPX|RTOOLS)/i.test(
					k,
				),
		);
		const variants: Record<string, (string | undefined)[][]> = {
			full,
			strict,
		};
		for (const name of system)
			variants[`strict+${name}`] = [...strict, [name, process.env[name]]];
		let marks = "";
		const times: Record<string, number[]> = {};
		const account = `${testWorkspace()}:ingest-key`;
		for (let i = 0; i < Number(process.env.DIAG385); i++)
			for (const [name, entries] of Object.entries(variants)) {
				const env = Object.fromEntries(entries) as NodeJS.ProcessEnv;
				const store = createWindowsStore({
					powershell: async () => powershellPath(process.env),
					run: async (file, args, options) => {
						const spawned = Date.now();
						const result = await runCommand(file, instrument(args), {
							...options,
							env,
							timeoutMs: 60_000,
						});
						marks = [...result.stderr.matchAll(/@(\w+) (\d+)/g)]
							.map((m) => `${m[1]}=${Number(m[2]) - spawned}`)
							.concat(`exit=${Date.now() - spawned}`)
							.join(" ");
						times[name] = [...(times[name] ?? []), Date.now() - spawned];
						return result;
					},
				});
				await store.get(account, 60_000);
				if (i === 0) console.log(`DIAG first ${name} ${marks}`);
			}
		for (const [name, values] of Object.entries(times)) {
			const sorted = [...values].sort((a, b) => a - b);
			console.log(
				`DIAG ${name} p50=${sorted[sorted.length >> 1]} max=${sorted.at(-1)}`,
			);
		}
	},
	900_000,
);
