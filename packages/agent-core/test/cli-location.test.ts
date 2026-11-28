import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	codexCommandHeads,
	fixedCliDir,
	fixedCommand,
	helperFormOf,
	isFixedLauncherRunnable,
	isLoginCommandHead,
	launcherPath,
	launcherScript,
	otelHeadersHelperFor,
	pointFixedCliAt,
	readFixedEntry,
	syncFixedCli,
} from "../src/cli-location.js";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});

async function tempHome(): Promise<string> {
	const home = await mkdtemp(join(tmpdir(), "hf-cli-location-"));
	dirs.push(home);
	return home;
}

describe("fixedCliDir (correlation.md「CLIの固定の場所」)", () => {
	it("uses ~/.local/share/harnessforce/bin on Linux and macOS", () => {
		for (const platform of ["linux", "darwin"] as const)
			expect(fixedCliDir({ platform, env: {}, homeDir: "/home/u" })).toBe(
				"/home/u/.local/share/harnessforce/bin",
			);
	});

	it("uses an absolute XDG_DATA_HOME and ignores a relative one", () => {
		expect(
			fixedCliDir({
				platform: "linux",
				env: { XDG_DATA_HOME: "/data" },
				homeDir: "/home/u",
			}),
		).toBe("/data/harnessforce/bin");
		expect(
			fixedCliDir({
				platform: "darwin",
				env: { XDG_DATA_HOME: "data" },
				homeDir: "/Users/u",
			}),
		).toBe("/Users/u/.local/share/harnessforce/bin");
	});

	it("uses LOCALAPPDATA on Windows, matching the name in any case", () => {
		expect(
			fixedCliDir({
				platform: "win32",
				env: { LocalAppData: "C:\\Users\\u\\AppData\\Local" },
				homeDir: "C:\\Users\\u",
			}),
		).toBe("C:\\Users\\u\\AppData\\Local\\harnessforce\\bin");
	});

	it("falls back to <home>\\AppData\\Local when LOCALAPPDATA is missing or relative", () => {
		for (const env of [{}, { LOCALAPPDATA: "AppData" }])
			expect(
				fixedCliDir({ platform: "win32", env, homeDir: "C:\\Users\\u" }),
			).toBe("C:\\Users\\u\\AppData\\Local\\harnessforce\\bin");
	});
});

describe("fixedCommand", () => {
	it.skipIf(process.platform === "win32")(
		"is the launcher path once the launcher points at an existing entry",
		async () => {
			const homeDir = await tempHome();
			const entry = join(homeDir, "bin.js");
			await writeFile(entry, "");
			const context = { platform: "linux" as const, env: {}, homeDir };
			expect(await fixedCommand(context)).toBeUndefined();

			await pointFixedCliAt(entry, context);

			expect(await fixedCommand(context)).toBe(launcherPath(context));
		},
	);

	it.skipIf(process.platform === "win32")(
		"is undefined when the launcher path needs quoting",
		async () => {
			const homeDir = join(await tempHome(), "John Doe");
			const entry = join(homeDir, "bin.js");
			await mkdir(homeDir);
			await writeFile(entry, "");
			const context = { platform: "linux" as const, env: {}, homeDir };
			await pointFixedCliAt(entry, context);

			expect(await fixedCommand(context)).toBeUndefined();
		},
	);

	it.skipIf(process.platform === "win32")(
		"is undefined when the launcher points at another entry",
		async () => {
			const homeDir = await tempHome();
			const entry = join(homeDir, "bin.js");
			await writeFile(entry, "");
			const context = { platform: "linux" as const, env: {}, homeDir };
			await pointFixedCliAt(entry, context);
			await writeFile(launcherPath(context), '#!/bin/sh\nexec node /x "$@"\n');

			expect(await fixedCommand(context)).toBeUndefined();
		},
	);
});

