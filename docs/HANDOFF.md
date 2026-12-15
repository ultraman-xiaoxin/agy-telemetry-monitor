# 项目交接文档 (`HANDOFF.md`)

> 本文档面向接手开发、维护或在新上下文会话中继续迭代的工程师与 AI Agent，记录项目当前状态、演进脉络、不可违背的工程与合规约束、完整接口清单及常用命令。

---

## 1. 项目概览与当前状态

| 项目属性 | 当前值 |
| :--- | :--- |
| **项目名称** | `agy-telemetry-monitor`（展示名：**AGY 监测面板**） |
| **当前版本** | `v2.7.0` |
| **源码仓库路径** | `E:\agy-telemetry-monitor\`（独立项目） |
| **全局安装路径** | `C:\Users\27805\.gemini\config\plugins\agy-telemetry-monitor\` |
| **技术栈** | Node.js >= 20 原生 ESM、零外部 npm 依赖、原生 HTML/CSS/SVG/JS（IIFE） |
| **测试状态** | 9 个测试文件共 **27 条测试用例全部通过**（`npm test`） |

---

## 2. 版本演进脉络（关键设计决策）

- **v1.0.0**：搭建初始 AGY 插件骨架（`plugin.json`、`mcp_config.json`、`hooks.json`、`sidecars/telemetry_panel`、`skills/telemetry-monitor`），实现本地 `transcript.jsonl` 解析、热力图、参考费用与面板。
- **v2.0.0（功能聚焦与原生主题同步）**：
  - 移除与 AGY 原生重叠的功能（上下文窗口/缓存监测、`update_steps`/`update_focus` 任务进度、`invoke_subagent`/Swarm 视图）。
  - 新增**实时 AI 调用流**、**只读允许列表本地进程监视器**（`core/process-monitor.mjs`）、配额燃烧速率预测、在线调价与 CSV 导出。
  - 通过 `/preload.js` + 宿主 CSS 变量实现**原生跟随 AGY 客户端深/浅色主题**。
  - 从 `e:\软件工程课程设计` 独立迁移至 `E:\agy-telemetry-monitor`。
- **v2.1.0（合规免 TUN 代理助手）**：
  - 在严守官方协议前提下新增**免 TUN 代理助手**（`core/proxy-assistant.mjs`）：只读检测系统代理、`127.0.0.1` 常用端口自动探测、TCP 连通性测速、`NO_PROXY` 本地回环防冲突校验及 5 套外部可审计启动脚本生成。
- **v2.1.1 → v2.2.0（Sidecar 端内同步兼容性修复 + Apple UI 与一键开关）**：
  - 修复 `<script type="module">` 在 AGY 沙盒 iframe 被拦截的问题，切换为经典 `<script src="/app.js"></script>` + IIFE。
  - 修复 AGY `sidecar_sdk` 同步路由契约冲突：新增 `buildTelemetrySnapshotSync`，将全部 14 个 HTTP 路由改为 **100% 同步函数**。
  - 新增翡翠绿活动热力图、Apple HIG 风格圆润毛玻璃 UI、以及免 TUN 代理**一键开关**（`POST/GET /api/proxy/toggle`）与**以代理启动 AGY**（`POST /api/proxy/launch`）。
- **v2.3.0（修复免 TUN 写入失效 + 精简为官方 API 只读定价）**：
  - 移除无意义的 `本地额度阈值与币种设置` 表单及自定义单价编辑器，`core/pricing.mjs` 全面升级为基于官方 API 公开定价的只读模型目录（新增 `gemini-4-hydrogen`、`gemini-4-carbon`、`gemini-4-argon`、`gemini-3.8-flash`、`gemini-3.1-pro`、`claude-opus-5-5`、`claude-sonnet-5-5` 等，修正 `gemini-4-neon`）。
  - 新增 `detectUserProxyEnv()` 与 `checks.userEnvPersisted` 诊断项、新增「重新写入环境变量」按钮与 Electron 单实例完全退出重开提示横幅，并明示合规边界。
- **v2.3.0 → v2.3.1（根治免 TUN PowerShell 语法解析失败 + 隧道验证）**：
  - 修复 `WM_SETTINGCHANGE_BROADCAST_PS` 单行拼接缺少分号导致 PowerShell 5.1 整段报 `ParserError` 退出的致命 Bug；所有写入/清理命令改用严格多行脚本 + UTF-16LE `-EncodedCommand`。
  - 修复 `POST /api/proxy/toggle` 先落盘 `enabled: true` 后写系统的误导问题，失败时自动回滚并保留 `lastError` 在面板醒目展示。
  - 新增 `verifyProxyTunnel` 支持检测代理到 `generativelanguage.googleapis.com:443` 的 HTTP `CONNECT` 隧道，规范 `--proxy-bypass-list` 为 Chromium 格式（`*.local;<local>`），并补充真实 Windows PowerShell AST 语法验证测试。
- **v2.4.0（现代极简 Bento UI 重构 + 丝滑视图过渡动效）**：
  - 依据 Modern Web Guidance 最佳实践全面重构 `index.html`、`styles.css`、`app.js` 为极简 Bento 工作台风格：基于 `@container` 在宽屏左侧导航栏与窄 Sidecar 顶部胶囊间自适应切换；新增 4 列发丝分割一体化 KPI Bento 条、分段微块进度条（`.block-meter`）、极简双行列表及高亮高峰胶囊。
  - 引入 View Transitions API（`startViewTransition` + 焦点路由）、`@starting-style` + `transition-behavior: allow-discrete` 入场退场动效、合成器级柱状图/微块交错动效、`color-scheme: light dark` 与 `prefers-reduced-motion` 完整支持，同时保留原生 AGY 主题自动跟随与翡翠绿热力图。
- **v2.5.0（Notion / Things 3 纸质极简风格重构 + 紫色渐变热力图）**：
  - 按 Notion / Things 3 纸质极简风格重构工作台：纯净 `#FFFFFF` 搭配 `#F7F7F5` 暖纸底色、零阴影（`box-shadow: none`）、`border-zinc-200/70`（`rgba(228, 228, 231, 0.7)`）发丝分割线、衬线页面标题搭配无衬线正文与 `tabular-nums` 等宽数字对比；黑白灰极简配色下仅对核心状态（免 TUN 就绪、告警、进行中）点缀低饱和度色彩。
  - 在遵循 AGY Sidecar 零依赖与禁 `type="module"` 沙盒规范的前提下，原生复现 Tailwind Zinc / shadcn/ui 控件（扁平 `.ui-switch`、骨架屏）并全量替换 Emoji 为 1.5px 描边 Lucide SVG 图标。
  - 84 天日历与 7×24 时段矩阵升级为基于 `in oklab` + `--heat-pct` 连续强度计算的**紫色渐变热力图**（配渐变图例条与浅/深色自动适配）。
