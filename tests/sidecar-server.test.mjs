import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTelemetrySidecar } from '../sidecars/telemetry_panel/main.mjs';
import { clearTranscriptCache } from '../core/transcript-parser.mjs';
import { appendHookEvent } from '../core/hooks-store.mjs';

test('sidecar HTTP server v2 serves UI, /preload.js, ETag telemetry, processes, export, and pricing config', async () => {
  clearTranscriptCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-sidecar2-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  const convId = '44444444-4444-4444-8444-444444444444';

  const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
  mkdirSync(logsDir, { recursive: true });
  writeFileSync(join(logsDir, 'transcript.jsonl'), [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T08:10:00Z', content: 'Sidecar v2 check' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-04T08:10:02Z', model: 'gemini-4-pro', input_tokens: 500, cache_read_tokens: 1500, output_tokens: 100, tool_calls: [] }),
  ].join('\n'));

  const execCalls = [];
  let failNextProxyWrite = false;
  const decodePs = (args = []) => {
    const idx = args.indexOf('-EncodedCommand');
    return idx !== -1 && args[idx + 1] ? Buffer.from(args[idx + 1], 'base64').toString('utf16le') : args.join(' ');
  };
  const { app, isStandalone } = await createTelemetrySidecar({
    standalone: true,
    port: 0,
    host: '127.0.0.1',
    appDataDirs: [appData],
    dataDir,
    conversationId: convId,
    enrich: false,
    proxyExecFileAsync: async (bin, args) => {
      const decoded = decodePs(args);
      execCalls.push({ bin, args, decoded });
      if (failNextProxyWrite && decoded.includes('Set-ItemProperty')) {
        failNextProxyWrite = false;
        throw new Error('simulated HKCU write error');
      }
      if (decoded.includes('Set-ItemProperty')) {
        return {
          stdout: JSON.stringify({
            HTTP_PROXY: 'http://127.0.0.1:7897',
            HTTPS_PROXY: 'http://127.0.0.1:7897',
            ALL_PROXY: 'http://127.0.0.1:7897',
            GRPC_PROXY_EXP: 'http://127.0.0.1:7897',
            NO_PROXY: 'localhost,127.0.0.1,::1,corp.local',
            NODE_USE_ENV_PROXY: '1',
          }),
        };
      }
      return { stdout: '' };
    },
    processOptions: {
      platform: 'win32',
      execFileAsync: async () => ({
        stdout: JSON.stringify([
          { ProcessName: 'language_server', Id: 501, WorkingSet64: 209715200, CPU: 5.0 },
          { ProcessName: 'node', Id: 500, WorkingSet64: 104857600, CPU: 2.0 },
        ]),
      }),
      env: { HTTPS_PROXY: 'http://u:p@127.0.0.1:7890' },
    },
  });
  assert.equal(isStandalone, true);
  await app.run();

  try {
    const base = `http://127.0.0.1:${app.boundPort}`;

    const htmlResp = await fetch(`${base}/`);
    assert.equal(htmlResp.status, 200);
    const html = await htmlResp.text();
    assert.match(html, /\/preload\.js/);
    assert.match(html, /<script src="\/app\.js"><\/script>/);
    assert.match(html, /<meta name="color-scheme" content="light dark"/);
    assert.match(html, /bento-shell/);
    assert.match(html, /overview-heatmap-wrap/);
    assert.match(html, /theme-pack-picker/);
    assert.match(html, /theme-pack-dialog/);
    assert.match(html, /theme-mode-group/);
    assert.match(html, /data-theme-mode="paper"/);
    assert.match(html, /data-theme-mode="glass"/);
    assert.match(html, /accent-picker/);
    assert.match(html, /accent-color-input/);
    assert.match(html, /stroke-width="1\.5"/);
    assert.match(html, /proxy-master-toggle/);
    assert.match(html, /proxy-reapply-btn/);
    assert.match(html, /proxy-restart-banner/);
    assert.match(html, /subsession-breakdown-card/);
    assert.match(html, /session-speed-banner/);
    assert.match(html, /kpi-speed/);
    assert.match(html, /kpi-cache-rate/);
    assert.match(html, /kpi-cache-meter/);
    assert.match(html, /active-model-pill/);
    assert.doesNotMatch(html, /\/logo\.svg/);
    assert.doesNotMatch(html, /brand-logo/);
    assert.doesNotMatch(html, /type="module"/);
    assert.doesNotMatch(html, /theme-btn/);
    assert.doesNotMatch(html, /id="config-form"/);
    assert.doesNotMatch(html, /save-price-btn/);

    const css = await (await fetch(`${base}/styles.css`)).text();
    assert.match(css, /#f6f7f9/i);
    assert.match(css, /#ffffff/i);
    assert.match(css, /#eaecef/i);
    assert.match(css, /#635bff/i);
    assert.match(css, /#ecebfe/i);
    assert.match(css, /#f2f4f7/i);
    assert.match(css, /#21252b/i);
    assert.match(css, /#282c34/i);
    assert.match(css, /#2c313c/i);
    assert.match(css, /#abb2bf/i);
    assert.match(css, /--ink-secondary:\s*#4b5563/i);
    assert.match(css, /\.bento-shell\s+td[\s\S]*?color:\s*var\(--ink-primary\)/);
    assert.match(css, /:root\[data-theme="glass"\]/);
    assert.match(css, /SF Pro Display/);
    assert.match(css, /backdrop-filter:\s*blur\(/);
    assert.match(css, /prefers-reduced-transparency:\s*reduce/);
    assert.match(css, /padding:\s*5px 7px/);
    assert.match(css, /dashed/);
    assert.match(css, /rgba\(16,\s*24,\s*40,\s*0\.03\)/);
    assert.match(css, /in oklab/);
    assert.match(css, /\.ui-switch/);
    assert.match(css, /@container/);
    assert.match(css, /@starting-style/);

    const js = await (await fetch(`${base}/app.js`)).text();
    assert.match(js, /startViewTransition/);
    assert.match(js, /renderBlockMeter/);
    assert.match(js, /renderOverviewHeatmap/);
    assert.match(js, /renderSubsessionBreakdown/);
    assert.match(js, /renderThroughputKpiAndBanner/);
    assert.match(js, /renderCacheKpi/);
    assert.match(js, /hydrateCachedSnapshot/);
    assert.match(js, /applyThemeMode/);
    assert.match(js, /applyGlassHostTokens/);
    assert.match(js, /applyThemeColor/);
    assert.match(js, /--heat-pct/);

    const logoResp = await fetch(`${base}/logo.svg`);
    assert.equal(logoResp.status, 404);

    // Verify all registered route handlers are strictly synchronous (sidecar_sdk compatibility)
    for (const r of app.routes) {
      assert.notEqual(r.handler.constructor.name, 'AsyncFunction', `Route ${r.method} ${r.path} must be synchronous`);
      const directOut = r.handler({});
      assert.equal(typeof directOut?.then, 'undefined', `Route ${r.method} ${r.path} must not return a Promise`);
    }

    const preloadResp = await fetch(`${base}/preload.js`);
    assert.equal(preloadResp.status, 200);

    const t1 = await (await fetch(`${base}/api/telemetry`)).json();
    assert.equal(t1.unchanged, false);
    assert.equal(t1.kpis.requests, 1);
    assert.equal(t1.kpis.totalTokens, 2100);
    assert.equal(t1.kpis.cacheReadTokens, 1500);
    assert.equal(t1.kpis.freshInputTokens, 500);
    assert.equal(t1.kpis.cacheHitRatePct, 75);
    assert.ok(t1.kpis.cacheSavedUsd > 0);
    assert.equal(t1.cache.cacheHitRatePct, 75);
    assert.equal(t1.cache.status, 'high');
    assert.ok(t1.throughput && typeof t1.throughput === 'object');
    assert.ok(t1.activeSession && typeof t1.activeSession === 'object');
    assert.equal(t1.processes.processCount, 2);
    assert.equal(t1.processes.liveModel.model, 'gemini-4-pro');
    assert.equal(t1.processes.liveModel.label, 'Gemini 4 Pro');
    assert.equal(t1.processes.processes.find((p) => p.name === 'language_server')?.activeModel, 'gemini-4-pro');
    assert.equal(t1.processes.processes.find((p) => p.name === 'node')?.activeModel, null);
    assert.equal(t1.processes.proxyEnv.entries[0].value, 'http://***:***@127.0.0.1:7890');

    const t2 = await (await fetch(`${base}/api/telemetry?etag=${t1.etag}`)).json();
    assert.equal(t2.unchanged, true);

    const procResp = await (await fetch(`${base}/api/processes`)).json();
    assert.equal(procResp.processCount, 2);
    assert.equal(procResp.liveModel.model, 'gemini-4-pro');

    // Immediately reflects real-time model switches on /api/processes without waiting for OS process poll
    appendHookEvent(dataDir, {
      ts: new Date().toISOString(),
      hookEventName: 'PreInvocation',
      conversationId: convId,
      modelName: 'gemini-7-krypton-high',
    });
    const procRespAfterSwitch = await (await fetch(`${base}/api/processes`)).json();
    assert.equal(procRespAfterSwitch.liveModel.model, 'gemini-7-krypton-high');
    assert.equal(procRespAfterSwitch.liveModel.label, 'Gemini 7 Krypton (High)');
    assert.equal(procRespAfterSwitch.processes.find((p) => p.name === 'language_server')?.activeModel, 'gemini-7-krypton-high');
    assert.equal(procRespAfterSwitch.processes.find((p) => p.name === 'node')?.activeModel, null);

    const csvResp = await fetch(`${base}/api/export?format=csv`);
    assert.equal(csvResp.status, 200);
    const csvText = await csvResp.text();
    assert.match(csvText, /^\uFEFF?时间,会话ID,步骤序号,模型,输入Token,输出Token,总Token.*缓存读取Token,缓存命中率\(%\),缓存节省\(美元\)/);
    assert.match(csvText, /gemini-4-pro,2000,100,2100/);
    assert.match(csvText, /,1500,75,/);

    const postCfg = await (await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currency: 'CNY',
        themeMode: 'dark',
        themeColor: '#10b981',
        modelPricingOverrides: {
          'gemini-4-pro': { inputPer1M: 999, cacheReadPer1M: 88, outputPer1M: 9999 },
        },
      }),
    })).json();
    assert.equal(postCfg.ok, true);
    assert.equal(postCfg.config.currency, 'CNY');
    assert.equal(postCfg.config.themeMode, 'dark');
    assert.equal(postCfg.config.themeColor, '#10b981');
    assert.equal('modelPricingOverrides' in postCfg.config, false);

    const proxyStatus = await (await fetch(`${base}/api/proxy/status`)).json();
    assert.ok(proxyStatus.checks && proxyStatus.scripts.length === 5);

    const proxyGen = await (await fetch(`${base}/api/proxy/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scheme: 'http', host: '127.0.0.1', port: 7897, bypassList: 'corp.local' }),
    })).json();
    assert.equal(proxyGen.ok, true);
    assert.equal(proxyGen.files.length, 5);
    assert.equal(proxyGen.config.port, 7897);

    let proxyTest = await (await fetch(`${base}/api/proxy/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '127.0.0.1', port: app.boundPort }),
    })).json();
    assert.ok(proxyTest.testId);
    for (let i = 0; i < 20 && proxyTest.pending; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      proxyTest = await (await fetch(`${base}/api/proxy/test?testId=${encodeURIComponent(proxyTest.testId)}`)).json();
    }
    assert.equal(proxyTest.pending, false);
    assert.equal(proxyTest.ok, true);

    const dlResp = await fetch(`${base}/api/proxy/download?file=launch-agy-proxy.bat`);
    assert.equal(dlResp.status, 200);
    const dlText = await dlResp.text();
    assert.match(dlText, /http:\/\/127\.0\.0\.1:7897/);

    const badDl = await fetch(`${base}/api/proxy/download?file=../../secret.txt`);
    assert.equal(badDl.status, 400);

    execCalls.length = 0;
    let toggleOn = await (await fetch(`${base}/api/proxy/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, scheme: 'http', host: '127.0.0.1', port: 7897 }),
    })).json();
    assert.ok(toggleOn.jobId);
    for (let i = 0; i < 20 && toggleOn.pending; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      toggleOn = await (await fetch(`${base}/api/proxy/toggle?jobId=${encodeURIComponent(toggleOn.jobId)}`)).json();
    }
    assert.equal(toggleOn.pending, false);
    assert.equal(toggleOn.ok, true);
    assert.equal(toggleOn.enabled, true);

    const statusAfterOn = await (await fetch(`${base}/api/proxy/status`)).json();
    assert.equal(statusAfterOn.enabled, true);

    let toggleOff = await (await fetch(`${base}/api/proxy/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })).json();
    for (let i = 0; i < 20 && toggleOff.pending; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      toggleOff = await (await fetch(`${base}/api/proxy/toggle?jobId=${encodeURIComponent(toggleOff.jobId)}`)).json();
    }
    assert.equal(toggleOff.pending, false);
    assert.equal(toggleOff.enabled, false);
    const writeCalls = execCalls.filter((c) => /Set-ItemProperty|Remove-ItemProperty/.test(c.decoded));
    assert.equal(writeCalls.length, 2);
    assert.match(writeCalls[0].decoded, /Set-ItemProperty/);
    assert.match(writeCalls[1].decoded, /Remove-ItemProperty/);

    // Failed write must NOT leave enabled=true in config or UI status
    failNextProxyWrite = true;
    let toggleFail = await (await fetch(`${base}/api/proxy/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, scheme: 'http', host: '127.0.0.1', port: 7897 }),
    })).json();
    for (let i = 0; i < 20 && toggleFail.pending; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      toggleFail = await (await fetch(`${base}/api/proxy/toggle?jobId=${encodeURIComponent(toggleFail.jobId)}`)).json();
    }
    assert.equal(toggleFail.pending, false);
    assert.equal(toggleFail.ok, false);
    assert.equal(toggleFail.enabled, false);
    const statusAfterFail = await (await fetch(`${base}/api/proxy/status`)).json();
    assert.equal(statusAfterFail.enabled, false);
    assert.match(statusAfterFail.lastError, /simulated HKCU write error/);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('createTelemetrySidecar does not block startup on slow OS process probes', async () => {
  clearTranscriptCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-sidecar-fast-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  mkdirSync(join(appData, 'brain'), { recursive: true });

  const start = Date.now();
  const { app } = await createTelemetrySidecar({
    standalone: true,
    port: 0,
    host: '127.0.0.1',
    appDataDirs: [appData],
    dataDir,
    enrich: false,
    proxyExecFileAsync: async () => ({ stdout: '' }),
    processOptions: {
      platform: 'win32',
      execFileAsync: async () => {
        await new Promise((r) => setTimeout(r, 800));
        return { stdout: JSON.stringify([{ ProcessName: 'node', Id: 123, WorkingSet64: 10485760, CPU: 1.0 }]) };
      },
    },
  });
  const elapsed = Date.now() - start;

  try {
    assert.ok(elapsed < 250, `Expected non-blocking startup (<250ms), took ${elapsed}ms`);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
