// Regression coverage for the Five Realms UI and preserved Sidecar contracts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTelemetrySidecar } from '../sidecars/telemetry_panel/main.mjs';
import { buildTelemetrySnapshotSync } from '../core/aggregator.mjs';

const fixture = mkdtempSync(join(tmpdir(), 'agy-ui-contract-'));
mkdirSync(join(fixture, 'brain', 'session-a', '.system_generated', 'logs'), { recursive: true });
mkdirSync(join(fixture, 'brain', 'session-b', '.system_generated', 'logs'), { recursive: true });
const today = new Date('2026-12-05T04:00:00Z');
function seed(id, days, tokens) {
  const entries = [{ type: 'USER_INPUT', content: `Fixture ${id}`, created_at: today.toISOString() }];
  for (const ago of days) entries.push({ type: 'PLANNER_RESPONSE', created_at: new Date(+today - ago * 86400000).toISOString(), model: 'gemini-2.5-pro', input_tokens: tokens, output_tokens: 200, step_index: ago + 1, tool_calls: [{ name: 'read_file', args: {} }] });
  writeFileSync(join(fixture, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), entries.map(JSON.stringify).join('\n'));
}
seed('session-a', [0, 2, 10], 1000);
seed('session-b', [0], 3000);
const opts = { appDataDirs: [fixture], dataDir: join(fixture, 'config'), activeConversationId: 'session-a', now: today };

test('session and time filters retain their telemetry semantics', () => {
  const all = buildTelemetrySnapshotSync({ ...opts, scope: 'all', range: 'all' });
  const current = buildTelemetrySnapshotSync({ ...opts, scope: 'current', range: 'session' });
  const week = buildTelemetrySnapshotSync({ ...opts, scope: 'current', range: '7d' });
  assert.equal(all.kpis.requests, 4);
  assert.equal(all.kpis.totalTokens, 6800);
  assert.equal(current.kpis.requests, 3);
  assert.equal(week.kpis.requests, 2);
  assert.equal(all.heatmaps.daily.length, 84);
  assert.equal(all.heatmaps.hourlyMatrix.length, 7);
  assert.ok(all.heatmaps.hourlyMatrix.every(row => row.length === 24));
});

test('all registered host handlers return synchronously; HTTP routes and exports remain usable', async t => {
  const { app } = await createTelemetrySidecar({ standalone: true, port: 0, appDataDirs: [fixture], dataDir: join(fixture, 'server'), enrich: false });
  t.after(() => app.close());
  for (const route of app.routes) assert.notEqual(route.handler.constructor.name, 'AsyncFunction', route.path);
  const readPaths = ['/', '/styles.css', '/app.js', '/logo.svg', '/preload.js', '/api/telemetry', '/api/processes', '/api/export', '/api/config', '/api/proxy/status'];
  for (const path of readPaths) {
    const route = app.routes.find(r => r.path === path && r.method === 'GET');
    assert.ok(route, path);
    const out = route.handler({ scope: 'all', range: 'all' });
    assert.ok(!out || typeof out.then !== 'function', path);
  }
  for (const path of ['/api/proxy/test', '/api/proxy/toggle']) {
    assert.ok(app.routes.some(r => r.path === path && r.method === 'GET'));
    assert.ok(app.routes.some(r => r.path === path && r.method === 'POST'));
  }
  for (const path of ['/api/proxy/generate', '/api/proxy/launch']) assert.ok(app.routes.some(r => r.path === path && r.method === 'POST'));
  assert.ok(app.routes.some(r => r.path === '/api/proxy/download' && r.method === 'GET'));
  await app.run();
  const base = `http://127.0.0.1:${app.boundPort}`;
  const snap = await (await fetch(`${base}/api/telemetry?scope=all&range=all`)).json();
  assert.equal(snap.kpis.requests, 4);
  const csv = await (await fetch(`${base}/api/export?format=csv&scope=all`)).text();
  assert.match(csv, /gemini-2\.5-pro/);
  const json = await (await fetch(`${base}/api/export?format=json&scope=all`)).json();
  assert.equal(json.kpis.totalTokens, 6800);
});

test('classic bootstrap, host gateway and preserved element contracts', () => {
  const html = readFileSync(new URL('../sidecars/telemetry_panel/index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../sidecars/telemetry_panel/app.js', import.meta.url), 'utf8');
  assert.ok(html.indexOf('src="/preload.js"') < html.indexOf('href="/styles.css"'));
  assert.match(html, /<script src="\/app.js"><\/script>/);
  assert.doesNotMatch(html, /type=["']module|(?:src|href)=["']https?:/);
  assert.match(js, /^\(\(\) => \{\s*'use strict';/);
  assert.match(js, /window\.sidecar\?\.fetch/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, 'unique IDs');
  for (const id of 'tab-nav conv-select scope-group range-group currency-btn poll-btn refresh-btn export-btn kpi-tokens kpi-quota kpi-cost kpi-monitor overview-trend-chart overview-quota-bars overview-calls-preview overview-models-table call-search call-model-filter inflight-banner call-stream-table process-list-table proxy-env-box hooks-recent-list heatmap-insights heatmap-metric-group daily-heatmap-wrap hourly-matrix-wrap cost-daily-chart cost-models-table cost-convs-table rate-limit-list proxy-master-toggle proxy-reapply-btn proxy-launch-btn proxy-restart-banner proxy-overall-badge proxy-checks-grid proxy-rescan-btn proxy-detected-ports proxy-form proxy-test-btn proxy-test-result proxy-script-select proxy-copy-btn proxy-download-btn proxy-script-preview tooltip live-dot live-label'.split(' ')) assert.ok(ids.includes(id), id);
});
