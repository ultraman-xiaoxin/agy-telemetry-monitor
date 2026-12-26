import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearTranscriptCache,
  hydrateTranscriptIndex,
  parseArgValue,
  parseTranscriptFile,
  parseTranscriptText,
  schedulePersistTranscriptIndex,
} from '../core/transcript-parser.mjs';

test('parseArgValue unwraps JSON-encoded strings safely', () => {
  assert.equal(parseArgValue('"Running check"'), 'Running check');
  assert.deepEqual(parseArgValue('[1,2,3]'), [1, 2, 3]);
  assert.equal(parseArgValue('plain text'), 'plain text');
});

test('parseTranscriptText extracts effective tokens, tool calls, and real vs false-positive quota warnings', () => {
  const lines = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-04T04:00:00Z',
      content: '<USER_REQUEST>\n统计本地 Token 与进程\n</USER_REQUEST>',
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-04T04:00:05Z',
      model: 'gemini-4-neon-high',
      input_tokens: 2000,
      cache_read_tokens: 8000,
      output_tokens: 400,
      tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"', toolSummary: '"Run tests"' } }],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'GENERIC',
      created_at: '2026-12-04T04:01:05Z',
      content: 'Encountered error: HTTP 429 RESOURCE_EXHAUSTED rate limit exceeded',
    }),
    JSON.stringify({
      step_index: 3,
      type: 'GENERIC',
      created_at: '2026-12-04T04:01:06Z',
      content: 'Showing lines 1-100 of 100\nMAX_TOKEN_BUDGET_EXCEEDED quota docs example',
    }),
    '{broken-trailing-json',
  ].join('\n');

  const parsed = parseTranscriptText(lines, 'conv-v2');
  assert.equal(parsed.userInputs, 1);
  assert.equal(parsed.firstPrompt, '统计本地 Token 与进程');
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0].effectiveInputTokens, 10000);
  assert.equal(parsed.turns[0].cacheHitRatePct, 80);
  assert.equal(parsed.turns[0].totalTokens, 10400);
  assert.equal(parsed.turns[0].toolCalls[0].name, 'run_command');
  assert.equal(parsed.turns[0].toolCalls[0].summary, 'Run tests');
  assert.equal(parsed.quotaEvents.length, 1);
});

test('parseTranscriptFile caches by mtime/size and refreshes on update', () => {
  clearTranscriptCache();
  const dir = mkdtempSync(join(tmpdir(), 'agy-tp2-'));
  try {
    const file = join(dir, 'transcript.jsonl');
    writeFileSync(file, `${JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-flash', input_tokens: 100, cache_read_tokens: 0, output_tokens: 50 })}\n`);

    const p1 = parseTranscriptFile(file, 'conv-1');
    const p2 = parseTranscriptFile(file, 'conv-1');
    assert.equal(p1, p2);

    writeFileSync(
      file,
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-flash', input_tokens: 100, cache_read_tokens: 0, output_tokens: 50 })}\n` +
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-flash', input_tokens: 20, cache_read_tokens: 100, output_tokens: 30 })}\n`
    );
    const p3 = parseTranscriptFile(file, 'conv-1');
    assert.notEqual(p3, p1);
    assert.equal(p3.turns.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseTranscriptText extracts spawnedChildren, inferredParentId, and turn duration/tokensPerSec without counting user think time', () => {
  const parentId = '11111111-1111-4111-8111-111111111111';
  const childId = '22222222-2222-4222-8222-222222222222';

  const parentLines = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-10T08:00:00.000Z',
      content: 'Run research subagent',
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-10T08:00:01.000Z',
      model: 'gemini-4-pro',
      input_tokens: 1000,
      cache_read_tokens: 0,
      output_tokens: 200,
      tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Code Researcher"', TypeName: '"research"' } }],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'GENERIC',
      created_at: '2026-12-10T08:00:05.000Z',
      content: `Created the following subagent:\n{\n  "conversationId": "${childId}",\n  "logAbsoluteUri": "file:///tmp/transcript.jsonl"\n}`,
    }),
    JSON.stringify({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-10T08:00:06.000Z',
      model: 'gemini-4-pro',
      input_tokens: 500,
      cache_read_tokens: 0,
      output_tokens: 100,
      tool_calls: [],
    }),
    // User replies 60s later — must NOT be counted as model generation duration for step 3
    JSON.stringify({
      step_index: 4,
      type: 'USER_INPUT',
      created_at: '2026-12-10T08:01:06.000Z',
      content: 'Thanks',
    }),
  ].join('\n');

  const parentParsed = parseTranscriptText(parentLines, parentId);
  assert.equal(parentParsed.spawnedChildren.length, 1);
  assert.deepEqual(parentParsed.spawnedChildren[0], {
    conversationId: childId,
    role: 'Code Researcher',
    typeName: 'research',
  });
  assert.equal(parentParsed.turns[0].durationMs, 4000);
  assert.equal(parentParsed.turns[0].durationSource, 'transcript');
  assert.equal(parentParsed.turns[0].tokensPerSec, 50);
  assert.equal(parentParsed.turns[1].durationMs, null);
  assert.equal(parentParsed.turns[1].tokensPerSec, null);

  const childLines = [
    JSON.stringify({
      step_index: 0,
      type: 'SYSTEM_MESSAGE',
      created_at: '2026-12-10T08:00:05.200Z',
      content: `[Message] timestamp=2026-12-10T08:00:05Z sender=${parentId} priority=MESSAGE_PRIORITY_HIGH content=Inspect module architecture\n</SYSTEM_MESSAGE>`,
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-10T08:00:06.000Z',
      model: 'gemini-4-flash',
      input_tokens: 300,
      cache_read_tokens: 0,
      output_tokens: 150,
      tool_calls: [],
    }),
  ].join('\n');

  const childParsed = parseTranscriptText(childLines, childId);
  assert.equal(childParsed.inferredParentId, parentId);
  assert.equal(childParsed.firstPrompt, 'Inspect module architecture');
});

