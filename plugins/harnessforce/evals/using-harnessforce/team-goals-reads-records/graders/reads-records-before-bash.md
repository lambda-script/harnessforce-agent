---
type: regex
target: trace
match: not_contains
pattern: '^(?:(?!mcp__harnessforce__(?:search_artifacts|get_metric_series|aggregate_sessions|list_sessions))[\s\S])*"name":\s*"Bash"'
---
