import { AnalysisReportSchema } from "./schemas/analysis-report.js";
import { ConfigSnapshotSchema } from "./schemas/config-snapshot.js";
import { HostAttributeSchema, HostMetricSchema } from "./schemas/host.js";
import { IngestEventSchema } from "./schemas/ingest-items.js";
import { SessionImportSchema } from "./schemas/session-import.js";
import { SessionRegistrationSchema } from "./schemas/session-registration.js";
import { SessionTurnSchema } from "./schemas/session-turn.js";
import { SessionUsageSummarySchema } from "./schemas/session-usage-summary.js";
import { SessionWaitSchema } from "./schemas/session-wait.js";
import { SessionWorkLocationSchema } from "./schemas/session-work-location.js";

export * from "./attributes.js";
export {
	MCP_AGENT_QUERIES,
	MCP_AGENT_QUERY_WORD,
	MCP_AGENT_QUERY_WORD_PATTERN,
	MCP_AGENT_TOOLS,
	type McpAgentToolName,
	openResult,
} from "./contracts/mcp-agent.js";
export {
	CONTENT_RETENTION_DAYS,
	CONTENT_VISIBILITIES,
	ISSUE_SESSION_COMMON_ERROR_CODES,
	ISSUE_SESSION_REQUESTS,
	type IssueSessionRequestName,
	REPOSITORY_LINK_COMMON_ERROR_CODES,
	REPOSITORY_LINK_REQUESTS,
	type RepositoryLinkRequestName,
	type RepositoryStatusResponse,
	RepositoryStatusResponseSchema,
	SESSION_RESEND_REQUESTS,
	type SessionResendRequestName,
	type WorkspaceResponse,
	WorkspaceResponseSchema,
} from "./contracts/read-api.js";
export {
	REDACTION_KINDS,
	REDACTION_RULES,
	type RedactedText,
	type RedactionKind,
	type RedactionRule,
	type RedactOptions,
	redactText,
} from "./redaction.js";
export { normalizeRepository } from "./repository.js";
export * from "./schemas/analysis-report.js";
export { AGENTS, SEMCONV_MAJOR, schemaId } from "./schemas/common.js";
export * from "./schemas/config-snapshot.js";
export * from "./schemas/host.js";
export * from "./schemas/ingest-items.js";
export * from "./schemas/repository-rules.js";
export * from "./schemas/session-import.js";
export {
	HOST_METRICS_STATES,
	type HostMetricsState,
	REGISTRATION_SOURCES,
	type SendConfiguration,
	SendConfigurationSchema,
	type SessionRegistration,
	SessionRegistrationSchema,
} from "./schemas/session-registration.js";
export * from "./schemas/session-turn.js";
export * from "./schemas/session-usage-summary.js";
export * from "./schemas/session-wait.js";
export * from "./schemas/session-work-location.js";
export { isInstant, isToken } from "./values.js";

// 利用側はこの一覧から、自分のvalidatorでschemaをcompileする。Workers上ではコード生成を伴わないvalidatorを選ぶ。
export const SCHEMAS = {
	"session-registration": SessionRegistrationSchema,
	"session-import": SessionImportSchema,
	"config-snapshot": ConfigSnapshotSchema,
	"analysis-report": AnalysisReportSchema,
	"session-usage-summary": SessionUsageSummarySchema,
	"session-work-location": SessionWorkLocationSchema,
	"session-wait": SessionWaitSchema,
	"session-turn": SessionTurnSchema,
	"ingest-event": IngestEventSchema,
	"host-attribute": HostAttributeSchema,
	"host-metric": HostMetricSchema,
} as const;
