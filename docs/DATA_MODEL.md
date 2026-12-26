# 数据模型与接口契约 (`DATA_MODEL.md` · v2.4.0)

## 1. `GET /api/telemetry` 响应模型

Query 参数：`conversationId?`, `scope` (`current` | `all`), `range` (`session` | `24h` | `7d` | `30d` | `all`), `etag?`。

核心字段：
- `meta`: `{ generatedAt, activeConversationId, conversationCount, scope, range, enricherAvailable, hookEventsTotal, complianceNotice }`
- `conversations[]`: `{ id, title, updatedAt, requestCount, inputTokens, outputTokens, totalTokens, totalCostUsd, status }`
- `kpis`: `{ requests, inputTokens, outputTokens, totalTokens, avgTokensPerCall, totalCostUsd, avgCostPerCallUsd, activeCallCount, recentCallCount }`
- `dailyTrend[]`: `[{ date, requests, inputTokens, outputTokens, totalTokens, costUsd }]`
- `callStream[]`: 最近 100 条调用 `{ id, conversationId, conversationTitle, stepIndex, createdAt, model, modelLabel, inputTokens, outputTokens, totalTokens, costUsd, tools, status }`
- `inFlight[]`: 由被动 Hook (`PreInvocation`) 识别的进行中会话
- `quota`: `{ fiveHour, dailyRequests, monthlyRequests, dailyTokens, monthlyCostUsd, pace: { requestsPerHour5h, projectedDailyRequests, estHoursToDailyCap }, rateLimitEvents }`
- `heatmaps`: `{ daily (84 items), hourlyMatrix (7x24), insights: { activeDays, totalDays, currentStreakDays, avgDailyRequests, peakDay, peakHourLabel } }`
- `models[]`: `{ model, label, requests, inputTokens, outputTokens, totalTokens, costUsd, sharePct, unitPricing: { key, inputPer1M, cacheReadPer1M, outputPer1M, source } }`
- `hooksSummary`: `{ totalEvents, activeSessions, recentEvents }`
- `processes`: `{ self, liveModel: { model, label, displayName, source, sourceLabel, updatedAt, conversationId, isGenerating, inFlight, recentModels, provenanceNote }, processes: [{ name, pid, memoryMB, cpuSec, role, activeModel, activeModelLabel, activeModels, activeModelLabels, modelSource, isGenerating }], processCount, totalMemoryMB, proxyEnv, sampledAt }`
- `config`: `${PLUGIN_DATA}/config.json` 当前配置（不含自定义单价覆盖）

---

## 2. Sidecar HTTP 端点清单（全部为同步处理器）

- `GET /`、`GET /styles.css`、`GET /app.js`、`GET /logo.svg`：静态页面与前端资源。
- `GET /preload.js`：AGY 客户端环境由宿主提供真实脚本；standalone 预览模式提供空 stub。
- `GET /api/processes`：单独返回最新缓存的只读进程与代理环境诊断快照。
- `GET /api/export?format=csv|json&scope=...&range=...`：导出带 UTF-8 BOM 中文表头的 CSV 或完整快照 JSON。
- `GET /api/config` & `POST /api/config`：读写显示币种（`USD` | `CNY`）与 `proxyAssistant` 配置；历史自定义单价字段自动忽略。
- `GET /api/proxy/status`：返回系统代理检测、`HKCU:\Environment` 完整度校验（`userEnv`）、`127.0.0.1` 常见代理端口探测、6 项合规体检（`checks`）、`restartRequired`、`lastError` 及 5 套启动脚本内容。
- `POST /api/proxy/test` & `GET /api/proxy/test?testId=...`：发起并轮询代理端口 TCP 延迟探测；传入 `verifyTunnel: true` 时额外执行 `HTTP CONNECT generativelanguage.googleapis.com:443` 隧道握手检测。
- `POST /api/proxy/toggle` & `GET /api/proxy/toggle?jobId=...`：一键开启/关闭 Windows 用户级代理环境变量（成功后才落盘 `enabled`，失败自动回滚并记录 `lastError`）。
- `POST /api/proxy/generate`：保存 `proxyAssistant` 配置并在 `${PLUGIN_DATA}/proxy-launchers/` 生成全部 5 个启动/环境变量脚本。
- `POST /api/proxy/launch`：通过外部合规脚本 `launch-agy-proxy.ps1` 拉起代理模式 Antigravity。
- `GET /api/proxy/download?file=<name>`：按 `ALLOWED_SCRIPT_NAMES` 白名单校验下载指定脚本文件。

---

## 3. MCP 工具列表 (`mcp/server.mjs`)

| 工具名 | 参数 | 说明 |
| :--- | :--- | :--- |
| `agy_telemetry_summary` | `conversationId?`, `scope?`, `range?` | Token、官方参考费用、调用速率与进程数综合摘要 |
| `agy_telemetry_calls` | `conversationId?`, `model?`, `limit?` | 实时 AI 调用流与进行中 Hook 状态 |
| `agy_telemetry_processes` | `conversationId?` | 允许列表本地进程资源、AGY 进程关联实时运行模型、插件自检及脱敏代理环境变量 |
| `agy_telemetry_heatmap` | `range?` | 84 天热力图、7×24 矩阵与高峰/连击洞察 |
| `agy_telemetry_cost` | `range?`, `currency?` | 按模型汇总基于官方 API 公开定价的参考估算费用 |
| `agy_telemetry_proxy_assistant` | `{}` | 合规免 TUN 代理诊断、端口探测与启动命令生成 |