describe("launcherScript", () => {
	it("runs the entry with the node on PATH and quotes a single quote", () => {
		expect(launcherScript("/opt/it's/bin.js", "linux")).toBe(
			"#!/bin/sh\nexec node '/opt/it'\\''s/bin.js' \"$@\"\n",
		);
	});

	it("keeps cmd.exe from looking up node in the current directory", () => {
		expect(launcherScript("C:\\npm\\cli\\dist\\bin.js", "win32")).toBe(
			'@setlocal\r\n@set NoDefaultCurrentDirectoryInExePath=1\r\n@node "C:\\npm\\cli\\dist\\bin.js" %*\r\n',
		);
	});

	it("refuses a Windows entry that cmd.exe would expand", () => {
		for (const entry of ["C:\\a%b\\bin.js", "C:\\a!b\\bin.js", 'C:\\a"b.js'])
			expect(launcherScript(entry, "win32")).toBeUndefined();
	});
});

describe("pointFixedCliAt and readFixedEntry", () => {
	it("writes cli.json and an executable launcher that point at the entry", async () => {
		const homeDir = await tempHome();
		const entry = join(homeDir, "bin.js");
		await writeFile(entry, "");
		const context = { platform: process.platform, env: {}, homeDir };

		expect(await pointFixedCliAt(entry, context)).toBe("written");

		const dir = fixedCliDir(context);
		expect(JSON.parse(await readFile(join(dir, "cli.json"), "utf8"))).toEqual({
			entry,
		});
		expect(await readFile(launcherPath(context), "utf8")).toBe(
			launcherScript(entry, process.platform),
		);
		if (process.platform !== "win32")
			expect((await stat(launcherPath(context))).mode & 0o777).toBe(0o755);
		expect(await readFixedEntry(context)).toBe(entry);
		expect(await isFixedLauncherRunnable(context)).toBe(true);
	});

	it("does not write again when the files already point at the entry", async () => {
		const homeDir = await tempHome();
		const entry = join(homeDir, "bin.js");
		await writeFile(entry, "");
		const context = { platform: process.platform, env: {}, homeDir };
		await pointFixedCliAt(entry, context);

		expect(await pointFixedCliAt(entry, context)).toBe("unchanged");
	});

	it("reports nothing to run once the entry is gone", async () => {
		const homeDir = await tempHome();
		const entry = join(homeDir, "bin.js");
		await writeFile(entry, "");
		const context = { platform: process.platform, env: {}, homeDir };
		await pointFixedCliAt(entry, context);
		await rm(entry);

		expect(await readFixedEntry(context)).toBeUndefined();
		expect(await isFixedLauncherRunnable(context)).toBe(false);
	});

	it("reads no entry from a missing or malformed cli.json", async () => {
		const homeDir = await tempHome();
		const context = { platform: process.platform, env: {}, homeDir };
		expect(await readFixedEntry(context)).toBeUndefined();

		const entry = join(homeDir, "bin.js");
		await writeFile(entry, "");
		await pointFixedCliAt(entry, context);
		const json = join(fixedCliDir(context), "cli.json");
		for (const text of ["{", "[]", '{"entry":1}', '{"entry":"bin.js"}']) {
			await writeFile(json, text);
			expect(await readFixedEntry(context)).toBeUndefined();
		}
	});

	it("does not fail when the directory cannot be written", async () => {
		const homeDir = await tempHome();
		const blocker = join(homeDir, ".local");
		await writeFile(blocker, "");

		expect(
			await pointFixedCliAt(join(homeDir, "bin.js"), {
				platform: "linux",
				env: {},
				homeDir,
			}),
		).toBe("unwritable");
	});
});

describe("otelHeadersHelperFor and helperFormOf", () => {
	const context = { platform: "linux" as const, env: {}, homeDir: "/home/u" };

	it("writes the launcher form, or the name when there is no fixed command", () => {
		expect(
			otelHeadersHelperFor(
				"/home/u/.local/share/harnessforce/bin/harnessforce",
			),
		).toBe("/home/u/.local/share/harnessforce/bin/harnessforce otel-headers");
		expect(otelHeadersHelperFor(undefined)).toBe("harnessforce otel-headers");
	});

	it("recognizes only the two forms login writes", () => {
		expect(helperFormOf("harnessforce otel-headers", context)).toBe("name");
		expect(
			helperFormOf(
				"/home/u/.local/share/harnessforce/bin/harnessforce otel-headers",
				context,
			),
		).toBe("fixed");
		for (const value of [undefined, 1, "/usr/bin/my-helper", "hf otel-headers"])
			expect(helperFormOf(value, context)).toBeUndefined();
	});

	it("recognizes the Windows launcher written with forward slashes", () => {
		expect(
			helperFormOf(
				"C:/Users/u/AppData/Local/harnessforce/bin/harnessforce.cmd otel-headers",
				{ platform: "win32", env: {}, homeDir: "C:\\Users\\u" },
			),
		).toBe("fixed");
	});
});