- **v2.7.0（多 Agent 子会话归属、实时/结束 `token/s` 与 One Dark 深色主题）**：
  - 将多 Agent 代理下的多级子会话（含孙会话）Token、请求与费用自动归属至主会话，支持在总览明细与费用排行中查看子会话消耗与占比。
  - 新增 `token/s` 实时速率统计（基于 `PreInvocation -> PostInvocation` Hook 与响应边界）及会话结束后的平均/峰值输出速率汇总。
  - 移除插件 SVG Logo（纯排版极简侧边栏）、修复热力图最右侧单元格悬停触发底部滚动条的问题，并将深色模式优化为 **JetBrains One Dark** 柔和炭灰配色（`#21252b` / `#282c34` / `#2c313c`）。
- **v2.6.0（Crisp Light Bento 工作台与分段微块可视化重构）**：
  - 按 `Crisp Light Bento & Segmented Data Aesthetic` 与 MailPulse 参考布局重构：`#F6F7F9` 浅灰画布、`#FFFFFF` 统一 Bento 主画板（`border-[#EAECEF]`、`0 1px 2px rgba(16,24,40,0.03)`）、`10px` 纵向间距、全面消除边框卡片嵌套（改用 `1px dashed #E5E7EB` 分割线与 `#F2F4F7` 柔和内嵌洞察条）。
  - KPI 卡片采用 `22×22px` 语义彩色图标方格（`#F59E0B`、`#3B82F6`、`#635BFF`、`#10B981`）+ 柔和趋势胶囊 + 虚线页脚；所有线性进度条统一替换为 `#635BFF` / `#ECEBFE` 离散微块分段条（`renderBlockMeter`）；总览内置 `7×2h` 靛紫渐变活跃时段矩阵、漏斗速率与内嵌分段模型占比列表。
  - 新增**自定义主题模式与主题色切换器**：默认 `auto` 通过 `/preload.js` 跟随 AGY 客户端主题，支持在侧边栏随时切换 **跟随 / 浅色 / 暖纸 / 深色** 四套主题（`themeMode`），搭配 6 个快捷强调色点与原生取色器 `#accent-color-input`（`themeColor`，通过 `in oklab` 动态衍生微块与热力图色阶），双字段均经严格校验后持久化至 `${PLUGIN_DATA}/config.json`。

