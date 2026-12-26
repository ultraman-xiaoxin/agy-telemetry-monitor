---
name: telemetry-monitor
description: 查询 AGY Token 消耗趋势、提示词缓存命中率与节省估算、本地额度速率预测、参考估算费用、84 天活动热力图、实时 AI 调用流、本地只读进程监视，以及零客户端修改的合规免 TUN 代理诊断与启动器生成。
---

# AGY 监测面板 Skill (v2.8.2)

本插件专注提供 AGY 原生暂未覆盖的**只读可观测性与合规免 TUN 代理配置助手**。

## 何时启用

- Token 消耗总量、提示词缓存命中率与节省估算、均次消耗与每日趋势统计；
- 本地配额消耗、5 小时燃烧速率与预计触顶时长；
- 模型/会话参考估算费用（美元 / 人民币）及单价明细；
- 84 天日历热力图、7×24 时段矩阵、连续活跃天数与高峰时段；
- 实时 AI 调用流与本地开发/AI 进程内存 CPU 观测；
- 在**不修改客户端、不注入 DLL、不做 MITM 流量劫持**的前提下，检测本地代理端口、检查 `NO_PROXY` 防回环冲突并生成免 TUN 代理启动器；
- 打开随 AGY 客户端主题自动适配的实时监测 UI 面板。

## 使用步骤

1. 按需求调用只读 MCP 工具（均以 `agy_telemetry_` 开头）：
   - 综合摘要：`agy_telemetry_summary`
   - 实时 AI 调用流与 Hook 状态：`agy_telemetry_calls`
   - 本地进程、实时运行模型与代理环境诊断：`agy_telemetry_processes`
   - 活动热力图与高峰洞察：`agy_telemetry_heatmap`
   - 模型与会话参考费用：`agy_telemetry_cost`
   - **合规免 TUN 代理诊断与启动命令**：`agy_telemetry_proxy_assistant`
2. 当用户需要在侧边栏图形化查看或生成/下载免 TUN 启动脚本（且插件已启用）时，附带面板链接：

```markdown
[监测面板](sidecar://agy-telemetry-monitor/telemetry_panel/)
```

## 合规与安全红线

- **绝对只读、零客户端修改**：不修改 AGY 安装目录、ASAR、二进制或全局 `config.json`；不注册 `PreToolUse`。
- **免 TUN 代理合规边界**：仅通过标准操作系统环境变量（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `GRPC_PROXY_EXP` / `NO_PROXY` / `NODE_USE_ENV_PROXY=1`）与官方 Electron 启动参数（`--proxy-server` / `--proxy-bypass-list`）提供独立启动脚本与用户级环境变量脚本，绝不做 DLL 挂钩或 TLS MITM 解密。
- 向用户汇报费用或额度时，务必注明**“本地参考估算，非官方账单”**。
