import { compileSchema } from "@harnessforce/test-support/validator";
import { describe, expect, it } from "vitest";
import { HostAttributeSchema, HostMetricSchema } from "../src/schemas/host.js";
import { hostAttribute, hostMetric } from "./support/fixtures.js";

const checkAttribute = compileSchema(HostAttributeSchema);
const checkMetric = compileSchema(HostMetricSchema);
const without = (value: Record<string, unknown>, key: string) =>
	Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

describe("host attribute", () => {
	it("accepts the example", () =>
		expect(checkAttribute(hostAttribute)).toBe(true));

	it.each(["workstation", "vps", "cloud_vm"])("accepts the kind %s", (kind) =>
		expect(checkAttribute({ ...hostAttribute, kind })).toBe(true),
	);

	it("accepts a 255-character host name and no client versions", () =>
		expect(
			checkAttribute({
				...hostAttribute,
				host_name: "h".repeat(255),
				client_versions: {},
			}),
		).toBe(true));

	it.each(Object.keys(hostAttribute))("rejects a missing %s", (key) =>
		expect(checkAttribute(without(hostAttribute, key))).toBe(false),
	);

	it.each([
		["a 256-character host name", { host_name: "h".repeat(256) }],
		["a host name with a space", { host_name: "ada workstation" }],
		["an unknown kind", { kind: "container" }],
		["a negative core count", { cpu_cores: -1 }],
		["a fractional memory size", { memory_bytes: 1.5 }],
		["an offset-less start", { started_at: "2026-09-26T09:00:00" }],
		[
			"a client version that is not semver",
			{ client_versions: { harnessforce: "v1" } },
		],
		["an unknown client", { client_versions: { cursor: "1.0.0" } }],
		["an IP address", { ip_address: "192.0.2.1" }],
		["a MAC address", { mac_address: "00:00:5e:00:53:01" }],
		["a user name", { user: "ada" }],
	])("rejects %s", (_, patch) =>
		expect(checkAttribute({ ...hostAttribute, ...patch })).toBe(false),
	);
});

const session = (id: string) => ({
	agent: "claude_code",
	agent_session_id: id,
});
const disk = (mountPoint: string) => ({
	...hostMetric.disks[0],
	mount_point: mountPoint,
});
const network = (name: string) => ({
	...hostMetric.networks[0],
	interface: name,
});

describe("host metric", () => {
	it("accepts the example", () => expect(checkMetric(hostMetric)).toBe(true));

	it("accepts the limits of each list", () =>
		expect(
			checkMetric({
				...hostMetric,
				sessions: Array.from({ length: 50 }, (_, i) => session(`s${i}`)),
				cpu: { ...hostMetric.cpu, per_core: Array(1024).fill(1) },
				disks: Array.from({ length: 32 }, (_, i) => disk(`/d${i}`)),
				networks: Array.from({ length: 32 }, (_, i) => network(`n${i}`)),
			}),
		).toBe(true));

	it("accepts no disks, no networks and no cores", () =>
		expect(
			checkMetric({
				...hostMetric,
				sessions: [session("s0")],
				cpu: { ...hostMetric.cpu, per_core: [] },
				disks: [],
				networks: [],
			}),
		).toBe(true));

	it.each([
		"2026-09-26T09:01:00+09:00",
		"2026-09-26T00:01:00.000Z",
		"2026-09-26T05:31:00+05:30",
	])("accepts the minute %s", (minute) =>
		expect(checkMetric({ ...hostMetric, minute })).toBe(true),
	);

	it.each(Object.keys(hostMetric))("rejects a missing %s", (key) =>
		expect(checkMetric(without(hostMetric, key))).toBe(false),
	);

	it.each([
		["a minute with seconds", { minute: "2026-09-26T00:01:30Z" }],
		["a minute with a fraction", { minute: "2026-09-26T00:01:00.5Z" }],
		["an offset-less minute", { minute: "2026-09-26T00:01:00" }],
		["no sessions", { sessions: [] }],
		[
			"fifty-one sessions",
			{ sessions: Array.from({ length: 51 }, (_, i) => session(`s${i}`)) },
		],
		["a repeated session", { sessions: [session("s0"), session("s0")] }],
		[
			"a session with a working tree path",
			{ sessions: [{ ...session("s0"), cwd: "/home/ada/web" }] },
		],
		[
			"a session with a negative disk index",
			{ sessions: [{ ...session("s0"), disk_index: -1 }] },
		],
		[
			"a session with a disk index past the last disk",
			{ sessions: [{ ...session("s0"), disk_index: 32 }] },
		],
		[
			"thirty-three disks",
			{ disks: Array.from({ length: 33 }, (_, i) => disk(`/d${i}`)) },
		],
		[
			"thirty-three networks",
			{ networks: Array.from({ length: 33 }, (_, i) => network(`n${i}`)) },
		],
		["a GPU", { gpu: { used: 0.5 } }],
		["processes", { processes: [{ name: "node", args: "server.js" }] }],
		["environment variables", { env: { HOME: "/home/ada" } }],
	])("rejects %s", (_, patch) =>
		expect(checkMetric({ ...hostMetric, ...patch })).toBe(false),
	);

	it.each([
		["a ratio above one", { user: 1.01 }],
		["a negative ratio", { idle: -0.1 }],
		["a core ratio above one", { per_core: [1.5] }],
		["1,025 cores", { per_core: Array(1025).fill(0) }],
		["a negative load", { load_1m: -1 }],
		["a missing load", { load_15m: undefined }],
		["a steal time", { steal: 0 }],
	])("rejects cpu with %s", (_, patch) =>
		expect(
			checkMetric(
				JSON.parse(
					JSON.stringify({
						...hostMetric,
						cpu: { ...hostMetric.cpu, ...patch },
					}),
				),
			),
		).toBe(false),
	);

	it.each([
		["a usable ratio above one", { usable: 2 }],
		["a fractional byte count", { used_bytes: 0.5 }],
		["a missing swap", { swap_used_bytes: undefined }],
		["an unknown field", { total_bytes: 1 }],
	])("rejects memory with %s", (_, patch) =>
		expect(
			checkMetric(
				JSON.parse(
					JSON.stringify({
						...hostMetric,
						memory: { ...hostMetric.memory, ...patch },
					}),
				),
			),
		).toBe(false),
	);

	it.each([
		["a used ratio above one", { used: 1.2 }],
		["a mount point with a space", { mount_point: "/mnt/my disk" }],
		["a file name", { file: "data.db" }],
		["a missing device", { device: undefined }],
	])("rejects a disk with %s", (_, patch) =>
		expect(
			checkMetric(
				JSON.parse(
					JSON.stringify({
						...hostMetric,
						disks: [disk("/"), { ...disk("/"), ...patch }],
					}),
				),
			),
		).toBe(false),
	);

	it.each([
		["an IP address", { address: "192.0.2.1" }],
		["a MAC address", { mac: "00:00:5e:00:53:01" }],
		["a negative error count", { errors: -1 }],
	])("rejects a network with %s", (_, patch) =>
		expect(
			checkMetric({
				...hostMetric,
				networks: [{ ...network("eth0"), ...patch }],
			}),
		).toBe(false),
	);
});