---

## 3. 工程红线与避坑约束（修改前必读）

> [!NOTE]
> **合规与防封号原则**：本插件严格遵守 AGY 官方协议与规则，**没有任何修改客户端、注入劫持或绕过官方校验的违规设计，不存在封号风险**。

> [!CAUTION]
> 以下 7 条均经真实环境排错验证，后续迭代不得破坏：

1. **零客户端文件修改**：绝不修改 AGY 客户端安装目录、ASAR 包、内置插件或全局 `~/.gemini/config/config.json`。
2. **禁止注册 `PreToolUse` Hook**：[hooks.json](../hooks.json) 仅保留被动观察事件（`SessionStart`、`PreInvocation`、`PostInvocation`、`PostToolUse`、`Stop`），且 `Stop` 恒返回 `{"decision":"stop"}`。
3. **Sidecar 所有路由必须 100% 同步**：AGY 内置 `sidecar_sdk` 同步调用 `app.page` / `app.api` 回调并直接序列化返回值。**严禁**将任何路由处理器写成 `async` 或返回 `Promise`；耗时探测（OS 进程、端口扫描、连通性测试、用户环境变量写入）必须通过后台异步任务 + 内存缓存 / `jobId` 轮询完成，并已由 [sidecar-server.test.mjs](../tests/sidecar-server.test.mjs) 回归锁死。
4. **前端脚本禁止使用 `type="module"`**：AGY 侧边栏沙盒 iframe 会拦截 ES Module 脚本加载，[index.html](../sidecars/telemetry_panel/index.html) 必须保持 `<script src="/app.js"></script>`，[app.js](../sidecars/telemetry_panel/app.js) 必须保持 IIFE `(() => { 'use strict'; ... })();`；端内请求必须通过 `window.sidecar?.fetch` 代理以携带鉴权。
5. **Windows 进程采集禁用 `tasklist`**：`tasklist` 在受限环境易因 WMI 卡死，[process-monitor.mjs](../core/process-monitor.mjs) 使用 `powershell.exe -NoProfile -NonInteractive -Command "Get-Process ..."`（2s 超时 + 单对象数组兼容 + 允许列表过滤）。
6. **`NO_PROXY` 强制回环保护**：[proxy-assistant.mjs](../core/proxy-assistant.mjs) 中 `normalizeBypassList()` 强制在 `NO_PROXY` 保留 `localhost,127.0.0.1,::1`，`formatElectronBypassList()` 同步生成 Chromium/Electron 兼容的 `*.local;<local>` 格式，防止代理阻断 AGY 本地 `LanguageServerService` 与 Sidecar RPC。
7. **Windows 全局覆盖安装不删根目录**：AGY 运行时会锁定 `sidecars\telemetry_panel` 目录句柄，[install-global.ps1](../scripts/install-global.ps1) 采用逐文件原地覆盖同步，避免 `Remove-Item -Recurse` 报错。

---

## 4. 目录与模块索引

