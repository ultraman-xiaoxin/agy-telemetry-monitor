/**
 * Compliant read-only real-time model resolver for AGY telemetry & process monitoring.
 *
 * Strictly derives live model names from official AGY passive lifecycle hooks
 * (`${PLUGIN_DATA}/hooks_events.jsonl`) and local read-only transcripts
 * (`brain/<convId>/.system_generated/logs/transcript.jsonl`).
 * - Zero client modification
 * - Zero hardcoded model-name overrides
 * - Zero process command-line, environment, socket, or memory inspection
 */
import { findAppDataDirs, listTranscriptFiles, resolvePluginDataDir } from './paths.mjs';
import { readHookEvents } from './hooks-store.mjs';
import { hydrateTranscriptIndex, parseTranscriptFile } from './transcript-parser.mjs';
import { DEFAULT_CONFIG, matchModelSpec } from './pricing.mjs';

export const STALE_HOOK_MS = 10 * 60 * 1000;

export const LIVE_MODEL_PROVENANCE_NOTE =
  '实时模型名源自 AGY 官方被动 Hook 与本地只读 transcript.jsonl（零客户端修改、零进程命令行/内存读取）';

const SOURCE_LABELS = {
  'hook:PreInvocation': '被动 Hook (模型调用中)',
  'hook:PostToolUse': '被动 Hook (工具调用后)',
  'hook:PostInvocation': '被动 Hook (模型响应后)',
  'hook:SessionStart': '被动 Hook (会话启动)',
  'hook:Stop': '被动 Hook (轮次结束)',
  'hook:recent': '被动 Hook',
  'transcript:settings': '会话日志 (模型切换记录)',
  'transcript:turn': '会话日志 (最近调用)',
  none: '未检测到活跃模型',
};

/**
 * Format an internal provenance source key into a human-readable Chinese label.
 * @param {string | null | undefined} source
 * @returns {string}
 */
export function formatModelSourceLabel(source) {
  if (!source) return SOURCE_LABELS.none;
  return SOURCE_LABELS[source] || (source.startsWith('hook:') ? `被动 Hook (${source.slice(5)})` : source);
}

/**
 * Determine whether a conversation's passive hook state represents a live in-flight run.
 * @param {Record<string, any> | null | undefined} hookState
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isLiveHookState(hookState, nowMs = Date.now()) {
  if (!hookState || hookState.fullyIdle !== false) return false;
  const lastHookMs = hookState.lastTs ? Date.parse(hookState.lastTs) : NaN;
  if (!Number.isNaN(lastHookMs) && nowMs - lastHookMs > STALE_HOOK_MS) {
    return false;
  }
  return true;
}

function cleanModelValue(raw) {
  const s = String(raw || '').trim();
  if (!s || s.toLowerCase() === 'unknown' || s.toLowerCase() === 'none') return '';
  return s;
}

function parseTsMs(ts) {
  if (!ts) return 0;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Resolve the single most up-to-date real-time model for one conversation
 * by comparing timestamps and source priority across passive hooks and transcript records.
 * @param {Record<string, any> | null | undefined} parsed
 * @param {Record<string, any> | null | undefined} hookState
 * @param {typeof DEFAULT_CONFIG} [config]
 * @param {number} [nowMs]
 */
