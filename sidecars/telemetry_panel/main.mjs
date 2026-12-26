/**
 * AGY Telemetry Monitor Sidecar Server (v2.3.1).
 *
 * Strictly uses synchronous `app.page` / `app.api` handlers to remain 100%
 * compatible with AGY's built-in `sidecar_sdk`, while refreshing OS process
 * and proxy diagnostics asynchronously in the background.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTelemetrySnapshotSync } from '../../core/aggregator.mjs';
import { fetchConversationMetadata } from '../../core/conversation-enricher.mjs';
import { findAppDataDirs, listTranscriptFiles, resolvePluginDataDir, safeStat } from '../../core/paths.mjs';
import { DEFAULT_MODEL_CATALOG, loadConfig, saveConfig } from '../../core/pricing.mjs';
import {
  enrichProcessTelemetryWithLiveModel,
  getProcessTelemetry,
  readProxyEnvDiagnostics,
} from '../../core/process-monitor.mjs';
import { resolveRuntimeLiveModelSummary } from '../../core/live-model.mjs';
import { resolveHooksEventsPath } from '../../core/hooks-store.mjs';
import { hydrateTranscriptIndex } from '../../core/transcript-parser.mjs';
import {
  getInstalledThemePack,
  listThemePacks,
  readThemePackAsset,
  resolveActiveThemePack,
  resolveThemesDir,
} from '../../core/theme-packs.mjs';
import {
  ALLOWED_SCRIPT_NAMES,
  applyUserProxyEnv,
  buildProxyUrl,
  clearUserProxyEnv,
  detectSystemProxy,
  detectUserProxyEnv,
  evaluateProxyStatusSnapshot,
  generateProxyArtifacts,
  launchAgyWithProxy,
  sanitizeProxyConfig,
  scanLocalProxyPorts,
  summarizeUserProxyEnvObject,
  testProxyReachability,
  verifyProxyTunnel,
  writeProxyLaunchers,
} from '../../core/proxy-assistant.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');

class StandaloneResponse {
  constructor(body, options = {}) {
    this.body = body;
    this.status = options.status || 200;
    this.contentType = options.contentType || 'text/plain; charset=utf-8';
    this.headers = options.headers || {};
  }
}

class StandaloneSidecarApp {
  constructor(options = {}) {
    this.config = {
      conversationId: options.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '',
    };
    this.port = Number(options.port ?? 4189);
    this.host = options.host || '127.0.0.1';
    this.routes = [];
    this.server = null;
    this.onClose = null;
  }

  page(path, handler) {
    this.routes.push({ method: 'GET', path, handler, defaultType: 'text/html; charset=utf-8' });
  }

  api(path, handler, method = 'GET') {
    this.routes.push({
      method: String(method || 'GET').toUpperCase(),
      path,
      handler,
      defaultType: 'application/json; charset=utf-8',
    });
  }

  async run() {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const reqMethod = (req.method || 'GET').toUpperCase();
      const route = this.routes.find((r) => r.path === url.pathname && r.method === reqMethod);

      if (!route) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      try {
        const data = Object.fromEntries(url.searchParams.entries());
        if (reqMethod === 'POST' || reqMethod === 'PUT' || reqMethod === 'PATCH') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const raw = Buffer.concat(chunks).toString('utf-8').trim();
          if (raw) {
            try {
              Object.assign(data, JSON.parse(raw));
            } catch {
              // Ignore malformed JSON body
            }
          }
        }

        const out = await route.handler(data);
        if (out && typeof out === 'object' && 'body' in out && 'contentType' in out) {
          res.writeHead(out.status || 200, {
            'Content-Type': out.contentType,
            ...(out.headers || {}),
          });
          res.end(out.body);
          return;
        }
        if (typeof out === 'string' || Buffer.isBuffer(out)) {
          res.writeHead(200, { 'Content-Type': route.defaultType });
          res.end(out);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });

    await new Promise((listenResolve) => {
      this.server.listen(this.port, this.host, () => listenResolve());
    });
    const addr = this.server.address();
    this.boundPort = typeof addr === 'object' && addr ? addr.port : this.port;
    return this.server;
  }

  async close() {
    if (typeof this.onClose === 'function') this.onClose();
    if (!this.server) return;
    await new Promise((closeResolve) => this.server.close(() => closeResolve()));
    this.server = null;
  }
}

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

function buildCsvReport(snapshot) {
  const lines = [
    ['时间', '会话ID', '步骤序号', '模型', '输入Token', '输出Token', '总Token', '参考费用(美元)', '调用工具', '是否子会话', '耗时(秒)', '生成速率(tok/s)', '缓存读取Token', '缓存命中率(%)', '缓存节省(美元)'].join(','),
  ];
  for (const c of snapshot.callStream || []) {
    const durSec = c.durationMs ? (c.durationMs / 1000).toFixed(2) : '';
    const tps = c.tokensPerSec !== null && c.tokensPerSec !== undefined ? String(c.tokensPerSec) : '';
    const hitPct = c.cacheHitRatePct !== null && c.cacheHitRatePct !== undefined ? String(c.cacheHitRatePct) : '';
    lines.push([
      csvCell(c.createdAt || ''),
      csvCell(c.conversationId),
      csvCell(c.stepIndex),
      csvCell(c.model),
      csvCell(c.inputTokens),
      csvCell(c.outputTokens),
      csvCell(c.totalTokens),
      csvCell(Number(c.costUsd || 0).toFixed(6)),
      csvCell((c.tools || []).map((t) => t.name).join(';')),
      csvCell(c.isSubSession ? '是' : '否'),
      csvCell(durSec),
      csvCell(tps),
      csvCell(c.cacheReadTokens || 0),
      csvCell(hitPct),
      csvCell(Number(c.cacheSavedUsd || 0).toFixed(6)),
    ].join(','));
  }
  return `\uFEFF${lines.join('\n')}\n`;
}

function buildInitialProcessTelemetry(options = {}) {
  const mem = process.memoryUsage();
  return {
    self: {
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      nodeVersion: process.version,
      platform: options.platform || process.platform,
    },
    processes: [],
    processCount: 0,
    totalMemoryMB: 0,
    proxyEnv: readProxyEnvDiagnostics(options.env),
    sampledAt: new Date().toISOString(),
  };
}

function buildProxyStatusSync(dataDir, cachedProxy) {
  const cfg = loadConfig(dataDir);
  const proxyConfig = sanitizeProxyConfig(cfg.proxyAssistant);
  const proxyUrl = buildProxyUrl(proxyConfig);
  const reachability = cachedProxy.reachability || {
    ok: false,
    host: proxyConfig.host,
    port: proxyConfig.port,
    scheme: proxyConfig.scheme,
    proxyUrl,
    latencyMs: null,
    error: '正在探测...',
  };

  return evaluateProxyStatusSnapshot({
    dataDir,
    proxyConfig,
    proxyUrl,
    systemProxy: cachedProxy.systemProxy,
    userEnv: cachedProxy.userEnv,
    detectedPorts: cachedProxy.detectedPorts,
    reachability,
    env: process.env,
    lastError: cachedProxy.lastError,
  });
}

/**
 * Create and configure the telemetry sidecar server instance.
 * @param {{
 *   standalone?: boolean,
 *   port?: number,
 *   host?: string,
 *   appDataDirs?: string[],
 *   dataDir?: string,
 *   conversationId?: string,
 *   enrich?: boolean,
 *   processOptions?: Record<string, unknown>,
 * }} options
 */