```text
E:\agy-telemetry-monitor\
├── .gitignore                        # 忽略 .data/, dist/, node_modules/, *.log, *.zip
├── package.json                      # v2.7.0, npm scripts (test / preview / smoke / package)
├── plugin.json                       # AGY 官方插件清单（仅允许白名单顶级字段）
├── mcp_config.json                   # 注册 stdio MCP 服务 (agy-telemetry-monitor)
├── hooks.json                        # 被动生命周期 Hook 采集配置（无 PreToolUse）
├── README.md                         # 项目使用说明与零封号风险合规声明
├── assets\logo.svg                   # 128x128 SVG 图标
├── core\
│   ├── paths.mjs                     # 定位 <appData>/brain/ 与 ${PLUGIN_DATA}
│   ├── transcript-parser.mjs         # (mtimeMs, size) 增量缓存解析 transcript.jsonl
│   ├── pricing.mjs                   # 只读官方 API 定价表 (OFFICIAL_MODEL_PRICING)、费用计算与原子配置读写
│   ├── hooks-store.mjs               # ${PLUGIN_DATA}/hooks_events.jsonl 追加与 5MiB 轮转
│   ├── conversation-enricher.mjs     # 可选只读 ConversationService/ListConversations (1.5s 超时)
│   ├── process-monitor.mjs           # 允许列表本地进程采样 + 脱敏代理环境变量诊断
│   ├── proxy-assistant.mjs           # 合规免 TUN 检测、TCP/CONNECT 隧道探测、-EncodedCommand 写入回读与脚本生成
│   └── aggregator.mjs                # 同步 buildTelemetrySnapshotSync & 异步包装器
├── hooks\collector.mjs               # <30ms 被动 Hook 采集脚本
├── mcp\server.mjs                    # 零依赖 JSON-RPC 2.0 MCP 服务端（6 个只读工具）
├── sidecars\telemetry_panel\
│   ├── package.json                  # {"type":"module"} 声明
│   ├── sidecar.json                  # AUX_PANE Web UI 声明（标题：监测面板）
│   ├── main.mjs                      # SidecarApp + Standalone HTTP 适配器（14 个同步路由）
│   ├── index.html                    # 面板骨架（含 /preload.js 与经典 app.js）
│   ├── styles.css                    # Crisp Light Bento (#F6F7F9/#FFFFFF) + 零嵌套虚线分隔 + #635BFF 微块与紫调热力图
│   └── app.js                        # IIFE 前端控制器、7×2h 总览热力图、离散微块进度条、SVG 图表与免 TUN 逻辑
├── skills\telemetry-monitor\SKILL.md # 对话触发 Skill 指引
├── docs\
│   ├── ARCHITECTURE.md               # 系统架构与主题同步设计
│   ├── COMPLIANCE_AND_SECURITY.md    # 合规边界与红线矩阵
│   ├── DATA_MODEL.md                 # 数据结构与接口契约
│   └── HANDOFF.md                    # 本文档
├── scripts\
│   ├── install-global.ps1            # Windows 原地增量同步到 ~/.gemini/config/plugins/
│   ├── install-global.sh             # macOS/Linux 全局安装脚本
│   ├── dev-preview.mjs               # 本地独立预览服务器 (127.0.0.1:4189)
│   ├── smoke-check.mjs               # 真实本地日志与进程只读冒烟检查
│   └── package-release.mjs           # 构建零依赖纯净 zip 发布包到 dist/ 并计算 SHA-256
├── dist\                             # npm run package 生成的发行版压缩包（已在 .gitignore 中忽略）
└── tests\                            # node --test 自动化测试（8 文件 / 23 用例）
```

---

## 5. 运行时接口与存储