test('parseTranscriptText fast-paths large GENERIC outputs and persists/hydrates disk index safely', async () => {
  clearTranscriptCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-tp-idx-'));
  try {
    const file = join(root, 'transcript.jsonl');
    const dataDir = join(root, 'pluginData');
    const bigPayload = 'x'.repeat(2048);
    writeFileSync(file, [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-10T09:00:00.000Z', content: 'Fast path check' }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-10T09:00:01.000Z',
        model: 'gemini-4-neon-high',
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 300,
        tool_calls: [{ name: 'read_file', args: { Path: '"big.txt"' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        created_at: '2026-12-10T09:00:04.000Z',
        content: `Showing lines 1-500: ${bigPayload}`,
      }),
    ].join('\n'));

    const p1 = parseTranscriptFile(file, 'conv-fast');
    assert.equal(p1.turns.length, 1);
    assert.equal(p1.turns[0].cacheHitRatePct, 90);
    assert.equal(p1.turns[0].durationMs, 3000);
    assert.equal(p1.turns[0].tokensPerSec, 100);
    assert.equal(p1.lastTimestamp, '2026-12-10T09:00:04.000Z');

    schedulePersistTranscriptIndex(dataDir, new Set([file]));
    await new Promise((r) => setTimeout(r, 480));
    const idxPath = join(dataDir, 'transcript_index_v1.json');
    assert.equal(existsSync(idxPath), true);

    // Cold-start hydration should restore cached summary immediately
    clearTranscriptCache();
    hydrateTranscriptIndex(dataDir);
    const p2 = parseTranscriptFile(file, 'conv-fast');
    assert.equal(p2.turns.length, 1);
    assert.equal(p2.turns[0].cacheHitRatePct, 90);
    assert.equal(p2.turns[0].tokensPerSec, 100);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parseTranscriptText tracks real-time Model Selection changes and backfills missing turn models', () => {
  const lines = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-20T10:00:00Z',
      content: '<USER_REQUEST>Start</USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Hydrogen (High).\n</USER_SETTINGS_CHANGE>',
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T10:00:05Z',
      input_tokens: 1000,
      cache_read_tokens: 0,
      output_tokens: 100,
      tool_calls: [],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'USER_INPUT',
      created_at: '2026-12-20T10:01:00Z',
      content: '<USER_REQUEST>Switch model</USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from Gemini Hydrogen (High) to Gemini Helium (High).\n</USER_SETTINGS_CHANGE>',
    }),
    JSON.stringify({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T10:01:05Z',
      model: 'gemini-helium-high',
      input_tokens: 500,
      cache_read_tokens: 2000,
      output_tokens: 200,
      tool_calls: [],
    }),
  ].join('\n');

  const parsed = parseTranscriptText(lines, 'conv-switch');
  assert.equal(parsed.turns[0].model, 'gemini-4-hydrogen-high');
  assert.equal(parsed.turns[1].model, 'gemini-helium-high');
  assert.equal(parsed.latestSettingsModel, 'gemini-helium-high');
  assert.equal(parsed.latestSettingsDisplayName, 'Gemini Helium (High)');
  assert.equal(parsed.latestModel, 'gemini-helium-high');
});

test('parseTranscriptText preserves decimal versions and latest change in <USER_SETTINGS_CHANGE>', () => {
  const lines = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-26T10:00:00Z',
      content: [
        '<USER_REQUEST>Test decimal version models</USER_REQUEST>',
        '<USER_SETTINGS_CHANGE>',
        'The user changed setting `Model Selection` from None to Claude Opus 5.5 (High). No need to comment on this change.',
        '</USER_SETTINGS_CHANGE>',
        '<USER_SETTINGS_CHANGE>',
        'The user changed setting `Model Selection` from Claude Opus 5.5 (High) to Gemini 3.1 Pro (Medium). No need to comment.',
        '</USER_SETTINGS_CHANGE>',
      ].join('\n'),
    }),
  ].join('\n');

  const parsed = parseTranscriptText(lines, 'conv-decimal');
  assert.equal(parsed.latestSettingsModel, 'gemini-3-1-pro-medium');
  assert.equal(parsed.latestSettingsDisplayName, 'Gemini 3.1 Pro (Medium)');
  assert.equal(parsed.latestModel, 'gemini-3-1-pro-medium');
});
