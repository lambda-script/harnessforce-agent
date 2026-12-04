import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REQUIRED_CLI_VERSION } from "../src/required-cli-version.js";

// onboarding.md「setupの手順」の手順2、3と、client-updates.md「pluginが必要とするCLIの版」。
describe("/harnessforce:setup and the CLI version the plugin needs", () => {
	// Windowsのcheckoutは改行をCRLFへ変えるため、LFへ揃える。
	const body = readFileSync(
		new URL("../commands/setup.md", import.meta.url),
		"utf8",
	).replaceAll("\r\n", "\n");
	const section = (heading: string) => {
		const start = body.indexOf(heading);
		return body.slice(start, body.indexOf("\n## ", start + heading.length));
	};

	it("names the same version as the hook", () => {
		const named = [...body.matchAll(/CLI (\d+\.\d+\.\d+)/g)].map(
			(match) => match[1],
		);
		expect(named.length).toBeGreaterThan(0);
		expect(new Set(named)).toEqual(new Set([REQUIRED_CLI_VERSION]));
	});

	it("shows the update line without updating the CLI and stops at step 3", () => {
		const check = section("### CLI version this plugin needs");
		expect(check).toContain(
			`Harnessforce plugin needs CLI ${REQUIRED_CLI_VERSION} or later, but CLI <installed> is installed. Update it: \`npm install -g @harnessforce/cli@latest\``,
		);
		expect(check).toMatch(/do not update the CLI/);
		expect(check).toMatch(/stop at step 3/);
	});

	it("checks in step 3 when the CLI is already installed, and in step 2 before going to step 9", () => {
		for (const step of [
			"## 2. Check whether this run is after the restart",
			"## 3. Install the CLI",
		])
			expect(section(step)).toContain('"CLI version this plugin needs"');
		expect(body.indexOf("### CLI version this plugin needs")).toBeGreaterThan(
			body.indexOf("## 3. Install the CLI"),
		);
	});
});

// onboarding.md「Codexの`$harnessforce:setup`」と、client-updates.md「pluginが必要とするCLIの版」: Codexだけに配る
// `setup`、`status`、`import`も、CLIのcommandを起動する前に同じ版を判定し、古ければ同じ1行で止まる。`help`は判定しない。
describe("the Codex skills and the CLI version the plugin needs", () => {
	const read = (skill: string) =>
		readFileSync(
			new URL(`../codex/skills/${skill}/SKILL.md`, import.meta.url),
			"utf8",
		).replaceAll("\r\n", "\n");
	const UPDATE_LINE = `> Harnessforce plugin needs CLI ${REQUIRED_CLI_VERSION} or later, but CLI <installed> is installed. Update it: \`npm install -g @harnessforce/cli@latest\``;

	it.each(["setup", "status", "import"])(
		"%s names the same version and shows the update line",
		(skill) => {
			const body = read(skill);
			const named = [...body.matchAll(/CLI (\d+\.\d+\.\d+)/g)].map(
				(match) => match[1],
			);
			expect(named.length).toBeGreaterThan(0);
			expect(new Set(named)).toEqual(new Set([REQUIRED_CLI_VERSION]));
			expect(body).toContain("### CLI version this plugin needs");
			expect(body).toContain(UPDATE_LINE);
			expect(body).toMatch(/do not update the CLI/);
		},
	);

	it.each(["status", "import"])(
		"%s checks the version before running any other CLI command",
		(skill) => {
			const body = read(skill);
			const check = body.indexOf("### CLI version this plugin needs");
			expect(check).toBeGreaterThan(body.indexOf("`harnessforce --version`"));
			for (const command of [
				"harnessforce status",
				"harnessforce import",
				"harnessforce top",
			]) {
				const at = body.indexOf(`\n${command}`);
				if (at >= 0) expect(at).toBeGreaterThan(check);
			}
			expect(body).toMatch(/stop without running any other command/);
		},
	);

	it("setup checks in step 3 and in step 2 before going to step 9, as /harnessforce:setup does", () => {
		const body = read("setup");
		const section = (heading: string) => {
			const start = body.indexOf(heading);
			return body.slice(start, body.indexOf("\n## ", start + heading.length));
		};
		for (const step of [
			"## 2. Check whether this run is after the restart",
			"## 3. Install the CLI",
		])
			expect(section(step)).toContain('"CLI version this plugin needs"');
		expect(body).toMatch(/stop at step 3/);
	});

	it("help does not check the version", () =>
		expect(read("help")).not.toContain("CLI version this plugin needs"));
});
