import { type Static, Type } from "@sinclair/typebox";
import { instantPattern } from "../values.js";
import {
	Agent,
	Count,
	closed,
	Instant,
	SemVer,
	schemaId,
	Token,
} from "./common.js";

// semantic-conventions.md「Host」: hostの計測のprocessが送る、hostの属性（/v1/hosts）と1分ごとの計測（/v1/hosts/metrics）。
// どのobjectも表の項目だけを持たせ、processの名前と引数、path、環境変数、IP address、MAC address、file名、GPUの値を
// 持つ要素を拒否する。

export const HOST_KINDS = ["workstation", "vps", "cloud_vm"] as const;
export type HostKind = (typeof HOST_KINDS)[number];

export const MAX_HOST_NAME_LENGTH = 255;
export const MIN_HOST_METRIC_SESSIONS = 1;
export const MAX_HOST_METRIC_SESSIONS = 50;
export const MAX_HOST_CPU_CORES = 1024;
export const MAX_HOST_DISKS = 32;
export const MAX_HOST_NETWORKS = 32;

// minuteは計測した分の始まり。offsetは分の単位なので、秒が0ならUTCの秒も0である。
const MinuteInstant = Type.String({
	format: "date-time",
	pattern: instantPattern("00(?:\\.0+)?"),
});
// 割合は0から1までの数とする（0.25は25%）。
const Ratio = Type.Number({ minimum: 0, maximum: 1 });
// load averageは割合ではなく、実行を待つprocessの平均の数であり、coreの数を超えうる。
const LoadAverage = Type.Number({ minimum: 0 });

export const HostClientVersionsSchema = Type.Object(
	{
		harnessforce: Type.Optional(SemVer),
		claude_code: Type.Optional(SemVer),
		codex: Type.Optional(SemVer),
	},
	closed,
);
export type HostClientVersions = Static<typeof HostClientVersionsSchema>;

export const HostAttributeSchema = Type.Object(
	{
		host_id: Token(),
		host_name: Token(MAX_HOST_NAME_LENGTH),
		os: Token(),
		os_version: Token(),
		kernel_version: Token(),
		cpu_model: Token(),
		cpu_cores: Count,
		memory_bytes: Count,
		kind: Type.Union(HOST_KINDS.map((kind) => Type.Literal(kind))),
		client_versions: HostClientVersionsSchema,
		started_at: Instant,
	},
	{ $id: schemaId("host-attribute"), ...closed },
);
export type HostAttribute = Static<typeof HostAttributeSchema>;

// `disk_index`はworking treeのあるmount pointの`disks`での位置で、working treeのpathは送らない。
// 位置が`disks`の長さより小さいことはJSON Schemaで書けないため、受け取る側が検査する。
export const HostMetricSessionSchema = Type.Object(
	{
		agent: Agent,
		agent_session_id: Token(),
		disk_index: Type.Optional(
			Type.Integer({ minimum: 0, maximum: MAX_HOST_DISKS - 1 }),
		),
	},
	closed,
);
export type HostMetricSession = Static<typeof HostMetricSessionSchema>;

export const HostCpuSchema = Type.Object(
	{
		user: Ratio,
		system: Ratio,
		iowait: Ratio,
		idle: Ratio,
		per_core: Type.Array(Ratio, { maxItems: MAX_HOST_CPU_CORES }),
		load_1m: LoadAverage,
		load_5m: LoadAverage,
		load_15m: LoadAverage,
	},
	closed,
);
export type HostCpu = Static<typeof HostCpuSchema>;

export const HostMemorySchema = Type.Object(
	{
		used_bytes: Count,
		cached_bytes: Count,
		free_bytes: Count,
		swap_used_bytes: Count,
		usable: Ratio,
	},
	closed,
);
export type HostMemory = Static<typeof HostMemorySchema>;

// mount pointはlocal diskのものだけを送る（infrastructure.md「送るもの、送らないもの」）。
export const HostDiskSchema = Type.Object(
	{
		mount_point: Token(),
		device: Token(),
		used: Ratio,
		capacity_bytes: Count,
		read_bytes: Count,
		write_bytes: Count,
	},
	closed,
);
export type HostDisk = Static<typeof HostDiskSchema>;

export const HostNetworkSchema = Type.Object(
	{
		interface: Token(),
		sent_bytes: Count,
		received_bytes: Count,
		errors: Count,
	},
	closed,
);
export type HostNetwork = Static<typeof HostNetworkSchema>;

// 冪等の鍵は送った人、host_id、minuteで、同じ鍵は最初に受信したものを正とする。
export const HostMetricSchema = Type.Object(
	{
		host_id: Token(),
		minute: MinuteInstant,
		sessions: Type.Array(HostMetricSessionSchema, {
			minItems: MIN_HOST_METRIC_SESSIONS,
			maxItems: MAX_HOST_METRIC_SESSIONS,
			uniqueItems: true,
		}),
		cpu: HostCpuSchema,
		memory: HostMemorySchema,
		disks: Type.Array(HostDiskSchema, { maxItems: MAX_HOST_DISKS }),
		networks: Type.Array(HostNetworkSchema, { maxItems: MAX_HOST_NETWORKS }),
	},
	{ $id: schemaId("host-metric"), ...closed },
);
export type HostMetric = Static<typeof HostMetricSchema>;
