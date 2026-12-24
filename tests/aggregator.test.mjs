import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTelemetrySnapshot } from '../core/aggregator.mjs';
import { clearTranscriptCache } from '../core/transcript-parser.mjs';
import { appendHookEvent } from '../core/hooks-store.mjs';

test('buildTelemetrySnapshot builds v2 metrics without removed AGY built-in panels', async () => {
  clearTranscriptCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-agg2-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  const convId = '11111111-1111-4111-8111-111111111111';

  try {
    const logs = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });

    const now = new Date('2026-12-04T10:00:00Z');
    writeFileSync(join(logs, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T09:50:00Z', content: 'Analyze tokens' }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-04T09:51:00Z',
        model: 'gemini-4-pro',
        input_tokens: 4000,
        cache_read_tokens: 6000,
        output_tokens: 500,
        tool_calls: [{ name: 'read_file', args: { Path: '"a.js"' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-04T09:58:00Z',
        model: 'gemini-4-flash',
        input_tokens: 1000,
        cache_read_tokens: 3000,
        output_tokens: 200,
        tool_calls: [],
      }),
    ].join('\n'));

    appendHookEvent(dataDir, {
      ts: '2026-12-04T09:59:30Z',
      hookEventName: 'PreInvocation',
      conversationId: convId,
      modelName: 'gemini-helium-high',
      toolName: 'read_file',
    });

    const snap = await buildTelemetrySnapshot({
      appDataDirs: [appData],
      dataDir,
      activeConversationId: convId,
      scope: 'current',
      range: 'session',
      enrich: false,
      processOptions: {
        platform: 'win32',
        execFileAsync: async () => ({
          stdout: JSON.stringify([{ ProcessName: 'node', Id: 99, WorkingSet64: 52428800, CPU: 1.5 }]),
        }),
        env: { HTTP_PROXY: 'http://127.0.0.1:7890' },
      },
      now,
    });

    assert.equal('cacheTimeline' in snap, false);
    assert.equal('tasks' in snap, false);
    assert.equal('subagents' in snap, false);

    assert.equal(snap.meta.activeModel, 'gemini-helium-high');
    assert.equal(snap.meta.activeModelLabel, 'Gemini Helium (High)');
    assert.equal(snap.inFlight[0].modelLabel, 'Gemini Helium (High)');

    assert.equal(snap.kpis.requests, 2);
    assert.equal(snap.kpis.inputTokens, 14000);
    assert.equal(snap.kpis.freshInputTokens, 5000);
    assert.equal(snap.kpis.cacheReadTokens, 9000);
    assert.equal(snap.kpis.cacheHitRatePct, 64.3);
    assert.ok(snap.kpis.cacheSavedUsd > 0);
    assert.equal(snap.cache.cacheHitRatePct, 64.3);
    assert.equal(snap.cache.hitTurns, 2);
    assert.equal(snap.cache.totalTurns, 2);
    assert.equal(snap.cache.turnHitRatioPct, 100);
    assert.equal(snap.cache.status, 'medium');
    assert.equal(snap.callStream[0].cacheHitRatePct, 75);
    assert.equal(snap.callStream[1].cacheHitRatePct, 60);
    assert.equal(snap.kpis.outputTokens, 700);
    assert.equal(snap.kpis.totalTokens, 14700);
    assert.equal(snap.kpis.avgTokensPerCall, 7350);
    assert.equal(snap.kpis.activeCallCount, 1);

    assert.equal(snap.callStream.length, 2);
    assert.equal(snap.callStream[0].stepIndex, 2);
    assert.equal(snap.inFlight.length, 1);
    assert.equal(snap.dailyTrend.length, 14);
    assert.equal(snap.heatmaps.insights.activeDays, 1);
    assert.equal(snap.quota.pace.requestsPerHour5h, 0.4);
    assert.equal(snap.processes.processCount, 1);
    assert.equal(snap.processes.proxyEnv.hasProxyEnv, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildTelemetrySnapshot rolls up multi-level sub-session tokens to main session and computes live & session-end token/s', async () => {
  clearTranscriptCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-agg-sub-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  const mainId = 'aaaa1111-1111-4111-8111-111111111111';
  const childId = 'bbbb2222-2222-4222-8222-222222222222';
  const grandChildId = 'cccc3333-3333-4333-8333-333333333333';

  try {
    for (const id of [mainId, childId, grandChildId]) {
      mkdirSync(join(appData, 'brain', id, '.system_generated', 'logs'), { recursive: true });
    }

    writeFileSync(join(appData, 'brain', mainId, '.system_generated', 'logs', 'transcript.jsonl'), [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-10T10:00:00.000Z', content: 'Main workflow' }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-10T10:00:01.000Z',
        model: 'gemini-4-pro',
        input_tokens: 1000,
        cache_read_tokens: 0,
        output_tokens: 200,
        tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Lead Researcher"', TypeName: '"research"' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        created_at: '2026-12-10T10:00:03.000Z',
        content: `Created the following subagent:\n{"conversationId":"${childId}"}`,
      }),
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-10T10:00:10.000Z',
        model: 'gemini-4-pro',
        input_tokens: 500,
        cache_read_tokens: 0,
        output_tokens: 300,
        tool_calls: [],
      }),
    ].join('\n'));

    writeFileSync(join(appData, 'brain', childId, '.system_generated', 'logs', 'transcript.jsonl'), [
      JSON.stringify({
        step_index: 0,
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-10T10:00:03.100Z',
        content: `[Message] timestamp=2026-12-10T10:00:03Z sender=${mainId} priority=HIGH content=Research part A\n</SYSTEM_MESSAGE>`,
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-10T10:00:04.000Z',
        model: 'gemini-4-flash',
        input_tokens: 600,
        cache_read_tokens: 0,
        output_tokens: 100,
        tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Deep Checker"', TypeName: '"research"' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        created_at: '2026-12-10T10:00:06.000Z',
        content: `Created the following subagent:\n{"conversationId":"${grandChildId}"}`,
      }),
    ].join('\n'));

    writeFileSync(join(appData, 'brain', grandChildId, '.system_generated', 'logs', 'transcript.jsonl'), [
      JSON.stringify({
        step_index: 0,
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-10T10:00:06.100Z',
        content: `[Message] timestamp=2026-12-10T10:00:06Z sender=${childId} priority=HIGH content=Check leaf\n</SYSTEM_MESSAGE>`,
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-10T10:00:07.000Z',
        model: 'gemini-4-flash',
        input_tokens: 400,
        cache_read_tokens: 0,
        output_tokens: 100,
        tool_calls: [],
      }),
    ].join('\n'));

    // Hook events: step 3 finished in 3s (100 tok/s) AND an active in-flight generation on mainId
    appendHookEvent(dataDir, {
      ts: '2026-12-10T10:00:10.000Z',
      hookEventName: 'PreInvocation',
      conversationId: mainId,
      modelName: 'gemini-4-pro',
    });
    appendHookEvent(dataDir, {
      ts: '2026-12-10T10:00:13.000Z',
      hookEventName: 'PostInvocation',
      conversationId: mainId,
      modelName: 'gemini-4-pro',
    });
    appendHookEvent(dataDir, {
      ts: '2026-12-10T10:00:13.100Z',
      hookEventName: 'Stop',
      conversationId: mainId,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    });
    // Start a live turn
    appendHookEvent(dataDir, {
      ts: '2026-12-10T10:01:00.000Z',
      hookEventName: 'PreInvocation',
      conversationId: childId,
      modelName: 'gemini-4-flash',
    });

    const liveSnap = await buildTelemetrySnapshot({
      appDataDirs: [appData],
      dataDir,
      activeConversationId: childId, // even focusing childId resolves to mainId!
      scope: 'current',
      range: 'session',
      enrich: false,
      includeProcesses: false,
      now: new Date('2026-12-10T10:01:04.500Z'),
    });

    assert.equal('subagents' in liveSnap, false);
    assert.equal(liveSnap.meta.activeConversationId, mainId);
    assert.equal(liveSnap.meta.conversationCount, 1);
    assert.equal(liveSnap.meta.subSessionCount, 2);

    // Total across main (1200 + 800 = 2000) + child (700) + grandchild (500) = 3200
    assert.equal(liveSnap.kpis.requests, 4);
    assert.equal(liveSnap.kpis.totalTokens, 3200);
    assert.equal(liveSnap.conversations.length, 1);
    assert.equal(liveSnap.conversations[0].childCount, 2);
    assert.equal(liveSnap.conversations[0].childrenTokens, 1200);
    assert.equal(liveSnap.activeSession.own.totalTokens, 2000);
    assert.equal(liveSnap.activeSession.childrenTotal.totalTokens, 1200);
    assert.equal(liveSnap.activeSession.childrenTotal.count, 2);
    assert.equal(liveSnap.activeSession.children.find((c) => c.id === grandChildId)?.depth, 2);

    // Check no double counting in scope='all'
    const allSnap = await buildTelemetrySnapshot({
      appDataDirs: [appData],
      dataDir,
      activeConversationId: mainId,
      scope: 'all',
      range: 'session',
      enrich: false,
      includeProcesses: false,
      now: new Date('2026-12-10T10:01:04.500Z'),
    });
    assert.equal(allSnap.kpis.totalTokens, 3200);

    // Live throughput: measured turns = main step1 (200 tok / 2s = 100 tok/s) + main step3 (300 tok / 3s = 100 tok/s) + child step1 (100 tok / 2s = 50 tok/s)
    // Total measured = 600 out / 7s = 85.7 tok/s
    assert.equal(liveSnap.throughput.isGenerating, true);
    assert.equal(liveSnap.throughput.liveElapsedSec, 4.5);
    assert.equal(liveSnap.throughput.sessionEnded, false);
    assert.equal(liveSnap.throughput.measuredTurns, 3);
    assert.equal(liveSnap.throughput.sessionAvgTokensPerSec, 85.7);
    assert.equal(liveSnap.throughput.peakTokensPerSec, 100);

    // Finish child turn and Stop -> sessionEnded: true
    appendHookEvent(dataDir, {
      ts: '2026-12-10T10:01:05.000Z',
      hookEventName: 'PostInvocation',
      conversationId: childId,
      modelName: 'gemini-4-flash',
    });
    appendHookEvent(dataDir, {
      ts: '2026-12-10T10:01:05.100Z',
      hookEventName: 'Stop',
      conversationId: childId,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    });

    const endedSnap = await buildTelemetrySnapshot({
      appDataDirs: [appData],
      dataDir,
      activeConversationId: mainId,
      scope: 'current',
      range: 'session',
      enrich: false,
      includeProcesses: false,
      now: new Date('2026-12-10T10:02:00.000Z'),
    });
    assert.equal(endedSnap.throughput.isGenerating, false);
    assert.equal(endedSnap.throughput.sessionEnded, true);
    assert.equal(endedSnap.throughput.sessionAvgTokensPerSec, 85.7);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