export function resolveConversationLiveModel(parsed, hookState, config = DEFAULT_CONFIG, nowMs = Date.now()) {
  const candidates = [];
  const pushCandidate = (model, ts, priority, source, displayName = null) => {
    const clean = cleanModelValue(model);
    if (!clean) return;
    candidates.push({
      model: clean,
      ts: ts || null,
      ms: parseTsMs(ts),
      priority,
      source,
      displayName: displayName ? String(displayName).trim() : null,
    });
  };

  const live = isLiveHookState(hookState, nowMs);
  if (live && hookState?.activeInvocation?.modelName) {
    pushCandidate(
      hookState.activeInvocation.modelName,
      hookState.lastModelTs || hookState.activeInvocation.startTs || hookState.lastTs,
      4,
      'hook:PreInvocation'
    );
  }
  if (hookState?.lastModel) {
    const evTag = hookState.lastModelEvent || hookState.lastEvent || 'recent';
    pushCandidate(
      hookState.lastModel,
      hookState.lastModelTs || hookState.lastTs,
      3,
      `hook:${evTag}`
    );
  }
  if (parsed?.latestSettingsModel) {
    pushCandidate(
      parsed.latestSettingsModel,
      parsed.latestSettingsModelAt,
      2,
      'transcript:settings',
      parsed.latestSettingsDisplayName || null
    );
  }
  if (parsed?.latestModel) {
    pushCandidate(
      parsed.latestModel,
      parsed.latestModelAt || parsed.lastTimestamp,
      1,
      'transcript:turn'
    );
  } else if (parsed?.turns?.length > 0) {
    for (let i = parsed.turns.length - 1; i >= 0; i -= 1) {
      const m = cleanModelValue(parsed.turns[i]?.model);
      if (m) {
        pushCandidate(m, parsed.turns[i].createdAt || parsed.lastTimestamp, 1, 'transcript:turn');
        break;
      }
    }
  }

  if (!candidates.length) {
    return {
      model: null,
      label: null,
      displayName: null,
      source: 'none',
      sourceLabel: formatModelSourceLabel('none'),
      updatedAt: null,
      ms: 0,
      isGenerating: live,
    };
  }

  candidates.sort((a, b) => b.ms - a.ms || b.priority - a.priority);
  const best = candidates[0];
  const spec = matchModelSpec(best.model, config);
  const label = best.source === 'transcript:settings' && best.displayName
    ? best.displayName
    : spec.label;

  return {
    model: best.model,
    label,
    displayName: best.displayName || parsed?.latestSettingsDisplayName || null,
    source: best.source,
    sourceLabel: formatModelSourceLabel(best.source),
    updatedAt: best.ts,
    ms: best.ms,
    isGenerating: live,
  };
}

/**
 * Resolve the current real-time runtime model summary across local AGY hooks and recent transcripts.
 * Fast & synchronous: uses mtime/size-cached hooks and parses only the newest transcripts when not pre-parsed.
 * @param {{
 *   dataDir?: string,
 *   appDataDirs?: string[],
 *   activeConversationId?: string,
 *   parsedById?: Map<string, any>,
 *   hooksData?: Record<string, any>,
 *   config?: typeof DEFAULT_CONFIG,
 *   nowMs?: number,
 *   maxTranscripts?: number,
 * }} [options]
 */