export async function createTelemetrySidecar(options = {}) {
  let SidecarAppImpl = StandaloneSidecarApp;
  let ResponseImpl = StandaloneResponse;
  let isStandalone = Boolean(options.standalone);

  if (!isStandalone) {
    try {
      const sdk = await import('sidecar_sdk');
      if (sdk?.SidecarApp && sdk?.Response) {
        SidecarAppImpl = sdk.SidecarApp;
        ResponseImpl = sdk.Response;
      } else {
        isStandalone = true;
      }
    } catch {
      isStandalone = true;
    }
  }

  const app = isStandalone
    ? new SidecarAppImpl({
        port: options.port,
        host: options.host,
        conversationId: options.conversationId,
      })
    : new SidecarAppImpl();

  const dataDir = resolvePluginDataDir(options.dataDir);
  const appDataDirs = options.appDataDirs;
  const enrich = options.enrich;
  const processOptions = options.processOptions;

  let cachedProcesses = buildInitialProcessTelemetry(processOptions);
  let cachedEnricher = { available: false, byId: {} };
  const cachedProxy = {
    systemProxy: { enabled: false, raw: '', scheme: '', host: '', port: null, override: '' },
    userEnv: summarizeUserProxyEnvObject({}, false),
    detectedPorts: [],
    reachability: null,
    lastError: '',
  };
  const proxyExecFileAsync = options.proxyExecFileAsync;
  const proxySpawnFn = options.proxySpawnFn;
  const proxyToggleJobs = new Map();
  const proxyTestJobs = new Map();

  let procRefreshing = false;
  let proxyRefreshing = false;
  let proxyInitialized = false;
  let enrichRefreshing = false;
  let processesVersion = 0;
  let enricherVersion = 0;

  const staticFileCache = new Map();
  const readStaticCached = (filePath) => {
    const st = safeStat(filePath);
    if (st && st.isFile) {
      const hit = staticFileCache.get(filePath);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
        return hit.content;
      }
      const content = readFileSync(filePath, 'utf-8');
      staticFileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, content });
      return content;
    }
    return readFileSync(filePath, 'utf-8');
  };

  const telemetryMemo = new Map();

  const computeTelemetryFingerprint = (scope, range, activeConversationId) => {
    const dirs = findAppDataDirs(appDataDirs);
    const files = listTranscriptFiles(dirs);
    let filesSig = `${files.length}`;
    for (const f of files) {
      filesSig += `|${f.conversationId}:${f.mtimeMs}:${f.size}`;
    }
    const hooksPath = resolveHooksEventsPath(dataDir, dirs);
    const hooksSt = hooksPath ? safeStat(hooksPath) : null;
    const cfgSt = safeStat(join(dataDir, 'config.json'));
    const minuteBucket = Math.floor(Date.now() / 60_000);
    return [
      scope,
      range,
      activeConversationId,
      filesSig,
      hooksSt ? `${hooksSt.mtimeMs}:${hooksSt.size}` : '0',
      cfgSt ? `${cfgSt.mtimeMs}:${cfgSt.size}` : '0',
      processesVersion,
      enricherVersion,
      minuteBucket,
    ].join('#');
  };

  const refreshProcessesBg = () => {
    if (procRefreshing) return Promise.resolve();
    procRefreshing = true;
    return getProcessTelemetry({ ...(processOptions || {}), includeLiveModel: false })
      .then((res) => {
        cachedProcesses = res;
        processesVersion += 1;
      })
      .catch(() => {})
      .finally(() => { procRefreshing = false; });
  };

  const refreshEnricherBg = () => {
    if (enrich === false || enrichRefreshing) return;
    enrichRefreshing = true;
    fetchConversationMetadata()
      .then((res) => {
        cachedEnricher = res;
        enricherVersion += 1;
      })
      .catch(() => {})
      .finally(() => { enrichRefreshing = false; });
  };

  const refreshProxyBg = () => {
    if (proxyRefreshing) return;
    proxyRefreshing = true;
    proxyInitialized = true;
    const saved = sanitizeProxyConfig(loadConfig(dataDir).proxyAssistant);
    Promise.all([
      detectSystemProxy({ execFileAsync: proxyExecFileAsync }),
      detectUserProxyEnv({ execFileAsync: proxyExecFileAsync }),
      scanLocalProxyPorts(),
      testProxyReachability({ host: saved.host, port: saved.port, scheme: saved.scheme, timeoutMs: 700 }),
    ])
      .then(([systemProxy, userEnv, detectedPorts, reachability]) => {
        cachedProxy.systemProxy = systemProxy;
        cachedProxy.userEnv = userEnv;
        cachedProxy.detectedPorts = detectedPorts;
        cachedProxy.reachability = reachability;
      })
      .catch(() => {})
      .finally(() => { proxyRefreshing = false; });
  };

  // Fast cold-start: hydrate persisted transcript summary index (~2-5ms) and kick off
  // background probes without blocking server bind on slow Windows PowerShell startup.
  hydrateTranscriptIndex(dataDir);
  const initialProcPromise = refreshProcessesBg();
  await Promise.race([
    initialProcPromise,
    new Promise((r) => setTimeout(r, 15)),
  ]);
  refreshEnricherBg();
  const proxyWarmupTimer = setTimeout(() => {
    if (!proxyInitialized) refreshProxyBg();
  }, 180);
  if (typeof proxyWarmupTimer.unref === 'function') proxyWarmupTimer.unref();

  const bgTimer = setInterval(() => {
    refreshProcessesBg();
    refreshEnricherBg();
  }, 5000);
  if (typeof bgTimer.unref === 'function') bgTimer.unref();

  if (isStandalone) {
    app.onClose = () => {
      clearTimeout(proxyWarmupTimer);
      clearInterval(bgTimer);
    };
  }

  // Register routes — EVERY handler below is 100% SYNCHRONOUS for sidecar_sdk compatibility.
  const resolvePackForRequest = (data = {}) => {
    const requested = typeof data.pack === 'string' && data.pack.trim()
      ? data.pack.trim()
      : loadConfig(dataDir).uiPack;
    return resolveActiveThemePack(dataDir, requested);
  };

  app.page('/', (data = {}) => {
    const pack = resolvePackForRequest(data);
    const htmlPath = pack.builtin ? join(__dirname, 'index.html') : pack.entryHtml;
    return new ResponseImpl(readStaticCached(htmlPath), {
      contentType: 'text/html; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  });

  if (isStandalone) {
    app.api('/preload.js', () => new ResponseImpl('/* standalone preload stub */\n', {
      contentType: 'application/javascript',
    }), 'GET');
  }

  app.api('/styles.css', (data = {}) => {
    const pack = resolvePackForRequest(data);
    const cssPath = pack.builtin ? join(__dirname, 'styles.css') : pack.entryCss;
    return new ResponseImpl(readStaticCached(cssPath), {
      contentType: 'text/css; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  }, 'GET');

  app.api('/app.js', (data = {}) => {
    const pack = resolvePackForRequest(data);
    const jsPath = pack.builtin ? join(__dirname, 'app.js') : pack.entryJs;
    return new ResponseImpl(readStaticCached(jsPath), {
      contentType: 'application/javascript; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  }, 'GET');

  app.api('/api/themes', () => {
    const cfg = loadConfig(dataDir);
    const active = resolveActiveThemePack(dataDir, cfg.uiPack);
    return {
      activePack: active.id,
      requestedPack: cfg.uiPack,
      themesDir: resolveThemesDir(dataDir),
      packs: listThemePacks(dataDir),
    };
  }, 'GET');

  app.api('/api/themes/select', (data = {}) => {
    const packId = String(data.packId || '').trim().toLowerCase();
    if (packId !== 'default' && !getInstalledThemePack(dataDir, packId)) {
      return new ResponseImpl(JSON.stringify({ ok: false, error: 'Theme pack is not installed' }), {
        status: 404,
        contentType: 'application/json; charset=utf-8',
      });
    }
    const updated = saveConfig(dataDir, { uiPack: packId });
    return {
      ok: true,
      activePack: updated.uiPack,
      config: updated,
    };
  }, 'POST');

  app.api('/api/theme/asset', (data = {}) => {
    const asset = readThemePackAsset(dataDir, data.pack, data.file);
    if (!asset.ok) {
      return new ResponseImpl(asset.error, {
        status: asset.status,
        contentType: 'text/plain; charset=utf-8',
      });
    }
    if (data.encoding === 'base64') {
      return {
        ok: true,
        type: asset.contentType,
        encoding: 'base64',
        size: asset.size,
        data: asset.buffer.toString('base64'),
      };
    }
    return new ResponseImpl(asset.buffer, {
      status: 200,
      contentType: asset.contentType,
      headers: { 'Cache-Control': 'public, max-age=3600' },
    });
  }, 'GET');

  app.api('/api/telemetry', (data = {}) => {
    refreshProcessesBg();
    const activeConversationId = data.conversationId || app.config?.conversationId || '';
    const scope = data.scope === 'all' ? 'all' : 'current';
    const range = ['session', '24h', '7d', '30d', 'all'].includes(data.range)
      ? data.range
      : 'session';

    const memoKey = `${scope}|${range}|${activeConversationId}`;
    const fingerprint = computeTelemetryFingerprint(scope, range, activeConversationId);
    const cached = telemetryMemo.get(memoKey);
    if (cached && cached.fingerprint === fingerprint && !cached.hasInFlight) {
      if (data.etag && data.etag === cached.etag) {
        return {
          unchanged: true,
          etag: cached.etag,
          generatedAt: new Date().toISOString(),
        };
      }
      return {
        unchanged: false,
        etag: cached.etag,
        ...cached.snapshot,
      };
    }

    const snapshot = buildTelemetrySnapshotSync({
      appDataDirs,
      dataDir,
      activeConversationId,
      scope,
      range,
      enricher: cachedEnricher,
      processes: cachedProcesses,
    });

    const stableProcesses = snapshot.processes
      ? {
          processCount: snapshot.processes.processCount,
          totalMemoryMB: snapshot.processes.totalMemoryMB,
          liveModel: snapshot.processes.liveModel,
          processes: snapshot.processes.processes,
          proxyEnv: snapshot.processes.proxyEnv,
        }
      : null;

    const hashPayload = {
      ...snapshot,
      meta: { ...snapshot.meta, generatedAt: '' },
      processes: stableProcesses,
    };
    const etag = createHash('sha256')
      .update(JSON.stringify(hashPayload))
      .digest('hex')
      .slice(0, 24);

    if (telemetryMemo.size > 16) {
      const oldest = telemetryMemo.keys().next().value;
      telemetryMemo.delete(oldest);
    }
    telemetryMemo.set(memoKey, {
      fingerprint,
      etag,
      snapshot,
      hasInFlight: Boolean(snapshot.inFlight && snapshot.inFlight.length > 0),
    });

    if (data.etag && data.etag === etag) {
      return {
        unchanged: true,
        etag,
        generatedAt: snapshot.meta.generatedAt,
      };
    }

    return {
      unchanged: false,
      etag,
      ...snapshot,
    };
  }, 'GET');

  app.api('/api/processes', (data = {}) => {
    refreshProcessesBg();
    const liveModel = resolveRuntimeLiveModelSummary({
      dataDir,
      appDataDirs,
      activeConversationId: data.conversationId || app.config?.conversationId || '',
    });
    return enrichProcessTelemetryWithLiveModel(cachedProcesses, liveModel);
  }, 'GET');

  app.api('/api/export', (data = {}) => {
    const activeConversationId = data.conversationId || app.config?.conversationId || '';
    const scope = data.scope === 'all' ? 'all' : 'current';
    const range = ['session', '24h', '7d', '30d', 'all'].includes(data.range)
      ? data.range
      : 'all';
    const format = data.format === 'json' ? 'json' : 'csv';

    const snapshot = buildTelemetrySnapshotSync({
      appDataDirs,
      dataDir,
      activeConversationId,
      scope,
      range,
      enricher: cachedEnricher,
      processes: null,
    });

    const dateStamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      return new ResponseImpl(JSON.stringify(snapshot, null, 2), {
        contentType: 'application/json; charset=utf-8',
        headers: {
          'Content-Disposition': `attachment; filename="agy-telemetry-${dateStamp}.json"`,
        },
      });
    }

    return new ResponseImpl(buildCsvReport(snapshot), {
      contentType: 'text/csv; charset=utf-8',
      headers: {
        'Content-Disposition': `attachment; filename="agy-telemetry-${dateStamp}.csv"`,
      },
    });
  }, 'GET');

  app.api('/api/config', () => ({
    config: loadConfig(dataDir),
    catalog: DEFAULT_MODEL_CATALOG,
    pluginRoot: PLUGIN_ROOT,
    dataDir,
  }), 'GET');

  app.api('/api/config', (data = {}) => {
    const updated = saveConfig(dataDir, data);
    return {
      ok: true,
      config: updated,
    };
  }, 'POST');

  app.api('/api/proxy/status', (data = {}) => {
    if (!proxyInitialized || data.refresh === '1' || data.refresh === 'true') {
      refreshProxyBg();
    }
    return buildProxyStatusSync(dataDir, cachedProxy);
  }, 'GET');

  app.api('/api/proxy/test', (data = {}) => {
    const saved = loadConfig(dataDir).proxyAssistant;
    const clean = sanitizeProxyConfig({
      scheme: data.scheme || saved.scheme,
      host: data.host || saved.host,
      port: data.port || saved.port,
    });
    const proxyUrl = buildProxyUrl(clean);
    const testId = randomUUID();
    const job = {
      testId,
      pending: true,
      ok: false,
      host: clean.host,
      port: clean.port,
      scheme: clean.scheme,
      proxyUrl,
      latencyMs: null,
      error: null,
    };
    proxyTestJobs.set(testId, job);
    if (proxyTestJobs.size > 32) {
      const oldest = proxyTestJobs.keys().next().value;
      proxyTestJobs.delete(oldest);
    }

    const verifyTunnel = data.verifyTunnel === true || data.verifyTunnel === 'true';
    const probeRunner = verifyTunnel ? verifyProxyTunnel : testProxyReachability;
    probeRunner({ ...clean, timeoutMs: data.timeoutMs })
      .then((res) => {
        Object.assign(job, res, { pending: false });
      })
      .catch((err) => {
        Object.assign(job, { pending: false, ok: false, error: err?.message || '检测失败' });
      });

    return { ...job };
  }, 'POST');

  app.api('/api/proxy/test', (data = {}) => {
    const job = data.testId ? proxyTestJobs.get(String(data.testId)) : null;
    if (!job) {
      return { pending: false, ok: false, error: '未找到测试任务' };
    }
    return { ...job };
  }, 'GET');

  app.api('/api/proxy/generate', (data = {}) => {
    const patch = data.proxyAssistant && typeof data.proxyAssistant === 'object'
      ? data.proxyAssistant
      : {
          scheme: data.scheme,
          host: data.host,
          port: data.port,
          bypassList: data.bypassList,
          agyExecutablePath: data.agyExecutablePath,
        };
    const updated = saveConfig(dataDir, { proxyAssistant: patch });
    const written = writeProxyLaunchers(dataDir, updated.proxyAssistant);
    refreshProxyBg();
    return {
      ok: true,
      dir: written.dir,
      files: written.files,
      scripts: written.scripts,
      config: updated.proxyAssistant,
    };
  }, 'POST');

  app.api('/api/proxy/toggle', (data = {}) => {
    const enabled = data.enabled === true || data.enabled === 'true' || data.enabled === 1;
    const saved = loadConfig(dataDir).proxyAssistant;
    const prevEnabled = Boolean(saved.enabled);
    const paramPatch = {
      scheme: data.scheme !== undefined ? data.scheme : saved.scheme,
      host: data.host !== undefined ? data.host : saved.host,
      port: data.port !== undefined ? data.port : saved.port,
      bypassList: data.bypassList !== undefined ? data.bypassList : saved.bypassList,
      agyExecutablePath: data.agyExecutablePath !== undefined ? data.agyExecutablePath : saved.agyExecutablePath,
    };
    // Persist parameters first without prematurely flipping `enabled` before OS write succeeds
    const paramSaved = saveConfig(dataDir, { proxyAssistant: paramPatch });
    const clean = sanitizeProxyConfig({ ...paramSaved.proxyAssistant, enabled });
    const written = writeProxyLaunchers(dataDir, clean);
    const proxyUrl = buildProxyUrl(clean);
    const jobId = randomUUID();
    const job = {
      jobId,
      pending: true,
      ok: false,
      enabled: prevEnabled,
      requestedEnabled: enabled,
      proxyUrl,
      dir: written.dir,
      config: paramSaved.proxyAssistant,
      message: enabled ? '正在写入并校验免 TUN 代理环境变量...' : '正在关闭免 TUN 代理并清理环境变量...',
    };
    proxyToggleJobs.set(jobId, job);
    if (proxyToggleJobs.size > 32) {
      const oldest = proxyToggleJobs.keys().next().value;
      proxyToggleJobs.delete(oldest);
    }

    const actionPromise = enabled
      ? applyUserProxyEnv(clean, { execFileAsync: proxyExecFileAsync })
      : clearUserProxyEnv({ execFileAsync: proxyExecFileAsync });

    actionPromise
      .then((res) => {
        if (res?.userEnv) {
          cachedProxy.userEnv = res.userEnv;
        }
        if (res?.ok) {
          const nextCfg = saveConfig(dataDir, { proxyAssistant: { ...paramPatch, enabled } });
          cachedProxy.lastError = '';
          Object.assign(job, res, {
            pending: false,
            enabled,
            config: nextCfg.proxyAssistant,
          });
        } else {
          const revertedCfg = saveConfig(dataDir, { proxyAssistant: { ...paramPatch, enabled: prevEnabled } });
          cachedProxy.lastError = res?.message || '环境变量写入失败';
          Object.assign(job, res, {
            pending: false,
            ok: false,
            enabled: prevEnabled,
            config: revertedCfg.proxyAssistant,
          });
        }
        refreshProxyBg();
      })
      .catch((err) => {
        const msg = err?.message || '操作失败';
        const revertedCfg = saveConfig(dataDir, { proxyAssistant: { ...paramPatch, enabled: prevEnabled } });
        cachedProxy.lastError = msg;
        Object.assign(job, {
          pending: false,
          ok: false,
          enabled: prevEnabled,
          config: revertedCfg.proxyAssistant,
          message: msg,
        });
      });

    return { ...job };
  }, 'POST');

  app.api('/api/proxy/toggle', (data = {}) => {
    const job = data.jobId ? proxyToggleJobs.get(String(data.jobId)) : null;
    if (!job) {
      return { pending: false, ok: false, message: '未找到切换任务' };
    }
    return { ...job };
  }, 'GET');

  app.api('/api/proxy/launch', (data = {}) => {
    const saved = loadConfig(dataDir).proxyAssistant;
    const clean = sanitizeProxyConfig({
      ...saved,
      ...(data.scheme ? { scheme: data.scheme } : {}),
      ...(data.host ? { host: data.host } : {}),
      ...(data.port ? { port: data.port } : {}),
      ...(data.bypassList !== undefined ? { bypassList: data.bypassList } : {}),
      ...(data.agyExecutablePath !== undefined ? { agyExecutablePath: data.agyExecutablePath } : {}),
    });
    return launchAgyWithProxy(dataDir, clean, { spawnFn: proxySpawnFn });
  }, 'POST');

  app.api('/api/proxy/download', (data = {}) => {
    const fileName = String(data.file || '').trim();
    if (!ALLOWED_SCRIPT_NAMES.includes(fileName)) {
      return new ResponseImpl('Invalid or unsupported script filename', {
        status: 400,
        contentType: 'text/plain; charset=utf-8',
      });
    }
    const saved = loadConfig(dataDir).proxyAssistant;
    const script = generateProxyArtifacts(saved).find((s) => s.name === fileName);
    if (!script) {
      return new ResponseImpl('Not Found', {
        status: 404,
        contentType: 'text/plain; charset=utf-8',
      });
    }
    return new ResponseImpl(script.content, {
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      headers: {
        'Content-Disposition': `attachment; filename="${script.name}"`,
      },
    });
  }, 'GET');

  return { app, isStandalone };
}

function parseCliArgs(argv) {
  const opts = {
    standalone: argv.includes('--standalone'),
    port: Number(process.env.PORT || 4189),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--port' && argv[i + 1]) {
      opts.port = Number(argv[i + 1]);
    }
  }
  return opts;
}

const isMain = Boolean(
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()
);
if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  const { app, isStandalone } = await createTelemetrySidecar({
    standalone: cli.standalone,
    port: cli.port,
  });
  await app.run();
  if (isStandalone) {
    console.log(`[AGY 监测面板] 本地独立预览服务已启动: http://${app.host}:${app.boundPort}/`);
  }
}
