export const sessionRegistration = {
	agent: "claude_code",
	agent_session_id: "0b4c6c1e-6d7a-4a51-9f39-2f0e7f3a9c10",
	first_prompt_id: "5d2f0c3e-1111-4c7a-8e21-1f2a3b4c5d6e",
	repository: "github.com/acme/web",
	branch: "eng-42-login",
	commit: "3f786850e387550fdab836ed7e6dc881de23001b",
	issue_identifier: "ENG-42",
	source: "cli",
	started_at: "2026-09-26T09:00:00+09:00",
};

export const sessionImport = {
	...sessionRegistration,
	issue_identifier: undefined,
	source: "import",
	ended_at: "2026-09-26T01:30:00Z",
	model: "claude-opus-4-1",
	input_tokens: 120000,
	output_tokens: 8000,
	tool_calls: [
		{ tool: "Bash", calls: 12, failures: 1 },
		{ tool: "Edit", calls: 5, failures: 0 },
	],
	parser_version: "0.1.0",
};
delete (sessionImport as Record<string, unknown>).issue_identifier;

export const sessionWorkLocation = {
	agent: "codex",
	agent_session_id: sessionRegistration.agent_session_id,
	locations: [
		{ repository: "github.com/acme/web", branch: "main" },
		{ repository: "github.com/acme/web", branch: "eng-42-login" },
	],
};

export const configSnapshot = {
	agent: "claude_code",
	agent_session_id: sessionRegistration.agent_session_id,
	components: [
		{
			kind: "skill",
			id: "tdd-workflow",
			version: "1.2.0",
			source: "repository",
			hash: "a".repeat(64),
		},
		{
			kind: "permissions",
			id: "project",
			source: "repository",
			hash: "b".repeat(64),
		},
		{
			kind: "mcp_server",
			id: "harnessforce",
			source: "user",
			hash: "c".repeat(64),
		},
	],
};

const measuredIntervention = {
	measurement: "measured",
	count: 3,
	wait_seconds_median: 42.5,
};
const notMeasured = {
	measurement: "not_measured",
	count: null,
	wait_seconds_median: null,
};
const loop = {
	measurement: "measured",
	occurrences: 1,
	interventions: 2,
	duration_seconds_median: 600,
};
const zeroProposal = { shown: 0, applied_detected: 0 };

export const analysisReport = {
	agent: "claude_code",
	agent_session_id: sessionRegistration.agent_session_id,
	first_prompt_id: sessionRegistration.first_prompt_id,
	started_at: "2026-09-26T00:00:00Z",
	analyzer_version: "0.1.0",
	parser_version: "0.1.0",
	interventions: {
		approval: notMeasured,
		continue: measuredIntervention,
		ci_relay: measuredIntervention,
		review_relay: measuredIntervention,
		answer: notMeasured,
		other: measuredIntervention,
	},
	loops: {
		issue_to_pr: loop,
		ci_fix: loop,
		review_response: loop,
		test_fix: loop,
		lint_fix: loop,
		dependency_update: {
			measurement: "not_measured",
			occurrences: null,
			interventions: null,
			duration_seconds_median: null,
		},
	},
	mcp_servers: [
		{
			server: "harnessforce",
			calls: 4,
			failures: null,
			configured: true,
			measurement: "measured",
			failures_measurement: "not_measured",
		},
		{
			server: "unlisted",
			calls: 1,
			failures: 0,
			configured: false,
			measurement: "measured",
			failures_measurement: "measured",
		},
	],
	proposals: {
		permissions: { shown: 1, applied_detected: 0 },
		hook: zeroProposal,
		skill: zeroProposal,
		rule: zeroProposal,
		agent: zeroProposal,
		command: zeroProposal,
		loop_prompt: zeroProposal,
		mcp_config: zeroProposal,
		claude_md: zeroProposal,
	},
	records_skipped: 2,
};

export const sessionUsageSummary = {
	agent: "claude_code",
	agent_session_id: sessionRegistration.agent_session_id,
	first_prompt_id: sessionRegistration.first_prompt_id,
	started_at: "2026-09-26T00:00:00Z",
	last_event_at: "2026-09-26T10:30:00+09:00",
	collector_version: "0.1.0",
	skills: {
		items: [{ name: "fix-ci", calls: 2, failures: 0 }],
		other: { calls: 1, failures: 0 },
	},
	commands: { items: [{ name: "deploy", calls: 1 }], other: { calls: 0 } },
	subagents: { items: [], other: { calls: 0, failures: 0 } },
	mcp_servers: {
		items: [{ name: "github", calls: 3, failures: 1 }],
		other: { calls: 0, failures: 0 },
	},
	permission_requests: 4,
	compactions: { auto: 1, manual: 0 },
};

export const ingestEvent = {
	event_id: "ci-2026-09-26-001",
	event_type: "ci.completed",
	occurred_at: "2026-09-26T04:00:00Z",
	actor_type: "integration",
	actor_id: "ci-bot",
	project_key: "OPS",
	entity: { type: "ci_run", id: "build-1842" },
	payload: { conclusion: "success" },
};

export const hostAttribute = {
	host_id: "8f14e45f-ceea-467a-9f0b-3c1d2e5a7b90",
	host_name: "ada-workstation",
	os: "Ubuntu",
	os_version: "24.04",
	kernel_version: "6.8.0-45-generic",
	cpu_model: "AMD_Ryzen_9_7950X",
	cpu_cores: 16,
	memory_bytes: 68719476736,
	kind: "workstation",
	client_versions: { harnessforce: "0.12.0", claude_code: "2.1.277" },
	started_at: "2026-09-26T09:00:00+09:00",
};

export const hostMetric = {
	host_id: hostAttribute.host_id,
	minute: "2026-09-26T00:01:00Z",
	sessions: [
		{
			agent: "claude_code",
			agent_session_id: sessionRegistration.agent_session_id,
			disk_index: 0,
		},
		{ agent: "codex", agent_session_id: "codex-session-1" },
	],
	cpu: {
		user: 0.25,
		system: 0.05,
		iowait: 0,
		idle: 0.7,
		per_core: [0.5, 0.1],
		load_1m: 2.5,
		load_5m: 1.75,
		load_15m: 1,
	},
	memory: {
		used_bytes: 8589934592,
		cached_bytes: 4294967296,
		free_bytes: 2147483648,
		swap_used_bytes: 0,
		usable: 0.4,
	},
	disks: [
		{
			mount_point: "/",
			device: "nvme0n1p2",
			used: 0.6,
			capacity_bytes: 1000204886016,
			read_bytes: 1048576,
			write_bytes: 2097152,
		},
	],
	networks: [
		{ interface: "eth0", sent_bytes: 4096, received_bytes: 8192, errors: 0 },
	],
};