describe("syncFixedCli (the target of correlation.md「CLIの固定の場所」)", () => {
	// npmがglobalに導入したCLIの形: <prefix>/lib/node_modules/@harnessforce/cli/dist/bin.js と、PATHのbinからのlink。
	async function installCli(
		root: string,
		name = "@harnessforce/cli",
	): Promise<{ entry: string; binDir: string }> {
		const pkg = join(root, "lib", "node_modules", "pkg");
		await mkdir(join(pkg, "dist"), { recursive: true });
		await writeFile(join(pkg, "package.json"), JSON.stringify({ name }));
		const entry = join(pkg, "dist", "bin.js");
		await writeFile(entry, "#!/usr/bin/env node\n");
		await chmod(entry, 0o755);
		const binDir = join(root, "bin");
		await mkdir(binDir);
		await symlink(entry, join(binDir, "harnessforce"));
		return { entry, binDir };
	}

	const sync = (homeDir: string, selfEntry: string, path = "") =>
		syncFixedCli({
			context: { platform: "linux", env: { PATH: path }, homeDir },
			selfEntry,
			processCwd: homeDir,
		});
	const contextOf = (homeDir: string) => ({
		platform: "linux" as const,
		env: {},
		homeDir,
	});

	it.skipIf(process.platform === "win32")(
		"points at the CLI on PATH, so a reinstall in another Node.js version is followed",
		async () => {
			const homeDir = await tempHome();
			const old = await installCli(join(homeDir, "node-22.21.1"));
			const next = await installCli(join(homeDir, "node-22.23.5"));
			await pointFixedCliAt(old.entry, contextOf(homeDir));

			expect(await sync(homeDir, old.entry, next.binDir)).toBe("written");

			expect(await readFixedEntry(contextOf(homeDir))).toBe(
				await realpath(next.entry),
			);
		},
	);

	it.skipIf(process.platform === "win32")(
		"keeps the previous CLI when PATH no longer has one, and rewrites a stale launcher",
		async () => {
			const homeDir = await tempHome();
			const old = await installCli(join(homeDir, "node-22.21.1"));
			const self = await installCli(join(homeDir, "other"));
			await pointFixedCliAt(old.entry, contextOf(homeDir));
			await rm(launcherPath(contextOf(homeDir)));

			expect(await sync(homeDir, self.entry)).toBe("written");

			expect(await readFixedEntry(contextOf(homeDir))).toBe(old.entry);
			expect(await isFixedLauncherRunnable(contextOf(homeDir))).toBe(true);
		},
	);

	it.skipIf(process.platform === "win32")(
		"points at itself when nothing else is usable",
		async () => {
			const homeDir = await tempHome();
			const self = await installCli(join(homeDir, "node"));

			expect(await sync(homeDir, self.entry)).toBe("written");

			expect(await readFixedEntry(contextOf(homeDir))).toBe(self.entry);
		},
	);

	it.skipIf(process.platform === "win32")(
		"does not point at another package that installs the same bin name",
		async () => {
			const homeDir = await tempHome();
			const other = await installCli(join(homeDir, "sf"), "harnessforce");
			const self = await installCli(join(homeDir, "node"));

			expect(await sync(homeDir, self.entry, other.binDir)).toBe("written");

			// 別のpackageを飛ばし、起動したCLI自身を指す。
			expect(await readFixedEntry(contextOf(homeDir))).toBe(self.entry);
		},
	);

	it.skipIf(process.platform === "win32")(
		"does not point at an npx copy or a copy inside the current repository",
		async () => {
			const homeDir = await tempHome();
			const npx = await installCli(join(homeDir, ".npm", "_npx", "abc"));
			expect(await sync(homeDir, npx.entry)).toBe("unchanged");

			const repo = join(homeDir, "repo");
			const vendored = await installCli(join(repo, "node_modules", ".x"));
			await mkdir(join(repo, ".git"));
			expect(
				await syncFixedCli({
					context: { platform: "linux", env: {}, homeDir },
					selfEntry: vendored.entry,
					processCwd: repo,
				}),
			).toBe("unchanged");
			expect(await readFixedEntry(contextOf(homeDir))).toBeUndefined();
		},
	);

	it.skipIf(process.platform === "win32")(
		"skips an npx copy on PATH and keeps the CLI the fixed location points at",
		async () => {
			const homeDir = await tempHome();
			const kept = await installCli(join(homeDir, "node-22.21.1"));
			const npx = await installCli(join(homeDir, ".npm", "_npx", "abc"));
			const self = await installCli(join(homeDir, "self"));
			await pointFixedCliAt(kept.entry, contextOf(homeDir));

			await sync(homeDir, self.entry, npx.binDir);

			expect(await readFixedEntry(contextOf(homeDir))).toBe(kept.entry);
		},
	);

	it.skipIf(process.platform === "win32")(
		"keeps the CLI the fixed location points at when harnessforce on PATH is not a Node.js script",
		async () => {
			const homeDir = await tempHome();
			const kept = await installCli(join(homeDir, "node-22.21.1"));
			const self = await installCli(join(homeDir, "self"));
			const binDir = join(homeDir, "native-bin");
			await mkdir(binDir);
			await writeFile(join(binDir, "harnessforce"), "#!/bin/sh\n");
			await chmod(join(binDir, "harnessforce"), 0o755);
			await pointFixedCliAt(kept.entry, contextOf(homeDir));

			await sync(homeDir, self.entry, binDir);

			expect(await readFixedEntry(contextOf(homeDir))).toBe(kept.entry);
		},
	);
});