export function resolveRuntimeLiveModelSummary(options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const config = options.config || DEFAULT_CONFIG;
  const dataDir = resolvePluginDataDir(options.dataDir);
  const dirs = findAppDataDirs(options.appDataDirs);
  const hooksData = options.hooksData || readHookEvents(dataDir, 5000, dirs);

  let parsedById = options.parsedById;
  if (!(parsedById instanceof Map)) {
    parsedById = new Map();
    if (dirs.length > 0) {
      hydrateTranscriptIndex(dataDir);
      const files = listTranscriptFiles(dirs);
      const maxFiles = Math.max(1, Number(options.maxTranscripts) || 8);
      const picked = files.slice(0, maxFiles);
      const requestedId = String(options.activeConversationId || '').trim();
      if (requestedId && !picked.some((f) => f.conversationId === requestedId)) {
        const match = files.find((f) => f.conversationId === requestedId);
        if (match) picked.push(match);
      }
      for (const f of picked) {
        const parsed = parseTranscriptFile(f.transcriptPath, f.conversationId, {
          mtimeMs: f.mtimeMs,
          size: f.size,
          isFile: true,
        });
        if (parsed) parsedById.set(f.conversationId, parsed);
      }
    }
  }

  const allConvIds = new Set([
    ...parsedById.keys(),
    ...Object.keys(hooksData.byConversation || {}),
  ]);

  const inFlight = [];
  const observations = [];

  for (const cid of allConvIds) {
    const parsed = parsedById.get(cid) || null;
    const hState = hooksData.byConversation?.[cid] || null;
    const resolved = resolveConversationLiveModel(parsed, hState, config, nowMs);

    if (isLiveHookState(hState, nowMs)) {
      const activeInv = hState.activeInvocation || null;
      const modelRaw = cleanModelValue(activeInv?.modelName || hState.lastModel || resolved.model);
      const modelLabel = modelRaw
        ? (modelRaw === resolved.model ? resolved.label : matchModelSpec(modelRaw, config).label)
        : null;
      const startMs = activeInv?.startMs || parseTsMs(hState.lastTs);
      const updatedAt = hState.lastTs || activeInv?.startTs || resolved.updatedAt || null;
      inFlight.push({
        conversationId: cid,
        model: modelRaw || null,
        label: modelLabel,
        hookEventName: hState.lastEvent || 'PreInvocation',
        lastTool: hState.lastTool || null,
        startedAt: activeInv?.startTs || null,
        updatedAt,
        elapsedSec: startMs > 0 ? Math.max(0, Math.round(((nowMs - startMs) / 1000) * 10) / 10) : null,
        _ms: parseTsMs(updatedAt) || startMs || 0,
      });
    }

    if (resolved.model) {
      observations.push({
        conversationId: cid,
        model: resolved.model,
        label: resolved.label,
        displayName: resolved.displayName,
        source: resolved.source,
        sourceLabel: resolved.sourceLabel,
        updatedAt: resolved.updatedAt,
        ms: resolved.ms,
        isGenerating: resolved.isGenerating,
      });
    }
  }

  // Also include latestGlobalModel from hooks in case an event had no conversationId
  const globalHook = hooksData.latestGlobalModel;
  if (globalHook && cleanModelValue(globalHook.modelName)) {
    const model = cleanModelValue(globalHook.modelName);
    const source = `hook:${globalHook.hookEventName || 'recent'}`;
    observations.push({
      conversationId: globalHook.conversationId || null,
      model,
      label: matchModelSpec(model, config).label,
      displayName: null,
      source,
      sourceLabel: formatModelSourceLabel(source),
      updatedAt: globalHook.ts || null,
      ms: globalHook.ms || parseTsMs(globalHook.ts),
      isGenerating: Boolean(
        globalHook.conversationId && isLiveHookState(hooksData.byConversation?.[globalHook.conversationId], nowMs)
      ),
    });
  }

  inFlight.sort((a, b) => b._ms - a._ms);
  const cleanInFlight = inFlight.map(({ _ms, ...rest }) => rest);

  observations.sort((a, b) => {
    if (b.ms !== a.ms) return b.ms - a.ms;
    if (a.isGenerating !== b.isGenerating) return a.isGenerating ? -1 : 1;
    return 0;
  });

  const requestedId = String(options.activeConversationId || '').trim();
  let primary = null;
  if (requestedId) {
    primary = observations.find((o) => o.conversationId === requestedId) || null;
  }
  if (!primary && cleanInFlight.length > 0) {
    const firstActive = cleanInFlight.find((f) => Boolean(f.model));
    if (firstActive) {
      primary = observations.find((o) => o.conversationId === firstActive.conversationId) || {
        conversationId: firstActive.conversationId,
        model: firstActive.model,
        label: firstActive.label,
        displayName: null,
        source: `hook:${firstActive.hookEventName || 'PreInvocation'}`,
        sourceLabel: formatModelSourceLabel(`hook:${firstActive.hookEventName || 'PreInvocation'}`),
        updatedAt: firstActive.updatedAt,
        ms: parseTsMs(firstActive.updatedAt),
        isGenerating: true,
      };
    }
  }
  if (!primary && observations.length > 0) {
    primary = observations[0];
  }

  const inFlightModelSet = new Set(cleanInFlight.map((f) => f.model).filter(Boolean));
  const recentModels = [];
  const seenModels = new Set();
  for (const obs of observations) {
    if (!obs.model || seenModels.has(obs.model)) continue;
    seenModels.add(obs.model);
    recentModels.push({
      model: obs.model,
      label: obs.label,
      lastSeenAt: obs.updatedAt,
      source: obs.source,
      sourceLabel: obs.sourceLabel,
      active: inFlightModelSet.has(obs.model),
    });
    if (recentModels.length >= 6) break;
  }

  return {
    model: primary?.model || null,
    label: primary?.label || null,
    displayName: primary?.displayName || null,
    source: primary?.source || 'none',
    sourceLabel: formatModelSourceLabel(primary?.source || 'none'),
    updatedAt: primary?.updatedAt || null,
    conversationId: primary?.conversationId || null,
    isGenerating: cleanInFlight.length > 0,
    inFlight: cleanInFlight,
    recentModels,
    provenanceNote: LIVE_MODEL_PROVENANCE_NOTE,
  };
}

