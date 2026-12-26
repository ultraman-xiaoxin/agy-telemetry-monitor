import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProcessTelemetry, listAllowedProcesses, maskProxyUrl, readProxyEnvDiagnostics } from '../core/process-monitor.mjs';
import { appendHookEvent } from '../core/hooks-store.mjs';
import { clearTranscriptCache } from '../core/transcript-parser.mjs';

test('maskProxyUrl hides embedded credentials while preserving scheme and host', () => {
  assert.equal(maskProxyUrl('http://alice:secret123@127.0.0.1:7890'), 'http://***:***@127.0.0.1:7890');
  assert.equal(maskProxyUrl('socks5://token@localhost:1080'), 'socks5://***@localhost:1080');
  assert.equal(maskProxyUrl('http://127.0.0.1:7890'), 'http://127.0.0.1:7890');
});

test('readProxyEnvDiagnostics reads standard proxy env vars safely and masks credentials', () => {
  const diag = readProxyEnvDiagnostics({
    HTTPS_PROXY: 'http://user:pw@proxy.local:8080',
    NO_PROXY: 'localhost,127.0.0.1',
    SECRET_API_KEY: 'must-never-appear',
  });
  assert.equal(diag.hasProxyEnv, true);
  assert.equal(diag.entries.length, 2);
  assert.equal(diag.entries[0].value, 'http://***:***@proxy.local:8080');
  assert.equal(diag.entries.some((e) => e.name === 'SECRET_API_KEY'), false);
});

test('listAllowedProcesses handles Windows single-object JSON and filters allowlist', async () => {
  const single = await listAllowedProcesses({
    platform: 'win32',
    execFileAsync: async () => ({
      stdout: JSON.stringify({ ProcessName: 'node', Id: 1234, WorkingSet64: 104857600, CPU: 4.56 }),
    }),
  });
  assert.equal(single.length, 1);
  assert.equal(single[0].name, 'node');
  assert.equal(single[0].memoryMB, 100);
  assert.equal(single[0].cpuSec, 4.6);

  const filtered = await listAllowedProcesses({
    platform: 'win32',
    execFileAsync: async () => ({
      stdout: JSON.stringify([
        { ProcessName: 'Antigravity', Id: 10, WorkingSet64: 524288000, CPU: 12.1 },
        { ProcessName: 'chrome', Id: 20, WorkingSet64: 999999999, CPU: 99.9 },
      ]),
    }),
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, 'Antigravity');
});

test('getProcessTelemetry degrades gracefully when OS process command fails', async () => {
  const res = await getProcessTelemetry({
    platform: 'win32',
    execFileAsync: async () => { throw new Error('timeout'); },
    env: {},
    includeLiveModel: false,
  });
  assert.equal(res.processCount, 0);
  assert.ok(res.self.pid > 0);
  assert.equal(res.proxyEnv.hasProxyEnv, false);
  assert.equal(res.liveModel, null);
});

test('getProcessTelemetry resolves live real-time model names dynamically and only attributes AGY processes', async () => {
  clearTranscriptCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-proc-model-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  const convA = '11111111-1111-4111-8111-111111111111';
  const convB = '22222222-2222-4222-8222-222222222222';

  try {
    const logsA = join(appData, 'brain', convA, '.system_generated', 'logs');
    mkdirSync(logsA, { recursive: true });
    writeFileSync(join(logsA, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-26T10:00:00Z', content: 'Hello' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-26T10:00:05Z', model: 'gemini-4-hydrogen-high', input_tokens: 100, output_tokens: 20, tool_calls: [] }),
    ].join('\n'));

    const mockProcs = async () => ({
      stdout: JSON.stringify([
        { ProcessName: 'Antigravity', Id: 1001, WorkingSet64: 524288000, CPU: 25.0 },
        { ProcessName: 'language_server', Id: 1002, WorkingSet64: 314572800, CPU: 15.0 },
        { ProcessName: 'node', Id: 1003, WorkingSet64: 52428800, CPU: 1.0 },
      ]),
    });

    // Initially picks up model from transcript
    const snap1 = await getProcessTelemetry({
      platform: 'win32',
      execFileAsync: mockProcs,
      dataDir,
      appDataDirs: [appData],
      nowMs: Date.parse('2026-12-26T10:01:00Z'),
    });
    assert.equal(snap1.liveModel.model, 'gemini-4-hydrogen-high');
    assert.equal(snap1.liveModel.label, 'Gemini 4 Hydrogen (High)');
    assert.equal(snap1.liveModel.source, 'transcript:turn');
    assert.equal(snap1.liveModel.isGenerating, false);

    const lsProc1 = snap1.processes.find((p) => p.name === 'language_server');
    const agyProc1 = snap1.processes.find((p) => p.name === 'Antigravity');
    const nodeProc1 = snap1.processes.find((p) => p.name === 'node');
    assert.equal(lsProc1.role, 'agy-runtime');
    assert.equal(lsProc1.activeModel, 'gemini-4-hydrogen-high');
    assert.equal(agyProc1.role, 'agy-client');
    assert.equal(agyProc1.activeModelLabel, 'Gemini 4 Hydrogen (High)');
    assert.equal(nodeProc1.activeModel, null);
    assert.equal(nodeProc1.activeModelLabel, null);

    // Real-time switch via passive hooks to a brand-new never-hardcoded model + concurrent sub-session model
    appendHookEvent(dataDir, {
      ts: '2026-12-26T10:02:00Z',
      hookEventName: 'PreInvocation',
      conversationId: convA,
      modelName: 'gemini-6-xenon-xhigh',
      toolName: null,
    });
    appendHookEvent(dataDir, {
      ts: '2026-12-26T10:02:05Z',
      hookEventName: 'PreInvocation',
      conversationId: convB,
      modelName: 'claude-opus-6-high',
      toolName: null,
    });

    const snap2 = await getProcessTelemetry({
      platform: 'win32',
      execFileAsync: mockProcs,
      dataDir,
      appDataDirs: [appData],
      nowMs: Date.parse('2026-12-26T10:02:10Z'),
    });
    assert.equal(snap2.liveModel.isGenerating, true);
    assert.equal(snap2.liveModel.model, 'claude-opus-6-high');
    assert.equal(snap2.liveModel.label, 'Claude Opus 6 (High)');
    assert.equal(snap2.liveModel.inFlight.length, 2);

    const lsProc2 = snap2.processes.find((p) => p.name === 'language_server');
    assert.deepEqual(lsProc2.activeModels, ['claude-opus-6-high', 'gemini-6-xenon-xhigh']);
    assert.deepEqual(lsProc2.activeModelLabels, ['Claude Opus 6 (High)', 'Gemini 6 Xenon (XHigh)']);
    assert.equal(lsProc2.isGenerating, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
