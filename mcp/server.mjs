#!/usr/bin/env node
/**
 * Zero-dependency MCP Stdio JSON-RPC 2.0 server (v2.0.0) exposing compliant
 * read-only AGY telemetry tools (`agy_telemetry_*`).
 */
import { buildTelemetrySnapshot } from '../core/aggregator.mjs';
import { getProcessTelemetry } from '../core/process-monitor.mjs';
import { resolvePluginDataDir } from '../core/paths.mjs';
import { getProxyAssistantStatus } from '../core/proxy-assistant.mjs';

const SERVER_INFO = {
  name: 'agy-telemetry-monitor',
  version: '2.8.2',
};

const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'agy_telemetry_summary',
    description: '获取 AGY 会话的 Token 消耗总量、提示词缓存命中率与节省估算、生成速率、本地额度预测、参考费用与实时活跃调用/进程数摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: '可选：指定会话 ID，默认当前或最新会话' },
        scope: { type: 'string', enum: ['current', 'all'], description: '统计范围：current 或 all' },
        range: { type: 'string', enum: ['session', '24h', '7d', '30d', 'all'], description: '时间范围' },
      },
    },
  },
  {
    name: 'agy_telemetry_calls',
    description: '查看实时 AI 模型调用流（按时间倒序）、进行中的 PreInvocation 状态及最近被动 Hook 事件。',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: '可选：指定会话 ID' },
        model: { type: 'string', description: '可选：按模型名关键词筛选' },
        limit: { type: 'number', description: '可选：返回调用条数（默认 20，最大 100）' },
      },
    },
  },
  {
    name: 'agy_telemetry_processes',
    description: '只读查看允许列表内的本地开发/AI 相关进程资源占用、实时运行模型名（源自官方被动 Hook 与本地只读日志，零硬编码）、插件自检健康状态及当前进程标准代理环境变量诊断（不含流量劫持或客户端修改）。',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: '可选：优先查看指定会话关联的实时模型' },
      },
    },
  },
  {
    name: 'agy_telemetry_heatmap',
    description: '获取 84 天活动热力图、7×24 时段矩阵以及连续活跃天数、日均请求、峰值日期与峰值时段洞察。',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['24h', '7d', '30d', 'all'], description: '7×24 矩阵统计窗口' },
      },
    },
  },
  {
    name: 'agy_telemetry_cost',
    description: '按模型与会话统计基于官方 API 公开定价的本地参考估算费用（非官方账单），支持 USD / CNY。',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['session', '24h', '7d', '30d', 'all'], description: '统计时间范围' },
        currency: { type: 'string', enum: ['USD', 'CNY'], description: '输出货币单位' },
      },
    },
  },
  {
    name: 'agy_telemetry_proxy_assistant',
    description: '合规免 TUN 代理诊断与启动命令生成器：检测系统代理、本地常见代理端口、NO_PROXY 本地回环防冲突与 NODE_USE_ENV_PROXY 状态，并生成零客户端修改的非 TUN 代理启动命令。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

const SCOPE_LABELS = { current: '当前会话', all: '全部会话' };
const RANGE_LABELS = { session: '本会话', '24h': '24小时', '7d': '7天', '30d': '30天', all: '全部' };

function formatNumber(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function formatMoney(usd, currency, rate) {
  if (currency === 'CNY') {
    return `¥${(usd * rate).toFixed(4)}`;
  }
  return `$${usd.toFixed(4)}`;
}

function getAppDataOverrides() {
  const raw = process.env.AGY_TELEMETRY_APP_DATA_DIRS;
  if (!raw) return undefined;
  return raw.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
}

async function handleToolCall(name, args = {}) {
  const appDataDirs = getAppDataOverrides();

  if (name === 'agy_telemetry_summary') {
    const snap = await buildTelemetrySnapshot({
      appDataDirs,
      activeConversationId: args.conversationId,
      scope: args.scope || 'current',
      range: args.range || 'session',
      enrich: false,
      includeProcesses: true,
    });
    const k = snap.kpis;
    const cur = snap.config.currency;
    const rate = snap.config.usdToCnyRate;
    const pace = snap.quota.pace;
    const tp = snap.throughput || {};
    const activeSess = snap.activeSession;
    const childLine = activeSess && activeSess.childrenTotal?.count > 0
      ? `- **子会话归属**: 主会话自身 ${formatNumber(activeSess.own.totalTokens)} Token (${activeSess.own.sharePct}%) · ${activeSess.childrenTotal.count} 个子会话共 ${formatNumber(activeSess.childrenTotal.totalTokens)} Token (${activeSess.childrenTotal.sharePct}%)`
      : null;
    const speedParts = [];
    if (tp.isGenerating) speedParts.push(`实时生成中 (已耗时 ${tp.liveElapsedSec ?? 0}s)`);
    if (tp.currentTokensPerSec !== null && tp.currentTokensPerSec !== undefined) speedParts.push(`最近 ${tp.currentTokensPerSec} tok/s`);
    if (tp.sessionAvgTokensPerSec !== null && tp.sessionAvgTokensPerSec !== undefined) {
      speedParts.push(`${tp.sessionEnded ? '会话结束平均' : '平均'} ${tp.sessionAvgTokensPerSec} tok/s`);
    }
    if (tp.peakTokensPerSec !== null && tp.peakTokensPerSec !== undefined) speedParts.push(`峰值 ${tp.peakTokensPerSec} tok/s`);
    const speedLine = `- **生成速率 (token/s)**: ${speedParts.length ? speedParts.join(' · ') : '暂无足够计时样本'}`;

    const cache = snap.cache || {};
    const cacheHitText = cache.cacheHitRatePct !== null && cache.cacheHitRatePct !== undefined
      ? `${cache.cacheHitRatePct}% (命中 ${formatNumber(cache.cacheReadTokens)} / 总输入 ${formatNumber(cache.effectiveInputTokens)} · ${cache.hitTurns}/${cache.totalTurns} 轮 · 约省 ${formatMoney(cache.cacheSavedUsd || 0, cur, rate)})`
      : '暂无足够输入样本';
    const liveModel = snap.processes?.liveModel || null;
    const activeLabel = snap.meta.activeModelLabel || liveModel?.label || '';
    const activeRaw = snap.meta.activeModel || liveModel?.model || '';
    const activeSource = snap.meta.activeModelSourceLabel || liveModel?.sourceLabel || '';
    const activeModelLine = activeLabel
      ? `- **当前实时模型**: ${activeLabel}${activeRaw && activeRaw !== activeLabel ? ` (\`${activeRaw}\`)` : ''}${activeSource ? ` · 来源: ${activeSource}` : ''}`
      : null;
    const text = [
      `### AGY 监测摘要 (${SCOPE_LABELS[snap.meta.scope] || snap.meta.scope} / ${RANGE_LABELS[snap.meta.range] || snap.meta.range})`,
      `- **焦点主会话**: \`${snap.meta.activeConversationId || '无'}\` (共扫描 ${snap.meta.conversationCount} 个主会话${snap.meta.subSessionCount > 0 ? `，含 ${snap.meta.subSessionCount} 个子会话` : ''})`,
      ...(activeModelLine ? [activeModelLine] : []),
      `- **调用次数与 Token**: ${k.requests} 次请求 · 总计 ${formatNumber(k.totalTokens)} Token (输入 ${formatNumber(k.inputTokens)} / 输出 ${formatNumber(k.outputTokens)} · 均次 ${formatNumber(k.avgTokensPerCall)})`,
      `- **提示词缓存命中率**: ${cacheHitText}`,
      ...(childLine ? [childLine] : []),
      speedLine,
      `- **本地参考费用**: ${formatMoney(k.totalCostUsd, cur, rate)} (均次 ${formatMoney(k.avgCostPerCallUsd, cur, rate)})`,
      `- **本地配额 (今日 / 5小时)**: ${snap.quota.dailyRequests.used}/${snap.quota.dailyRequests.limit} 次 (${snap.quota.dailyRequests.pct}%) · 5小时 ${snap.quota.fiveHour.used}/${snap.quota.fiveHour.limit} 次 · 当前速率 ${pace.requestsPerHour5h} 次/小时`,
      `- **实时调用与本地进程**: 进行中调用 ${k.activeCallCount} 个 · 匹配本地进程 ${snap.processes?.processCount ?? 0} 个`,
      '',
      `> ${snap.meta.complianceNotice}`,
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        meta: snap.meta,
        kpis: snap.kpis,
        cache: snap.cache,
        throughput: snap.throughput,
        activeSession: snap.activeSession,
        quota: snap.quota,
        processCount: snap.processes?.processCount ?? 0,
      },
    };
  }

  if (name === 'agy_telemetry_calls') {
    const snap = await buildTelemetrySnapshot({
      appDataDirs,
      activeConversationId: args.conversationId,
      scope: args.conversationId ? 'current' : 'all',
      range: 'all',
      enrich: false,
      includeProcesses: false,
    });
    const modelFilter = String(args.model || '').toLowerCase().trim();
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
    const filtered = snap.callStream
      .filter((c) => !modelFilter || c.model.toLowerCase().includes(modelFilter) || c.modelLabel.toLowerCase().includes(modelFilter))
      .slice(0, limit);

    const rows = filtered.map((c) => {
      const subTag = c.isSubSession ? ` [子会话${c.agentRole ? `:${c.agentRole}` : ''}]` : '';
      const tps = c.tokensPerSec !== null && c.tokensPerSec !== undefined ? `${c.tokensPerSec} tok/s` : '-';
      const hit = c.cacheHitRatePct !== null && c.cacheHitRatePct !== undefined ? `${c.cacheHitRatePct}%` : '-';
      return `| #${c.stepIndex}${subTag} | ${c.modelLabel} | ${formatNumber(c.inputTokens)} | ${hit} | ${formatNumber(c.outputTokens)} | ${formatNumber(c.totalTokens)} | ${tps} | ${c.tools.map((t) => t.name).join(', ') || '-'} |`;
    });

    const inFlightLines = snap.inFlight.length
      ? [
          ...snap.inFlight.map((f) => {
            const mText = f.modelLabel
              ? `${f.modelLabel}${f.model && f.model !== f.modelLabel ? ` (\`${f.model}\`)` : ''}`
              : (f.model ? `\`${f.model}\`` : '识别中');
            const elapsed = f.elapsedSec !== null && f.elapsedSec !== undefined ? ` · 已耗时 ${f.elapsedSec}s` : '';
            return `- **进行中**: ${f.conversationTitle} · 模型: ${mText} · ${f.lastTool || f.hookEventName || '模型调用中'}${elapsed}`;
          }),
          '',
        ]
      : [];

    const text = [
      `### 实时 AI 调用流 (进行中 ${snap.inFlight.length} 个 · 展示 ${filtered.length} 条)`,
      ...inFlightLines,
      '| 步骤 | 模型 | 输入 | 缓存命中 | 输出 | 总计 | 速率 | 工具调用 |',
      '| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |',
      ...(rows.length ? rows : ['| - | 暂无记录 | 0 | - | 0 | 0 | - | - |']),
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        inFlight: snap.inFlight,
        calls: filtered,
        hooksSummary: snap.hooksSummary,
      },
    };
  }

  if (name === 'agy_telemetry_processes') {
    const telemetry = await getProcessTelemetry({
      dataDir: resolvePluginDataDir(),
      appDataDirs,
      activeConversationId: args.conversationId,
      force: true,
    });
    const lm = telemetry.liveModel || null;
    const formatProcModel = (p) => {
      if (!p.activeModel && !p.activeModelLabel) return '-';
      const labels = Array.isArray(p.activeModelLabels) && p.activeModelLabels.length
        ? p.activeModelLabels
        : [p.activeModelLabel || p.activeModel];
      const raws = Array.isArray(p.activeModels) && p.activeModels.length
        ? p.activeModels
        : [p.activeModel].filter(Boolean);
      if (labels.length > 1) {
        return labels.map((lbl, idx) => {
          const r = raws[idx];
          return r && r !== lbl ? `${lbl} (\`${r}\`)` : lbl;
        }).join(' / ');
      }
      const lbl = labels[0];
      const raw = raws[0];
      return raw && raw !== lbl ? `${lbl} (\`${raw}\`)` : lbl;
    };

    const rows = telemetry.processes.slice(0, 15).map((p) =>
      `| ${p.name} | ${p.pid} | ${formatProcModel(p)} | ${p.memoryMB} MB | ${p.cpuSec !== null ? `${p.cpuSec} 秒` : '-'} |`
    );
    const proxyLines = telemetry.proxyEnv.entries.length
      ? telemetry.proxyEnv.entries.map((e) => `- \`${e.name}\`: \`${e.value}\``)
      : ['- 当前进程未检测到 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 环境变量'];

    const liveModelLine = lm?.model
      ? `- **实时运行模型**: ${lm.label || lm.model}${lm.label && lm.label !== lm.model ? ` (\`${lm.model}\`)` : ''} · 状态: ${lm.isGenerating ? '生成中' : '待机'} · 来源: ${lm.sourceLabel || lm.source}${lm.updatedAt ? ` · 更新于 ${lm.updatedAt}` : ''}`
      : '- **实时运行模型**: 暂未检测到活跃模型记录（等待被动 Hook 或本地会话日志）';

    const inFlightLine = lm?.inFlight?.length
      ? `- **进行中会话模型 (${lm.inFlight.length})**: ${lm.inFlight.map((f) => {
          const lbl = f.label || f.model || '未知';
          const rawPart = f.model && f.model !== lbl ? ` (\`${f.model}\`)` : '';
          return `\`${String(f.conversationId || '').slice(0, 8)}\` → ${lbl}${rawPart}`;
        }).join('；')}`
      : null;

    const recentModelsLine = lm?.recentModels?.length > 1
      ? `- **近期活跃模型**: ${lm.recentModels.slice(0, 5).map((m) => `${m.label || m.model}${m.active ? ' [运行中]' : ''}`).join('、')}`
      : null;

    const text = [
      `### 本地进程与合规代理诊断`,
      liveModelLine,
      ...(inFlightLine ? [inFlightLine] : []),
      ...(recentModelsLine ? [recentModelsLine] : []),
      `- **插件自身健康**: PID ${telemetry.self.pid} · 常驻内存 ${telemetry.self.rssMB} MB · 堆内存 ${telemetry.self.heapUsedMB} MB · 已运行 ${telemetry.self.uptimeSec} 秒`,
      `- **允许列表进程**: 共 ${telemetry.processCount} 个 · 合计内存 ${telemetry.totalMemoryMB} MB`,
      '',
      '| 进程名 | PID | 关联实时模型 | 内存 | CPU |',
      '| :--- | ---: | :--- | ---: | ---: |',
      ...(rows.length ? rows : ['| - | - | - | 0 MB | - |']),
      '',
      '#### 代理环境变量只读诊断',
      ...proxyLines,
      `> ${lm?.provenanceNote || telemetry.proxyEnv.complianceNote}`,
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: telemetry,
    };
  }

  if (name === 'agy_telemetry_heatmap') {
    const snap = await buildTelemetrySnapshot({
      appDataDirs,
      scope: 'all',
      range: args.range || '30d',
      enrich: false,
      includeProcesses: false,
    });
    const ins = snap.heatmaps.insights;
    const text = [
      `### 84 天活动热力图分析`,
      `- **活跃天数**: ${ins.activeDays} / ${ins.totalDays} 天 · **连续活跃**: ${ins.currentStreakDays} 天`,
      `- **活跃日均请求**: ${ins.avgDailyRequests} 次`,
      `- **峰值日期**: ${ins.peakDay ? `${ins.peakDay.date} (${ins.peakDay.requests} 次请求, ${formatNumber(ins.peakDay.tokens)} Token)` : '暂无'}`,
      `- **高峰时段**: ${ins.peakHourLabel}`,
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: snap.heatmaps,
    };
  }

  if (name === 'agy_telemetry_cost') {
    const snap = await buildTelemetrySnapshot({
      appDataDirs,
      scope: 'all',
      range: args.range || '30d',
      enrich: false,
      includeProcesses: false,
    });
    const cur = args.currency || snap.config.currency;
    const rate = snap.config.usdToCnyRate;
    const rows = snap.models.map((m) => {
      const hitStr = m.cacheHitRatePct !== null && m.cacheHitRatePct !== undefined ? `${m.cacheHitRatePct}%` : '-';
      return `| ${m.label} (\`${m.model}\`) | ${m.requests} | ${formatNumber(m.totalTokens)} | ${m.sharePct.toFixed(1)}% | ${hitStr} (省 ${formatMoney(m.cacheSavedUsd || 0, cur, rate)}) | 入 $${m.unitPricing.inputPer1M} / 缓 $${m.unitPricing.cacheReadPer1M} / 出 $${m.unitPricing.outputPer1M} | ${formatMoney(m.costUsd, cur, rate)} |`;
    });
    const curLabel = cur === 'CNY' ? '人民币 (¥)' : '美元 ($)';
    const overallHit = snap.cache?.cacheHitRatePct !== null && snap.cache?.cacheHitRatePct !== undefined
      ? `${snap.cache.cacheHitRatePct}% · 缓存累计节省约 ${formatMoney(snap.cache.cacheSavedUsd || 0, cur, rate)}`
      : '暂无缓存命中样本';
    const text = [
      `### 模型参考估算费用 (${RANGE_LABELS[snap.meta.range] || snap.meta.range} · ${curLabel})`,
      `- **总参考费用**: ${formatMoney(snap.kpis.totalCostUsd, cur, rate)} · **均次费用**: ${formatMoney(snap.kpis.avgCostPerCallUsd, cur, rate)} · **提示词缓存命中率**: ${overallHit}`,
      '',
      '| 模型 | 请求数 | 总 Token | 占比 | 缓存命中 / 节省 | 官方 API 单价 ($/1M) | 参考费用 |',
      '| :--- | ---: | ---: | ---: | :--- | :--- | ---: |',
      ...(rows.length ? rows : ['| - | 0 | 0 | 0% | - | - | $0.0000 |']),
      '',
      '> 注：参考估算费用与缓存节省估算均基于各模型官方 API 公开定价计算，非官方账单。',
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        currency: cur,
        usdToCnyRate: rate,
        kpis: snap.kpis,
        cache: snap.cache,
        models: snap.models,
      },
    };
  }

  if (name === 'agy_telemetry_proxy_assistant') {
    const status = await getProxyAssistantStatus({ dataDir: resolvePluginDataDir() });
    const checkLines = Object.values(status.checks).map((c) =>
      `- ${c.ok ? '✅' : '⚠️'} **${c.label}**: ${c.detail}`
    );
    const portLines = status.detectedPorts.length
      ? status.detectedPorts.map((p) => `- \`127.0.0.1:${p.port}\` · ${p.label} (${p.latencyMs}ms)`)
      : ['- 未探测到默认常见本地代理端口（可在面板中手动填写自定义端口）'];
    const psScript = status.scripts.find((s) => s.name === 'launch-agy-proxy.ps1')?.content || '';

    const text = [
      `### AGY 合规免 TUN 代理诊断 (${status.proxyUrl})`,
      ...checkLines,
      '',
      '#### 探测到的本地代理端口 (`127.0.0.1`)',
      ...portLines,
      '',
      '#### PowerShell 合规免 TUN 启动命令',
      '```powershell',
      psScript.trim(),
      '```',
      '',
      `> ${status.complianceNotice}`,
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: status,
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function sendMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === 'ping') {
      sendMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      sendMessage({ jsonrpc: '2.0', id, result });
      return;
    }

    if (method === 'resources/list') {
      sendMessage({ jsonrpc: '2.0', id, result: { resources: [] } });
      return;
    }

    sendMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
}