/**
 * Classify an allowlisted process strictly from its name and current plugin PID.
 * @param {string} name
 * @param {number} pid
 * @param {number} [selfPid]
 */
export function classifyProcessRole(name, pid, selfPid = process.pid) {
  if (pid && pid === selfPid) return 'plugin-self';
  const n = String(name || '');
  if (/^language_server/i.test(n)) return 'agy-runtime';
  if (/^antigravity/i.test(n)) return 'agy-client';
  if (/^mcp/i.test(n)) return 'mcp-server';
  return 'dev-runtime';
}

/**
 * Annotate allowlisted OS process entries with read-only AGY real-time model attribution.
 * Only AGY runtime/client processes (`language_server`, `Antigravity`) receive AGY model attribution;
 * unrelated dev processes (`node`, `python`, `git`) remain null to avoid false attribution.
 * @param {Array<Record<string, any>>} processes
 * @param {ReturnType<typeof resolveRuntimeLiveModelSummary> | null | undefined} liveModel
 * @param {number} [selfPid]
 */
export function attachLiveModelToProcesses(processes, liveModel, selfPid = process.pid) {
  if (!Array.isArray(processes)) return [];

  const activeEntries = [];
  const seenActive = new Set();
  if (liveModel) {
    for (const item of liveModel.inFlight || []) {
      if (!item?.model || seenActive.has(item.model)) continue;
      seenActive.add(item.model);
      activeEntries.push({ model: item.model, label: item.label || item.model });
    }
    if (activeEntries.length === 0 && liveModel.model) {
      activeEntries.push({ model: liveModel.model, label: liveModel.label || liveModel.model });
    }
  }

  const activeModels = activeEntries.map((e) => e.model);
  const activeModelLabels = activeEntries.map((e) => e.label);
  const primaryModel = liveModel?.model || activeModels[0] || null;
  const primaryLabel = liveModel?.label || activeModelLabels[0] || null;

  return processes.map((proc) => {
    const role = classifyProcessRole(proc.name, proc.pid, selfPid);
    const isAgyHost = role === 'agy-runtime' || role === 'agy-client';
    if (!isAgyHost || !primaryModel) {
      return {
        ...proc,
        role,
        activeModel: null,
        activeModelLabel: null,
        activeModels: [],
        activeModelLabels: [],
        modelSource: null,
        modelSourceLabel: null,
        modelUpdatedAt: null,
        isGenerating: false,
      };
    }

    return {
      ...proc,
      role,
      activeModel: primaryModel,
      activeModelLabel: primaryLabel,
      activeModels,
      activeModelLabels,
      modelSource: liveModel?.source || null,
      modelSourceLabel: liveModel?.sourceLabel || null,
      modelUpdatedAt: liveModel?.updatedAt || null,
      isGenerating: Boolean(liveModel?.isGenerating),
    };
  });
}
