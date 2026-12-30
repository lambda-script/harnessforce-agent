import { writeTree } from "@harnessforce/test-support/write-tree";
import { describe, expect, it } from "vitest";
import { components, fileHash, fixture } from "./support.js";

const CLOUD = { CLAUDE_CODE_REMOTE: "true" };
const json = (value: unknown) => JSON.stringify(value);
const ROOT = ".claude/plugins/synced/account_1";

function syncedPlugin(
	home: string,
	directory: string,
	name: string,
	marketplace?: string,
) {
	writeTree(home, {
		[`${ROOT}/${directory}/.claude-plugin/plugin.json`]: json({
			name,
			version: "1.2.0",
		}),
		[`${ROOT}/${directory}/skills/ship/SKILL.md`]: "ship",
		...(marketplace
			? {
					[`${ROOT}/${directory}.meta.json`]: json({
						marketplace_name: marketplace,
					}),
				}
			: {}),
	});
}

describe("the plugins a cloud session syncs from the account", () => {
	it("collects them under the identifiers a machine would give them", async () => {
		const f = fixture(CLOUD);
		syncedPlugin(f.options.homeDir, "deploy", "deploy", "acme");
		syncedPlugin(f.options.homeDir, "0f3a", "legal");
		expect(await components(f.options)).toEqual([
			{
				kind: "skill",
				source: "plugin",
				id: "deploy@acme:ship",
				version: "1.2.0",
				hash: fileHash("ship"),
			},
			{
				kind: "skill",
				source: "plugin",
				id: "legal@synced:ship",
				version: "1.2.0",
				hash: fileHash("ship"),
			},
		]);
	});

	it("leaves out a disabled one and a second copy of the same one", async () => {
		const f = fixture(CLOUD);
		f.home({
			".claude/settings.json": json({
				enabledPlugins: { "off@synced": false },
			}),
		});
		syncedPlugin(f.options.homeDir, "off", "off", "acme");
		syncedPlugin(f.options.homeDir, "one", "deploy", "acme");
		syncedPlugin(f.options.homeDir, "two", "deploy", "acme");
		expect((await components(f.options)).map((c) => c.id)).toEqual([
			"deploy@acme:ship",
		]);
	});

	it("counts a plugin once when it is also installed in the machine", async () => {
		const f = fixture(CLOUD);
		f.home({
			".claude/settings.json": json({
				enabledPlugins: { "deploy@acme": true },
			}),
			".claude/plugins/cache/acme/deploy/2.0.0/skills/ship/SKILL.md": "ship",
		});
		syncedPlugin(f.options.homeDir, "deploy", "deploy", "acme");
		expect(await components(f.options)).toMatchObject([
			{ id: "deploy@acme:ship", version: "2.0.0" },
		]);
	});

	it("reads none of them on a machine", async () => {
		const f = fixture();
		syncedPlugin(f.options.homeDir, "deploy", "deploy", "acme");
		expect(await components(f.options)).toEqual([]);
	});
});
