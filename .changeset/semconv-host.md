---
"@harnessforce/semconv": minor
---

Add the host attribute (`HostAttributeSchema`, `/v1/hosts`) and the host metric (`HostMetricSchema`,
`/v1/hosts/metrics`) that the host measuring process sends, as `host-attribute` and `host-metric` in `SCHEMAS`, with
`HOST_KINDS` (`workstation`, `vps`, `cloud_vm`). A session registration's `send_configuration` may now carry
`host_metrics` (`on`, `off`, `windows`, `container`, listed in `HOST_METRICS_STATES`), so Harnessforce can tell a
machine that does not measure its host from one that sent nothing.
