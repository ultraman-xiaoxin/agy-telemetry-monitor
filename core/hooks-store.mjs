/**
 * Persistent JSONL store for passive lifecycle hook telemetry events
 * stored solely inside `${PLUGIN_DATA}/hooks_events.jsonl`.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStat } from './paths.mjs';

const MAX_HOOKS_BYTES = 5 * 1024 * 1024;
const ROTATE_KEEP_LINES = 2000;
const hooksReadCache = new Map();

/**
 * Append one passive hook event to `<dataDir>/hooks_events.jsonl` with auto-rotation.
 * @param {string} dataDir
 * @param {Record<string, unknown>} event
 */
export function appendHookEvent(dataDir, event) {
  if (!dataDir || !event || typeof event !== 'object') return;
  mkdirSync(dataDir, { recursive: true });
  const filePath = join(dataDir, 'hooks_events.jsonl');
  const line = `${JSON.stringify(event)}\n`;
  appendFileSync(filePath, line, 'utf-8');
  hooksReadCache.delete(filePath);

  const st = safeStat(filePath);
  if (st && st.size > MAX_HOOKS_BYTES) {
    try {
      const lines = readFileSync(filePath, 'utf-8').split('\n').filter(Boolean);
      const kept = lines.slice(-ROTATE_KEEP_LINES);
      writeFileSync(filePath, `${kept.join('\n')}\n`, 'utf-8');
    } catch {
      // Never throw on rotation
    }
  }
}

/**
 * Read up to `limit` recent hook events and derive per-conversation runtime status.
 * Uses (mtimeMs, size, limit) caching to avoid redundant disk reads during polling.
 * @param {string} dataDir
 * @param {number} limit
 */
export function readHookEvents(dataDir, limit = 5000) {
  const empty = { events: [], byConversation: {}, totalEvents: 0, quotaEvents: [] };
  if (!dataDir) return empty;
  const filePath = join(dataDir, 'hooks_events.jsonl');
  const st = safeStat(filePath);
  if (!st || !st.isFile) {
    hooksReadCache.delete(filePath);
    return empty;
  }

  const cached = hooksReadCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.limit === limit) {
    return cached.result;
  }

  let lines;
  try {
    lines = readFileSync(filePath, 'utf-8').split('\n').filter(Boolean);
  } catch {
    return empty;
  }

  const sliced = lines.slice(-limit);
  const events = [];
  const byConversation = {};
  const pendingByConv = new Map();
  const quotaEvents = [];

  for (const line of sliced) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;
    events.push(ev);

    const cid = ev.conversationId;
    const evMs = typeof ev.ts === 'string' ? Date.parse(ev.ts) : NaN;
    if (cid) {
      if (!byConversation[cid]) {
        byConversation[cid] = {
          lastEvent: null,
          lastTs: null,
          lastTool: null,
          lastModel: null,
          lastModelTs: null,
          lastTerminationReason: null,
          lastStopTs: null,
          lastStopMs: null,
          fullyIdle: true,
          hookEventCount: 0,
          invocations: [],
          activeInvocation: null,
        };
      }
      const state = byConversation[cid];
      state.hookEventCount += 1;
      state.lastEvent = ev.hookEventName || state.lastEvent;
      state.lastTs = ev.ts || state.lastTs;
      if (ev.toolName) state.lastTool = ev.toolName;
      if (typeof ev.modelName === 'string' && ev.modelName.trim()) {
        state.lastModel = ev.modelName.trim();
        state.lastModelTs = ev.ts || state.lastModelTs;
      }

      if (ev.hookEventName === 'PreInvocation') {
        state.fullyIdle = false;
        if (!Number.isNaN(evMs)) {
          pendingByConv.set(cid, {
            startMs: evMs,
            startTs: ev.ts,
            modelName: ev.modelName || null,
            firstToolMs: null,
            hadTools: false,
          });
        }
      } else if (ev.hookEventName === 'PostToolUse') {
        const pending = pendingByConv.get(cid);
        if (pending) {
          pending.hadTools = true;
          if (!pending.firstToolMs && !Number.isNaN(evMs)) {
            pending.firstToolMs = evMs;
          }
        }
      } else if (ev.hookEventName === 'PostInvocation') {
        const pending = pendingByConv.get(cid);
        if (pending && !Number.isNaN(evMs)) {
          const durationMs = evMs - pending.startMs;
          if (durationMs >= 100 && durationMs <= 600_000) {
            state.invocations.push({
              startMs: pending.startMs,
              endMs: evMs,
              durationMs,
              modelName: pending.modelName || ev.modelName || null,
              hadTools: pending.hadTools,
            });
          }
        }
        pendingByConv.delete(cid);
      } else if (ev.hookEventName === 'Stop') {
        state.fullyIdle = ev.fullyIdle !== false;
        state.lastTerminationReason = ev.terminationReason || null;
        state.lastStopTs = ev.ts || state.lastStopTs;
        if (!Number.isNaN(evMs)) state.lastStopMs = evMs;
        if (state.fullyIdle) {
          pendingByConv.delete(cid);
        }
      }
    }

    const reason = String(ev.terminationReason || '');
    const err = String(ev.error || '');
    if (
      /MAX_TOKEN_BUDGET_EXCEEDED|MAX_INVOCATIONS|MAX_FORCED_INVOCATIONS/i.test(reason) ||
      /RESOURCE_EXHAUSTED|quota|\b429\b|rate.?limit/i.test(err)
    ) {
      quotaEvents.push({
        conversationId: cid || null,
        stepIndex: Number(ev.stepIdx) || 0,
        createdAt: ev.ts || null,
        source: 'hook',
        excerpt: reason ? `Stop: ${reason}${err ? ` (${err})` : ''}` : err.slice(0, 180),
      });
    }
  }

  for (const [cid, state] of Object.entries(byConversation)) {
    const pending = pendingByConv.get(cid);
    if (pending && state.fullyIdle === false) {
      state.activeInvocation = {
        startMs: pending.startMs,
        startTs: pending.startTs,
        modelName: pending.modelName,
        hadTools: pending.hadTools,
      };
    }
  }

  const result = {
    events,
    byConversation,
    totalEvents: events.length,
    quotaEvents,
  };
  hooksReadCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, limit, result });
  return result;
}
