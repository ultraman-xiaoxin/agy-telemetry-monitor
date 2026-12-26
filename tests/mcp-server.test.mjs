import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER = join(__dirname, '..', 'mcp', 'server.mjs');

test('mcp/server.mjs v2 handles initialize, tools/list, and all 5 v2 telemetry tools', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-mcp2-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  const convId = '33333333-3333-4333-8333-333333333333';

  try {
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    writeFileSync(join(logsDir, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T08:00:00Z', content: 'Test MCP v2' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-04T08:00:05Z', model: 'gemini-4-neon', input_tokens: 1000, cache_read_tokens: 4000, output_tokens: 200, tool_calls: [] }),
    ].join('\n'));
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, 'hooks_events.jsonl'),
      `${JSON.stringify({
        ts: new Date().toISOString(),
        hookEventName: 'PreInvocation',
        conversationId: convId,
        modelName: 'gemini-6-xenon-xhigh',
      })}\n`,
      'utf-8'
    );

    const child = spawn(process.execPath, [MCP_SERVER], {
      env: {
        ...process.env,
        PLUGIN_DATA: dataDir,
        AGY_TELEMETRY_APP_DATA_DIRS: appData,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf-8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const l of lines) {
        if (l.trim()) responses.push(JSON.parse(l));
      }
    });

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'agy_telemetry_summary', arguments: { conversationId: convId } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'agy_telemetry_calls', arguments: { conversationId: convId } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'agy_telemetry_processes', arguments: {} } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'agy_telemetry_heatmap', arguments: { range: '30d' } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'agy_telemetry_cost', arguments: { currency: 'CNY' } } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'agy_telemetry_proxy_assistant', arguments: {} } },
    ];

    for (const r of requests) {
      child.stdin.write(`${JSON.stringify(r)}\n`);
    }
    child.stdin.end();

    await new Promise((resolve) => child.on('close', resolve));

    assert.equal(responses.length, 8);
    const byId = Object.fromEntries(responses.map((r) => [r.id, r]));
    assert.equal(byId[1].result.serverInfo.version, '2.8.2');
    assert.deepEqual(
      byId[2].result.tools.map((t) => t.name),
      [
        'agy_telemetry_summary',
        'agy_telemetry_calls',
        'agy_telemetry_processes',
        'agy_telemetry_heatmap',
        'agy_telemetry_cost',
        'agy_telemetry_proxy_assistant',
      ]
    );
    assert.equal(byId[3].result.structuredContent.kpis.requests, 1);
    assert.equal(byId[3].result.structuredContent.cache.cacheHitRatePct, 80);
    assert.match(byId[3].result.content[0].text, /80%/);
    assert.equal(byId[4].result.structuredContent.calls.length, 1);
    assert.ok(byId[5].result.structuredContent.self.pid > 0);
    assert.equal(byId[5].result.structuredContent.liveModel.model, 'gemini-6-xenon-xhigh');
    assert.equal(byId[5].result.structuredContent.liveModel.label, 'Gemini 6 Xenon (XHigh)');
    assert.match(byId[5].result.content[0].text, /实时运行模型/);
    assert.match(byId[5].result.content[0].text, /Gemini 6 Xenon \(XHigh\)/);
    assert.match(byId[5].result.content[0].text, /关联实时模型/);
    assert.equal(byId[6].result.structuredContent.daily.length, 84);
    assert.equal(byId[7].result.structuredContent.currency, 'CNY');
    assert.equal(byId[7].result.structuredContent.cache.cacheHitRatePct, 80);
    assert.match(byId[7].result.content[0].text, /缓存命中/);
    assert.ok(byId[8].result.structuredContent.checks.loopbackSafe);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