describe("Windows commands (correlation.md「CLIの固定の場所」と「Codex」)", () => {
	const windows = {
		platform: "win32" as const,
		env: {},
		homeDir: "C:\\Users\\u",
	};
	const launcher = "C:/Users/u/AppData/Local/harnessforce/bin/harnessforce.cmd";

	it("puts the launcher in commandWindows and keeps the name in command", () => {
		expect(codexCommandHeads(launcher, "win32")).toEqual({
			command: "harnessforce",
			commandWindows: launcher,
		});
		expect(codexCommandHeads(undefined, "win32")).toEqual({
			command: "harnessforce",
			commandWindows: "harnessforce.cmd",
		});
	});

	it("puts the launcher in command on macOS and Linux", () => {
		expect(codexCommandHeads("/l/harnessforce", "darwin")).toEqual({
			command: "/l/harnessforce",
			commandWindows: "harnessforce.cmd",
		});
	});

	it("recognizes the heads login writes on Windows, so logout removes them", () => {
		for (const head of ["harnessforce", "harnessforce.cmd", launcher])
			expect(isLoginCommandHead(head, windows)).toBe(true);
		expect(isLoginCommandHead("C:/tools/other.cmd", windows)).toBe(false);
	});

	it("does not recognize a launcher path with a space, which login never writes", () => {
		const spaced = { ...windows, homeDir: "C:\\Users\\John Doe" };
		expect(
			helperFormOf(
				"C:/Users/John Doe/AppData/Local/harnessforce/bin/harnessforce.cmd otel-headers",
				spaced,
			),
		).toBeUndefined();
	});

	it.runIf(process.platform === "win32")(
		"removes the launcher when the entry cannot be written into a .cmd and keeps cli.json",
		async () => {
			const homeDir = await tempHome();
			const context = { platform: "win32" as const, env: {}, homeDir };
			const safe = join(homeDir, "bin.js");
			const unsafe = join(homeDir, "a%b", "bin.js");
			await mkdir(join(homeDir, "a%b"));
			await writeFile(safe, "");
			await writeFile(unsafe, "");
			await pointFixedCliAt(safe, context);

			expect(await pointFixedCliAt(unsafe, context)).toBe("written");

			expect(await readFixedEntry(context)).toBe(unsafe);
			await expect(stat(launcherPath(context))).rejects.toThrow();
		},
	);
});
