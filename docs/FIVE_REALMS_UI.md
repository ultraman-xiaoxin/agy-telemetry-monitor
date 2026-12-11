# 五境观测录 UI

本仓库的 AGY Sidecar 使用五境观测录前端，代码位于 `sidecars/telemetry_panel/`。

| 页面 | 场景 |
| --- | --- |
| 01 总览 | 晨光茶室 |
| 02 调用 | 月下协奏 |
| 03 热力图 | 潮汐庭院 |
| 04 费用 | 月门账阁 |
| 05 代理 | 银白结界 |

## 布局与动效

- 顶部五境导航提供方向感知转场，并保留会话、范围、币种筛选。
- 窄侧栏采用上方立绘、下方数据面板；宽屏采用完整背景与半透明数据面板共存布局。
- 可使用“隐藏面板 / 显示面板”切换背景欣赏视图。
- 五段背景视频及立绘内嵌在 `index.html` 中，不依赖 CDN 或外部素材地址。页面文件约 79 MiB，首次获取仓库需要下载这些素材。
- 宽屏按当前场景加载背景视频，保留素材原速；窄侧栏使用静态立绘。
- 动效遵循现有“减少动态”控制，滚动由单一外层承载。

## 工程边界

此次 UI 同步仅更新 `index.html`、`styles.css`、`app.js`，并添加 UI 契约测试与说明。后端、插件协议和客户端文件均未更改。

保留 `/preload.js` 先行、经典 IIFE 脚本、`window.sidecar.fetch` 请求通道、原有 DOM ID 和同步路由契约。此版本是 AGY UI，不包含另行移植的 Codex 日志适配器或 Codex 插件包。

本机已有安装若使用 `"command": "node.exe"` 规避中文路径启动问题，更新前端时保留该设置；本次不覆盖安装清单。

## 验证

```sh
node --check sidecars/telemetry_panel/app.js
node --test tests/*.test.mjs
node scripts/smoke-check.mjs
```

`tests/ui-contract.test.mjs` 验证页面启动顺序、经典脚本、宿主请求通道、核心元素 ID、同步路由及会话/范围筛选语义。

更新已安装插件后，在 AGY 中关闭并重新打开“监测面板”查看。
