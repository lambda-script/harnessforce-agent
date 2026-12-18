import { describe, expect, it } from "vitest";
import {
	nodeEnginesRange,
	nodeUpgradeTarget,
	vulnerableNodeLine,
} from "../src/node-security.js";

describe("nodeUpgradeTarget", () => {
	// 修正前と修正後の境界。
	it.each([
		["26.15.0", "26.15.1"],
		["26.5.0", "26.15.1"],
		["22.23.5", "22.24.0"],
		["22.0.0", "22.24.0"],
		["24.23.9", "24.24.0"],
		["24.22.0", "24.24.0"],
	])("asks %s to update to %s", (running, target) =>
		expect(nodeUpgradeTarget(running)).toBe(target),
	);

	it.each([
		"26.15.1",
		"26.15.2",
		"26.16.0",
		"22.24.0",
		"22.25.1",
		"24.24.0",
		"24.30.0",
		"27.0.0",
		"v26.15.1",
	])("says nothing on the fixed %s", (running) =>
		expect(nodeUpgradeTarget(running)).toBeUndefined(),
	);

	// 保守の終わったmajorは、より新しい最初の修正済みの系統へ案内する。
	it.each([
		["18.20.8", "22.24.0"],
		["20.19.0", "22.24.0"],
		["23.11.0", "24.24.0"],
		["25.9.0", "26.15.1"],
	])("asks the retired %s to move to %s", (running, target) =>
		expect(nodeUpgradeTarget(running)).toBe(target),
	);

	it("leaves a version it cannot read alone", () =>
		expect(nodeUpgradeTarget("not-a-version")).toBeUndefined());
});

describe("vulnerableNodeLine", () => {
	it("states the running version and the version to update to in one line", () =>
		expect(vulnerableNodeLine("26.15.0")).toBe(
			"Node.js 26.15.0 has unfixed security issues. Update Node.js to 26.15.1 or later",
		));

	it("prints nothing on a fixed version", () =>
		expect(vulnerableNodeLine("26.15.1")).toBeUndefined());
});

describe("nodeEnginesRange", () => {
	it("allows only the fixed lines", () =>
		expect(nodeEnginesRange()).toBe("^22.24.0 || ^24.24.0 || >=26.15.1"));
});