let buffer = Buffer.alloc(0);

function drainBuffer() {
  while (buffer.length > 0) {
    const str = buffer.toString('utf-8');
    if (str.startsWith('Content-Length:')) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;
      const headerText = buffer.subarray(0, headerEnd).toString('utf-8');
      const match = headerText.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(match[1]);
      const totalNeeded = headerEnd + 4 + len;
      if (buffer.length < totalNeeded) break;
      const body = buffer.subarray(headerEnd + 4, totalNeeded).toString('utf-8');
      buffer = buffer.subarray(totalNeeded);
      try {
        void handleJsonRpc(JSON.parse(body));
      } catch {
        // Ignore malformed body
      }
      continue;
    }

    const nl = buffer.indexOf(0x0a);
    if (nl === -1) break;
    const line = buffer.subarray(0, nl).toString('utf-8').trim();
    buffer = buffer.subarray(nl + 1);
    if (!line) continue;
    try {
      void handleJsonRpc(JSON.parse(line));
    } catch {
      // Ignore malformed line
    }
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  drainBuffer();
});

process.stdin.on('end', () => {
  if (buffer.length > 0) {
    const rest = buffer.toString('utf-8').trim();
    buffer = Buffer.alloc(0);
    if (rest && !rest.startsWith('Content-Length:')) {
      try {
        void handleJsonRpc(JSON.parse(rest));
      } catch {
        // ignore
      }
    }
  }
});
