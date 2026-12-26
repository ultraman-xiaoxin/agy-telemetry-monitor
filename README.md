# AGY 监测面板 (`agy-telemetry-monitor` v2.9.0)

**Official-compliant local read-only MCP server, telemetry monitor, and Non-TUN proxy assistant for Google Antigravity (AGY).**

> **官方合规与零封号风险声明**：本插件**严格遵守 Google Antigravity (AGY) 官方协议、服务条款与插件规范，无任何违背官方规则的操作，不存在封号风险**。所有监测均基于本地只读文件与官方标准扩展接口实现，**零客户端修改、零配置篡改、零 DLL 注入、零内存补丁、零 TLS/MITM 流量劫持、零账号凭证读取或外部遥测上传**。详见 [合规性与安全设计](./docs/COMPLIANCE_AND_SECURITY.md)。

面向 Google Antigravity (AGY) 的**官方合规本地只读监测与免 TUN 代理助手插件**。提供 AGY 原生之外的量化观测能力，包括提示词缓存命中率与费用节省估算、低延迟本地增量索引缓存、客户端主题原生同步、实时 AI 调用流、本地进程只读监视，以及零客户端修改的**免 TUN 代理助手**。

---

## v2.9.0 / v2.8.x 变更说明

- **Apple Liquid Glass（液态玻璃）主题与 AGY 宿主主题实时融合**：
  - 参照 [Apple 官方设计指南（Liquid Glass / Materials / Concentricity / Typography）](https://developer.apple.com/cn/design/) 新增内置「**液态玻璃 · 融合主题**」模式：严格区分**悬浮液态玻璃功能层**（侧边栏、悬浮顶栏、胶囊分段控件、按钮、弹窗与 Tooltip，带 `backdrop-filter` 光学模糊、菲涅尔高光描边与细微指针光晕）与**克制半透明内容层**（Bento 卡片与数据表格），并遵守同心圆角几何（`22px` → `20px` → `12px` / `999px` 胶囊）。
  - **深度融合 AGY 宿主主题**：只读实时采样 AGY `/preload.js` 注入的 `--background`、`--card`、`--foreground`、`--muted-foreground`、`--primary`、`--primary-foreground`，自动适配深/浅双极性与宿主主题色（如 `Denia`、`One Dark`、`Catppuccin`、`Default` 等），并内置 WCAG AA/AAA 对比度校验守卫，完整支持 `prefers-reduced-transparency`、`prefers-contrast`、`prefers-reduced-motion` 与 `forced-colors`。
  - **Apple 字体排版体系**：采用 `SF Pro Display` / `SF Pro Text` / `PingFang SC` / `SF Mono` 光学分级字栈、13px macOS 标准正文基准、标题负字距与小字正字距调节，以及全量 `tabular-nums` 等宽数字对齐。

- **进程监视实时模型名动态识别（零硬编码、零客户端修改）**：
  - `agy_telemetry_processes` MCP 工具、`/api/processes` 接口及面板「调用与进程 → 本地只读进程监视器」新增**实时运行模型**归属展示：仅基于官方被动生命周期 Hook（`PreInvocation` / `PostToolUse` / `PostInvocation` / `SessionStart` / `Stop`）与本地只读 `transcript.jsonl` 动态解析当前 AGY 运行时（`Antigravity` / `language_server`）正在使用的真实模型名与并发子会话模型，无需等待 5 秒进程轮询缓存，且绝不读取进程命令行或内存。
  - 修复历史模型定价表前缀匹配覆盖新模型版本/变体名的问题（如 `claude-opus-6-high`、`claude-sonnet-4-6-medium`、`gpt-4o-mini` 等均严格按实时模型字符串动态呈现，不再被预置目录名截断），并修复 `<USER_SETTINGS_CHANGE>` 中含小数点版本号（如 `Claude Opus 5.5 (High)`、`Gemini 3.1 Pro`）被句号截断的问题。
- **De-AI UI 对比度与宿主前景色隔离修复**：
  - 修复 AGY 宿主处于深色/自定义主题且插件手动设为浅色模式时，宿主 `/preload.js` 注入的 `body` 浅色前景穿透进表格 `td` 导致文字发淡、几乎不可见的问题；在 `.bento-shell`、卡片、表格、代码预览与列表容器显式建立文字色彩隔离，并将浅色/深色中性灰阶提升至 WCAG AA 清晰可读标准（`#111827` / `#4B5563` / `#6B7280`）。

- **实时模型名称识别与动态格式化（支持 `Gemini Helium` 及后续新增模型）**：
  - 按时间戳综合读取 `PLANNER_RESPONSE.model`、会话内 `<USER_SETTINGS_CHANGE>` 模型切换记录及 `PreInvocation` / `PostInvocation` 被动 Hook 中的 `modelName`，切换模型（例如从 Hydrogen 切换至 `Gemini Helium`）后在顶栏「**当前模型**」徽章、实时调用流与模型消耗分布中同步更新，并自动补全缺失 `model` 字段的历史轮次。
  - 收录 `gemini-helium` / `gemini-4-helium`、`orchestrator-neon` / `orchestrator-carbon` 等参考定价与别名；对于未收录的新模型，按命名规范自动解析模型家族与档位后缀（例如 `Gemini Helium (High)`、`Gemini 4 Hydrogen (Tiered High)`），不再统一归类为「未收录模型」。

- **冷启动与轮询性能优化**：
  - **非阻塞 Sidecar 初始化**：移除服务启动阶段对 Windows PowerShell 进程枚举的同步等待，初始化耗时由 ~260ms–2000ms 降至 **~14ms**；代理环境与端口探测移至后台异步执行。
  - **持久化只读摘要索引与 `GENERIC` 行快速路径**：在官方分配的 `${PLUGIN_DATA}/transcript_index_v1.json` 中以原子方式缓存增量解析摘要（不修改 AGY 客户端文件及 `brain/` 目录），并对大体积工具输出行跳过完整 JSON 反序列化；在 40 份本地日志（10.88 MB / 2,400+ 轮）基准测试中，命中索引后冷启动至首帧 `/api/telemetry` 响应总耗时由 ~413ms 降至 **~31ms**。
  - **客户端 Stale-While-Revalidate 与按需渲染**：利用 `localStorage` 缓存最近快照以缩短首屏等待，未激活标签页在切换时按需构建 DOM；服务端对静态资源、配置、Hook、模型匹配与 ETag 指纹启用缓存，无变更轮询响应耗时约 **3–7ms**。
- **提示词缓存命中率与费用节省估算（本地只读）**：
  - 基于本地 `transcript.jsonl` 的 `cache_read_tokens / (input_tokens + cache_read_tokens)` 计算全局、按模型、按主/子会话、按单轮调用与按日的**缓存命中率（%）**，并依据官方 API 公开单价差额估算**缓存累计节省费用**（参考值，非官方账单）。
  - 覆盖总览 5 维 KPI 卡片、模型消耗分布、实时调用流「缓存命中」列、模型参考费用表「缓存命中 / 节省」列、子会话归属明细、CSV 导出与相关 MCP 工具。

---

## 功能版块与 UI 预览

### 1. 总览工作台（5 维 KPI、缓存命中率、主/子会话归属与实时 `token/s`）

- **5 维 KPI 概览条（新增「缓存命中率」卡片）**：实时汇总输入/输出 Token 总量（自动归属多 Agent 子会话消耗，显示 `含 N 子会话` 快捷跳转）、**`缓存命中率`**（展示命中率百分比、高效/中等/偏低复用状态徽章、**按官方 API 单价估算的累计节省金额**、青碧色微块进度条及命中轮次明细）、**`生成速率 (token/s)`**（生成中实时计时并显示 `实时 · Xs`，会话结束后自动给出 **会话平均 & 峰值 `tok/s`**）、官方 API 参考估算费用（附带缓存节省提示），以及实时活跃与允许列表进程数。
- **主会话与子会话 Token 归属明细**：支持多级 Agent 子会话树自动归属至根主会话，展开查看主会话自身及每个子会话的角色标签、轮次、输入/输出 Token、缓存命中率、占比进度条、平均 `tok/s` 与参考费用。
- **7 × 2h 活跃时段矩阵、速率漏斗与趋势**：自动高亮峰值时段（如 `23:00-23:59`），支持按**请求次数 / Token 数 / 参考费用**切换热力维度，展示最近调用（含 `子会话` 标记、单轮缓存命中率与 `tok/s`）、模型消耗分布（含各模型缓存命中率）及每日输入/输出趋势，支持一键导出含耗时、`tok/s`、缓存读取 Token、缓存命中率与缓存节省金额的中文表头 CSV / JSON 报表。

![总览工作台（含 5 维 KPI 缓存命中率与节省估算）](./docs/images/overview-bento.png)

![主会话与子会话 Token 归属明细](./docs/images/subsession-attribution.png)

---

### 2. 实时 AI 调用流与本地进程监视器

- **实时 AI 调用流**：按时间倒序追踪本地模型调用轨迹，支持模型筛选、关键词检索、`PreInvocation` 进行中状态指示（含实时耗时秒数与子会话标签），并展示单轮 **缓存命中（%）** 状态徽章（悬停查看缓存读取 / 新输入明细）、输出 **速率 (`tok/s`)** 列与子会话角色徽标。
- **本地只读进程监视器**：仅只读枚举允许列表内的本地相关进程（`antigravity`、`language_server`、`node`、`python`、`git`、`mcp`），展示 PID、**AGY 进程关联实时模型**、工作集内存与 CPU 时间，并附带插件自检健康度与被动 Hook 实时模型标签。
- **代理环境只读诊断与被动 Hook 记录**：脱敏读取标准代理环境变量与只读被动生命周期事件。

![实时 AI 调用流（含单轮缓存命中列）与本地进程监视器](./docs/images/monitor-calls-processes.png)

---

### 3. 84 天与 7 × 24 活动热力图

- **84 天活跃密度日历**：统计近 12 周累计活跃天数、当前连续活跃天数、活跃日均请求与高峰时段。
- **7 × 24 全时段活跃强度矩阵**：按本地星期与 24 小时窗口精细呈现编码高峰规律，支持切换请求次数、Token 数与参考费用三个观察维度；边缘单元格悬停高亮留有内边距缓冲，不触发底部横向滚动条。

![84 天与 7 × 24 活动热力图](./docs/images/heatmap-activity.png)

---

### 4. 官方 API 模型参考费用与缓存节省估算（只读）

- **每日参考估算费用趋势**：按日汇总本地模型调用的官方 API 等效参考费用（支持美元 `$` / 人民币 `¥` 一键切换，明确标注非官方账单）。
- **模型缓存命中/节省、单价与会话排行**：严格对应官方 API 公开定价（Gemini 4 Hydrogen / Neon / Carbon / Argon、Gemini 3.8 / 3.1 / 2.5、Claude Opus / Sonnet 5.5 等）展示各模型**缓存命中率与估算节省金额**、输入/缓存/输出单价及各主会话费用排行（含会话级缓存命中率）；多 Agent 会话支持一键点击 **`子会话 (N) ▾`** 展开查看各子会话费用与占比，点击主会话行可立即切换分析焦点。

![官方 API 模型参考费用与缓存命中节省统计](./docs/images/cost-reference.png)

---

### 5. 合规免 TUN 代理助手

- **一键开关与原子注册表回读校验**：通过原子写入 `HKCU:\Environment` + 单次 `WM_SETTINGCHANGE` 广播与强制回读校验，确保 `HTTPS_PROXY` 等关键环境变量完整落盘，并强制在 `NO_PROXY` 中保留 `localhost,127.0.0.1,::1` 保护本地通信。
- **全链路只读诊断与一键探测**：自动探测系统代理、用户级环境变量、当前 AGY 进程继承状态与本机 `127.0.0.1` 常见代理端口，支持 TCP 连通性与 Google API `HTTP CONNECT` 隧道校验。
- **独立合规启动器生成**：支持一键复制或下载 `launch-agy-proxy.bat`、`launch-agy-proxy.ps1`、`apply-user-env.ps1`、`clear-user-env.ps1`、`agy-proxy-env.sh`，**零客户端文件修改、绝不做 DLL 注入或 MITM TLS 解密**。

![合规免 TUN 代理助手](./docs/images/proxy-non-tun.png)

---

### 6. 自定义界面主题（One Dark 深色）、主题色与皮肤切换器

- **原生跟随 + 四种界面主题自由切换（含自然渐变过渡）**：采用纯排版极简侧边栏（已移除多余 Logo），默认通过 `/preload.js` 原生跟随 AGY 客户端深/浅色模式，支持在侧边栏随时切换 **跟随 / 浅色 / 暖纸 / 深色**（深色模式采用 **JetBrains One Dark** 柔和炭灰配色 `#21252b` / `#282c34` / `#2c313c`）并本地持久化；切换主题模式与强调色时自动采用 View Transitions 交叉渐变过渡（自动兼容 `prefers-reduced-motion`）。
- **自定义主题色联动**：内置 6 种预设强调色（靛紫、碧绿、晴蓝、玫红、琥珀、炭黑）及自定义拾色器，微块进度条、热力图渐变、激活状态与图表配色实时联动。
- **侧边栏界面皮肤一键切换**：侧边栏底部「界面皮肤」支持在默认 **Crisp Bento** 与已安装的可选皮肤包之间一键切换，切换全程配有全屏自然渐变过渡幕布（零白屏闪烁）；未安装时点击可查看安装指引与一键复制命令。

![JetBrains One Dark 深色主题、碧绿强调色与皮肤切换器](./docs/images/theme-dark-custom.png)

---

### 7. 可选主题包（DLC）：五境观测录 (`five-realms`)

主仓库保持轻量，需要自定义视觉主题的用户可按需安装独立维护的主题扩展包 —— **[五境观测录 (`agy-telemetry-theme-five-realms`)](https://github.com/ultraman-xiaoxin/agy-telemetry-theme-five-realms)**（贡献者：[sphnix-lab](https://github.com/sphnix-lab)）：

- **按需安装、与主仓库解耦**：主题资源独立安装至 `${PLUGIN_DATA}/themes/five-realms/`，不占用主插件仓库与基础安装包体积；内联媒体拆分为 `.webp` 静态图像与按场景懒加载 `.webm` 背景视频，支持 2.5D WebGL 动效与窄侧栏自适应，卸载后自动回退至默认 Bento 主题。
- **五个独立视图场景**：对应 **01 总览 · 晨光茶室**、**02 调用 · 月下协奏**、**03 热力图 · 潮汐庭院**、**04 费用 · 月门账阁**、**05 代理 · 银白结界**，顶部支持随时点击「切换默认主题」切换回 Bento 面板。

**快速安装 DLC 主题包（Windows / macOS / Linux）：**

```powershell
# Windows (PowerShell)
git clone https://github.com/ultraman-xiaoxin/agy-telemetry-theme-five-realms.git
cd agy-telemetry-theme-five-realms
.\scripts\install-theme.ps1
```

```bash
# macOS / Linux
git clone https://github.com/ultraman-xiaoxin/agy-telemetry-theme-five-realms.git
cd agy-telemetry-theme-five-realms
bash ./scripts/install-theme.sh
```

> 更多场景预览（潮汐庭院、月门账阁、银白结界）与卸载指南详见 **[DLC 主题包仓库 README](https://github.com/ultraman-xiaoxin/agy-telemetry-theme-five-realms)**。

**实机效果预览（晨光茶室 / 月下协奏）：**

![DLC 五境观测录 — 晨光茶室](./docs/images/dlc-five-realms-morning-tea.png)

![DLC 五境观测录 — 月下协奏](./docs/images/dlc-five-realms-nocturne.png)

---

## 安全合规承诺（无封号风险保障）

- **100% 官方扩展点运行**：仅通过 `plugin.json`、`mcp_config.json`、只读被动 `hooks.json`、`sidecars`（`sidecar_sdk`）和 `skills` 运行，不触碰任何非公开或侵入式接口。
- **绝不修改客户端或核心配置**：不修改 Antigravity 安装目录、ASAR 资源包、内置插件及 `~/.gemini/config/config.json`；所有插件数据隔离保存在官方分配的 `${PLUGIN_DATA}` 目录。
- **绝不拦截或篡改 AI 调用**：`hooks.json` **未注册 `PreToolUse`**，仅作被动生命周期记录；`Stop` 恒返回放行。
- **免 TUN 模式纯标准机制**：仅基于 Windows/POSIX 标准代理环境变量（`HKCU:\Environment` / Shell）与官方 Electron 启动参数（`--proxy-server` / `--proxy-bypass-list`），绝不使用 DLL 注入或本地根证书解密，并强制在 `NO_PROXY` 中保留 `localhost,127.0.0.1,::1` 保护本地通信。
- **100% 本地闭环**：零外部 npm 依赖、零外部 CDN 请求、零数据外传。

---

## 快速开始

### 作为独立项目或全局插件启用

- **全局安装（推荐，所有 AGY 项目自动生效）**：运行下方安装脚本将插件部署至 `~/.gemini/config/plugins/agy-telemetry-monitor`。
- **单项目挂载**：可在任意需要使用的工作区 `.agents/plugins.json` 中指向 `E:/agy-telemetry-monitor`（或直接打开本独立项目目录）。

### 安装到全局插件目录

Windows (PowerShell):

```powershell
cd E:\agy-telemetry-monitor
.\scripts\install-global.ps1
```

macOS / Linux:

```bash
bash ./scripts/install-global.sh
```

### 标准 MCP Server 配置（通用客户端）

在任意支持 Model Context Protocol (MCP) 的客户端配置文件中添加以下 `mcpServers` 配置即可通过 `stdio` 启动只读监测服务：

```json
{
  "mcpServers": {
    "agy-telemetry-monitor": {
      "command": "node",
      "args": ["/path/to/agy-telemetry-monitor/mcp/server.mjs"]
    }
  }
}
```

### 独立预览、校验与发布打包

```powershell
npm test        # 运行 9 个测试文件共 30 条测试用例（含真实 PowerShell AST、动态模型识别与非阻塞启动检查）
npm run smoke   # 只读扫描本机 transcript 与进程
npm run preview # 本地独立预览 http://127.0.0.1:4189/
npm run package # 生成发布压缩包至 dist/ 并计算 SHA256
```

---

## 文档索引与开源协议

- [项目交接文档](./docs/HANDOFF.md)
- [系统架构设计](./docs/ARCHITECTURE.md)
- [合规性与安全设计](./docs/COMPLIANCE_AND_SECURITY.md)
- [数据模型与接口契约](./docs/DATA_MODEL.md)
- [MIT License](./LICENSE)