### 5.1 Sidecar HTTP 路由（全部同步）

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /`、`GET /styles.css`、`GET /app.js`、`GET /logo.svg`、`GET /preload.js` | 静态页面与资源（`/preload.js` 仅 standalone 模式注册 stub） |
| `GET /api/telemetry` | 返回聚合快照（支持 `conversationId`、`scope`、`range`、`etag` 增量校验） |
| `GET /api/processes` | 返回最新缓存的本地进程与代理环境变量快照 |
| `GET /api/export` | 导出带 UTF-8 BOM 的中文表头 CSV 或完整 JSON（`?format=csv\|json`） |
| `GET /api/config` & `POST /api/config` | 读写 `${PLUGIN_DATA}/config.json`（用于币种、汇率、代理参数持久化；忽略自定义单价覆盖） |
| `GET /api/proxy/status` | 返回系统代理、探测端口、`userEnv` 注册表核验、5 项体检、`restartRequired`/`lastError` 及 5 套脚本 |
| `POST /api/proxy/test` & `GET /api/proxy/test` | 启动代理 TCP 延迟与 `HTTP CONNECT` 隧道连通性探测（`verifyTunnel: true`）并轮询结果（`testId`） |
| `POST /api/proxy/toggle` & `GET /api/proxy/toggle` | 通过 UTF-16LE `-EncodedCommand` 写入/清理 `HKCU:\Environment` 并回读核验，成功后再持久化开关，失败自动回滚并轮询结果（`jobId`） |
| `POST /api/proxy/launch` | 通过外部合规脚本拉起代理模式 Antigravity |
| `GET /api/proxy/download` | 白名单校验下载启动器脚本 |

### 5.2 MCP 工具清单（`mcp/server.mjs`）

- `agy_telemetry_summary`：Token、参考费用、配额燃烧速率与进程数综合摘要
- `agy_telemetry_calls`：实时 AI 调用流与进行中 Hook 状态
- `agy_telemetry_processes`：允许列表本地进程资源与脱敏代理环境变量
- `agy_telemetry_heatmap`：84 天热力图、7×24 矩阵与高峰洞察
- `agy_telemetry_cost`：按模型汇总只读官方 API 参考估算费用
- `agy_telemetry_proxy_assistant`：合规免 TUN 代理诊断、端口/隧道探测与启动命令

### 5.3 插件持久化数据目录（`${PLUGIN_DATA}`）

- `config.json`：币种、汇率、`proxyAssistant` 配置与开关状态（模型单价统一取自只读 `OFFICIAL_MODEL_PRICING`，不持久化单价覆盖）
- `hooks_events.jsonl`：被动生命周期事件日志（> 5 MiB 自动保留最近 2000 行）
- `proxy-launchers/`：生成的 5 套免 TUN 启动/环境变量脚本

---

## 6. 日常开发、验证与交接注意事项

1. **运行测试、检查与打包**：
   ```powershell
   cd E:\agy-telemetry-monitor
   npm test          # 27/27 用例应全部通过
   npm run smoke     # 只读扫描本机 transcript 与进程
   npm run preview   # 本地浏览器预览 http://127.0.0.1:4189/
   npm run package   # 生成 dist\agy-telemetry-monitor-v2.7.0.zip 及 SHA-256 校验值
   ```
2. **同步到 AGY 全局插件并重载**：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "E:\agy-telemetry-monitor\scripts\install-global.ps1"
   ```
   若修改了 `sidecars/telemetry_panel/main.mjs` 或 `core/*.mjs`，需在 AGY 插件管理页将 **「AGY 监测面板」** 关闭再打开一次（或重启 AGY）以重新拉起后端进程；仅修改前端 HTML/CSS/JS 时重新打开侧边栏面板即可。
3. **Git 仓库与远端同步**：
   - 本地独立 Git 仓库位于 `E:\agy-telemetry-monitor`，远端 `origin` 指向 `https://github.com/ultraman-xiaoxin/agy-telemetry-monitor.git`（默认分支 `main`）。
4. **已知遗留清理项**：原工作区路径 `e:\软件工程课程设计\agy-telemetry-monitor` 下所有文件已清空，仅余空文件夹因当前 AGY 进程的工作目录句柄占用尚未删除，重启 AGY 后可安全删除。

---

## 7. 后续可扩展方向

- 支持导出周期性消耗周报/月报（可结合 AGY `/schedule` 定时生成 Markdown 摘要）。
- 随各家模型官网定价变更，定期只读更新 `core/pricing.mjs` 中的 `OFFICIAL_MODEL_PRICING` 与 `DEFAULT_MODEL_CATALOG`。
- 补充 macOS/Linux 下的系统代理环境探测、图形化终端快捷启动与自动化测试覆盖。
