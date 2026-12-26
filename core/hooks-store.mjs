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
 * Resolve the read-only path to `hooks_events.jsonl`.
 * Prefers `<dataDir>/hooks_events.jsonl`; if absent, checks `<appDataDir>/plugin_data/agy-telemetry-monitor/hooks_events.jsonl`
 * within the provided `appDataDirs` so standalone previews and generic MCP clients still read live AGY hooks safely.
 * @param {string | null | undefined} dataDir
 * @param {string[] | null | undefined} [appDataDirs]
 * @returns {string | null}
 */
export function resolveHooksEventsPath(dataDir, appDataDirs = null) {
  if (dataDir) {
    const primary = join(dataDir, 'hooks_events.jsonl');
    const st = safeStat(primary);
    if (st && st.isFile) return primary;
  }
  if (Array.isArray(appDataDirs)) {
    for (const appDir of appDataDirs) {
      if (!appDir || typeof appDir !== 'string') continue;
      const candidate = join(appDir, 'plugin_data', 'agy-telemetry-monitor', 'hooks_events.jsonl');
      const st = safeStat(candidate);
      if (st && st.isFile) return candidate;
    }
  }
  return dataDir ? join(dataDir, 'hooks_events.jsonl') : null;
}

/**
 * Read up to `limit` recent hook events and derive per-conversation runtime status.
 * Uses (mtimeMs, size, limit) caching to avoid redundant disk reads during polling.
 * @param {string} dataDir
 * @param {number} [limit]
 * @param {string[] | null | undefined} [appDataDirs]
 */
export function readHookEvents(dataDir, limit = 5000, appDataDirs = null) {
  const empty = { events: [], byConversation: {}, totalEvents: 0, quotaEvents: [], latestGlobalModel: null };
  const filePath = resolveHooksEventsPath(dataDir, appDataDirs);
  if (!filePath) return empty;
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
  let latestGlobalModel = null;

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
    const cleanModelName = typeof ev.modelName === 'string' ? ev.modelName.trim() : '';
    if (cleanModelName && cleanModelName.toLowerCase() !== 'unknown') {
      const candidateMs = Number.isNaN(evMs) ? 0 : evMs;
      if (!latestGlobalModel || candidateMs >= latestGlobalModel.ms) {
        latestGlobalModel = {
          modelName: cleanModelName,
          ts: ev.ts || null,
          ms: candidateMs,
          conversationId: cid || null,
          hookEventName: ev.hookEventName || null,
          toolName: ev.toolName || null,
        };
      }
    }
    if (cid) {
      if (!byConversation[cid]) {
        byConversation[cid] = {
          lastEvent: null,
          lastTs: null,
          lastTool: null,
          lastModel: null,
          lastModelTs: null,
          lastModelEvent: null,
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
      if (cleanModelName && cleanModelName.toLowerCase() !== 'unknown') {
        state.lastModel = cleanModelName;
        state.lastModelTs = ev.ts || state.lastModelTs;
        state.lastModelEvent = ev.hookEventName || state.lastModelEvent;
      }

      if (ev.hookEventName === 'PreInvocation') {
        state.fullyIdle = false;
        if (!Number.isNaN(evMs)) {
          pendingByConv.set(cid, {
            startMs: evMs,
            startTs: ev.ts,
            modelName: cleanModelName || state.lastModel || null,
            firstToolMs: null,
            hadTools: false,
          });
        }
      } else if (ev.hookEventName === 'PostToolUse') {
        const pending = pendingByConv.get(cid);
        if (pending) {
          pending.hadTools = true;
          if (cleanModelName && cleanModelName.toLowerCase() !== 'unknown') {
            pending.modelName = cleanModelName;
          }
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
    latestGlobalModel,
  };
  hooksReadCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, limit, result });
  return result;
}

/**
 * Clear in-memory hooks read cache (for tests).
 */
export function clearHooksCache() {
  hooksReadCache.clear();
}
