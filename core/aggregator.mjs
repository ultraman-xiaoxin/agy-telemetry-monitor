/**
 * Telemetry aggregator (v2): combines parsed AGY transcripts, passive hook events,
 * optional ConversationService metadata, pricing/quota configs, and read-only
 * process telemetry into a unified dashboard snapshot without duplicating AGY
 * built-in context/task/subagent views.
 */
import { findAppDataDirs, listTranscriptFiles, resolvePluginDataDir } from './paths.mjs';
import { hydrateTranscriptIndex, parseTranscriptFile, schedulePersistTranscriptIndex } from './transcript-parser.mjs';
import { calculateTurnCost, loadConfig, matchModelSpec } from './pricing.mjs';
import { readHookEvents } from './hooks-store.mjs';
import { fetchConversationMetadata } from './conversation-enricher.mjs';
import { getProcessTelemetry } from './process-monitor.mjs';

const RANGE_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

function toLocalDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function quantizeLevel(value, maxVal) {
  if (!value || value <= 0 || !maxVal || maxVal <= 0) return 0;
  const ratio = value / maxVal;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

const STALE_HOOK_MS = 10 * 60 * 1000;

function isLiveHookState(hookState, nowMs) {
  if (!hookState || hookState.fullyIdle !== false) return false;
  const lastHookMs = hookState.lastTs ? Date.parse(hookState.lastTs) : NaN;
  if (!Number.isNaN(lastHookMs) && nowMs - lastHookMs > STALE_HOOK_MS) {
    return false;
  }
  return true;
}

function resolveLiveConversationModel(parsed, hookState, config) {
  const candidates = [];
  const pushCandidate = (model, ts, priority) => {
    const clean = String(model || '').trim();
    if (!clean || clean.toLowerCase() === 'unknown') return;
    const ms = ts ? Date.parse(ts) : 0;
    candidates.push({ model: clean, ms: Number.isNaN(ms) ? 0 : ms, priority });
  };

  if (hookState?.activeInvocation?.modelName) {
    pushCandidate(hookState.activeInvocation.modelName, hookState.activeInvocation.startTs || hookState.lastTs, 4);
  }
  if (hookState?.lastModel) {
    pushCandidate(hookState.lastModel, hookState.lastModelTs || hookState.lastTs, 3);
  }
  if (parsed?.latestSettingsModel) {
    pushCandidate(parsed.latestSettingsModel, parsed.latestSettingsModelAt, 2);
  }
  if (parsed?.latestModel) {
    pushCandidate(parsed.latestModel, parsed.latestModelAt || parsed.lastTimestamp, 1);
  } else if (parsed?.turns?.length > 0) {
    for (let i = parsed.turns.length - 1; i >= 0; i -= 1) {
      const m = parsed.turns[i]?.model;
      if (m && m !== 'unknown') {
        pushCandidate(m, parsed.turns[i].createdAt || parsed.lastTimestamp, 1);
        break;
      }
    }
  }

  if (!candidates.length) {
    return { model: null, label: null };
  }
  candidates.sort((a, b) => b.ms - a.ms || b.priority - a.priority);
  const best = candidates[0];
  const spec = matchModelSpec(best.model, config);
  return { model: best.model, label: spec.label };
}

function deriveStatus(parsed, hookState, remoteMeta, nowMs) {
  if (remoteMeta?.runState === 'RUN_STATE_RUNNING') return 'running';
  if (isLiveHookState(hookState, nowMs)) return 'running';
  const lastMs = parsed.lastTimestamp ? Date.parse(parsed.lastTimestamp) : parsed.mtimeMs;
  if (lastMs && nowMs - lastMs < 45_000) return 'active';
  return 'idle';
}

function computeCacheHitRatePct(cacheReadTokens, effectiveInputTokens) {
  if (!effectiveInputTokens || effectiveInputTokens <= 0) return null;
  return Math.round((Math.max(0, cacheReadTokens) / effectiveInputTokens) * 1000) / 10;
}

function deriveCacheStatus(hitRatePct, effectiveInputTokens) {
  if (!effectiveInputTokens || effectiveInputTokens <= 0 || hitRatePct === null) return 'none';
  if (hitRatePct >= 70) return 'high';
  if (hitRatePct >= 30) return 'medium';
  return 'low';
}

function summarizeTurns(turns, config) {
  let requests = 0;
  let inputTokens = 0;
  let freshInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheHitTurns = 0;
  let outputTokens = 0;
  let totalCostUsd = 0;
  let cacheSavedUsd = 0;
  let measuredOutputTokens = 0;
  let measuredDurationMs = 0;
  let measuredCount = 0;
  let peakTokensPerSec = null;
  let currentTokensPerSec = null;

  for (const t of turns) {
    requests += 1;
    inputTokens += t.effectiveInputTokens;
    freshInputTokens += t.inputTokens;
    cacheReadTokens += t.cacheReadTokens;
    if (t.cacheReadTokens > 0) cacheHitTurns += 1;
    outputTokens += t.outputTokens;
    const costObj = t.cost || calculateTurnCost(t, config);
    totalCostUsd += costObj.totalCost;
    cacheSavedUsd += costObj.cacheSavedUsd || 0;
    if (t.outputTokens > 0 && Number.isFinite(t.durationMs) && t.durationMs >= 200 && Number.isFinite(t.tokensPerSec) && t.tokensPerSec > 0) {
      measuredCount += 1;
      measuredOutputTokens += t.outputTokens;
      measuredDurationMs += t.durationMs;
      currentTokensPerSec = t.tokensPerSec;
      peakTokensPerSec = peakTokensPerSec === null ? t.tokensPerSec : Math.max(peakTokensPerSec, t.tokensPerSec);
    }
  }

  const totalTokens = inputTokens + outputTokens;
  const cacheHitRatePct = computeCacheHitRatePct(cacheReadTokens, inputTokens);
  const avgTokensPerSec = measuredDurationMs > 0
    ? Math.round((measuredOutputTokens / (measuredDurationMs / 1000)) * 10) / 10
    : null;

  return {
    requests,
    inputTokens,
    freshInputTokens,
    cacheReadTokens,
    cacheHitTurns,
    cacheHitRatePct,
    outputTokens,
    totalTokens,
    totalCostUsd,
    cacheSavedUsd,
    measuredCount,
    measuredOutputTokens,
    measuredDurationMs,
    avgTokensPerSec,
    peakTokensPerSec,
    currentTokensPerSec,
  };
}

function enrichTurnsWithHooks(parsed, hookState, config) {
  const invocations = Array.isArray(hookState?.invocations) ? hookState.invocations : [];
  const usedIdx = new Set();

  return parsed.turns.map((t) => {
    const tMs = (typeof t.tMs === 'number' && t.tMs > 0)
      ? t.tMs
      : (t.createdAt ? Date.parse(t.createdAt) : parsed.mtimeMs);
    let durationMs = t.durationMs ?? null;
    let durationSource = t.durationSource ?? null;
    let tokensPerSec = t.tokensPerSec ?? null;

    if (!durationMs && t.createdAt && !Number.isNaN(tMs) && invocations.length > 0) {
      let bestIdx = -1;
      let bestDiff = Infinity;
      for (const preferNoTools of [true, false]) {
        for (let i = 0; i < invocations.length; i += 1) {
          if (usedIdx.has(i)) continue;
          const inv = invocations[i];
          if (preferNoTools && inv.hadTools) continue;
          if (inv.durationMs < 200 || inv.durationMs > 600_000) continue;
          const diff = Math.abs(inv.startMs - tMs);
          if (diff <= 4000 && diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
          }
        }
        if (bestIdx !== -1) break;
      }

      if (bestIdx !== -1) {
        usedIdx.add(bestIdx);
        durationMs = invocations[bestIdx].durationMs;
        durationSource = 'hook';
        tokensPerSec = t.outputTokens > 0
          ? Math.round((t.outputTokens / (durationMs / 1000)) * 10) / 10
          : null;
      }
    }

    const cost = calculateTurnCost(t, config);
    const cacheHitRatePct = t.cacheHitRatePct !== undefined
      ? t.cacheHitRatePct
      : computeCacheHitRatePct(t.cacheReadTokens, t.effectiveInputTokens);
    return {
      ...t,
      tMs: Number.isNaN(tMs) ? 0 : (tMs || 0),
      cacheHitRatePct,
      durationMs,
      durationSource,
      tokensPerSec,
      cost,
    };
  });
}

function statusPriority(status) {
  if (status === 'running') return 2;
  if (status === 'active') return 1;
  return 0;
}

/**
 * Build complete v2 telemetry snapshot synchronously using pre-fetched optional
 * enricher metadata and process telemetry.
 * @param {{
 *   appDataDirs?: string[],
 *   dataDir?: string,
 *   activeConversationId?: string,
 *   scope?: 'current' | 'all',
 *   range?: 'session' | '24h' | '7d' | '30d' | 'all',
 *   enricher?: { available: boolean, byId: Record<string, any> },
 *   processes?: Record<string, any> | null,
 *   now?: Date,
 * }} options
 */
export function buildTelemetrySnapshotSync(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const appDataDirs = findAppDataDirs(options.appDataDirs);
  const dataDir = resolvePluginDataDir(options.dataDir);
  const config = loadConfig(dataDir);
  const hooksData = readHookEvents(dataDir);

  const enricher = options.enricher || { available: false, byId: {} };
  const processes = options.processes ?? null;

  hydrateTranscriptIndex(dataDir);
  const files = listTranscriptFiles(appDataDirs);
  const parsedById = new Map();
  const fileById = new Map();
  const activePaths = new Set();

  for (const f of files) {
    activePaths.add(f.transcriptPath);
    const parsed = parseTranscriptFile(f.transcriptPath, f.conversationId, {
      mtimeMs: f.mtimeMs,
      size: f.size,
      isFile: true,
    });
    if (!parsed) continue;
    parsedById.set(f.conversationId, parsed);
    fileById.set(f.conversationId, f);
  }
  schedulePersistTranscriptIndex(dataDir, activePaths);

  // Build parent-child session relationships across ConversationService, spawnedChildren, and SYSTEM_MESSAGE
  const parentOf = new Map();
  const childMetaById = new Map();

  const createsCycle = (childId, parentId) => {
    let cur = parentId;
    const seen = new Set([childId]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = parentOf.get(cur);
    }
    return false;
  };

  for (const [cid, parsed] of parsedById.entries()) {
    for (const child of parsed.spawnedChildren || []) {
      if (!child?.conversationId || child.conversationId === cid) continue;
      if (!childMetaById.has(child.conversationId)) {
        childMetaById.set(child.conversationId, {
          role: child.role || '',
          typeName: child.typeName || '',
        });
      }
      if (!parentOf.has(child.conversationId) && parsedById.has(cid) && !createsCycle(child.conversationId, cid)) {
        parentOf.set(child.conversationId, cid);
      }
    }
  }

  for (const [cid, parsed] of parsedById.entries()) {
    const remoteParent = enricher.byId?.[cid]?.parentConversationId;
    if (remoteParent && remoteParent !== cid && parsedById.has(remoteParent) && !createsCycle(cid, remoteParent)) {
      parentOf.set(cid, remoteParent);
      continue;
    }
    if (
      !parentOf.has(cid) &&
      parsed.userInputs === 0 &&
      parsed.inferredParentId &&
      parsed.inferredParentId !== cid &&
      parsedById.has(parsed.inferredParentId) &&
      !createsCycle(cid, parsed.inferredParentId)
    ) {
      parentOf.set(cid, parsed.inferredParentId);
    }
  }

  const rootOf = new Map();
  const depthOf = new Map();
  const descendantsByRoot = new Map();

  for (const cid of parsedById.keys()) {
    let cur = cid;
    let depth = 0;
    const visited = new Set([cid]);
    while (parentOf.has(cur)) {
      const next = parentOf.get(cur);
      if (!next || visited.has(next) || !parsedById.has(next)) break;
      visited.add(next);
      cur = next;
      depth += 1;
    }
    rootOf.set(cid, cur);
    depthOf.set(cid, depth);
    if (depth > 0) {
      if (!descendantsByRoot.has(cur)) descendantsByRoot.set(cur, []);
      descendantsByRoot.get(cur).push({
        id: cid,
        parentId: parentOf.get(cid) || cur,
        depth,
      });
    }
  }

  const requestedId = options.activeConversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  const activeConversationId = (requestedId && parsedById.has(requestedId))
    ? (rootOf.get(requestedId) || requestedId)
    : '';

  const scope = options.scope === 'all' ? 'all' : 'current';
  const range = ['session', '24h', '7d', '30d', 'all'].includes(options.range)
    ? options.range
    : 'session';

  const enrichedTurnsById = new Map();
  const ownSummaryById = new Map();
  const titleById = new Map();
  const statusById = new Map();
  const updatedAtById = new Map();
  const updatedMsById = new Map();
  const latestModelById = new Map();

  for (const f of files) {
    const cid = f.conversationId;
    const p = parsedById.get(cid);
    if (!p) continue;
    const hookState = hooksData.byConversation[cid] || null;
    const remoteMeta = enricher.byId?.[cid] || null;
    const childMeta = childMetaById.get(cid) || null;
    const isSub = (depthOf.get(cid) || 0) > 0;
    const title = remoteMeta?.title ||
      p.firstPrompt ||
      (isSub && childMeta?.role ? `子代理 · ${childMeta.role}` : '') ||
      `会话 ${cid.slice(0, 8)}`;

    const turns = enrichTurnsWithHooks(p, hookState, config);
    const ownSummary = summarizeTurns(turns, config);
    const updatedIso = p.lastTimestamp || new Date(f.mtimeMs).toISOString();
    const updatedMs = Date.parse(updatedIso) || f.mtimeMs || 0;

    enrichedTurnsById.set(cid, turns);
    ownSummaryById.set(cid, ownSummary);
    titleById.set(cid, title);
    statusById.set(cid, deriveStatus(p, hookState, remoteMeta, nowMs));
    updatedAtById.set(cid, updatedIso);
    updatedMsById.set(cid, updatedMs);
    latestModelById.set(cid, resolveLiveConversationModel(p, hookState, config));
  }

  const conversations = [];
  for (const cid of parsedById.keys()) {
    if ((depthOf.get(cid) || 0) !== 0) continue;

    const own = ownSummaryById.get(cid);
    const descList = descendantsByRoot.get(cid) || [];
    let totalRequests = own.requests;
    let totalInput = own.inputTokens;
    let totalFreshInput = own.freshInputTokens;
    let totalCacheRead = own.cacheReadTokens;
    let totalOutput = own.outputTokens;
    let totalCostUsd = own.totalCostUsd;
    let totalCacheSavedUsd = own.cacheSavedUsd;
    let totalMeasuredOut = own.measuredOutputTokens;
    let totalMeasuredMs = own.measuredDurationMs;
    let childrenTokens = 0;
    let childrenCostUsd = 0;
    let maxUpdatedMs = updatedMsById.get(cid) || 0;
    let maxUpdatedAt = updatedAtById.get(cid) || new Date(0).toISOString();
    let combinedStatus = statusById.get(cid) || 'idle';

    const childRows = descList.map((desc) => {
      const cOwn = ownSummaryById.get(desc.id);
      const cMeta = childMetaById.get(desc.id) || { role: '', typeName: '' };
      const cStatus = statusById.get(desc.id) || 'idle';
      const cUpdatedAt = updatedAtById.get(desc.id) || maxUpdatedAt;
      const cUpdatedMs = updatedMsById.get(desc.id) || 0;

      totalRequests += cOwn.requests;
      totalInput += cOwn.inputTokens;
      totalFreshInput += cOwn.freshInputTokens;
      totalCacheRead += cOwn.cacheReadTokens;
      totalOutput += cOwn.outputTokens;
      totalCostUsd += cOwn.totalCostUsd;
      totalCacheSavedUsd += cOwn.cacheSavedUsd;
      totalMeasuredOut += cOwn.measuredOutputTokens;
      totalMeasuredMs += cOwn.measuredDurationMs;
      childrenTokens += cOwn.totalTokens;
      childrenCostUsd += cOwn.totalCostUsd;

      if (cUpdatedMs > maxUpdatedMs) {
        maxUpdatedMs = cUpdatedMs;
        maxUpdatedAt = cUpdatedAt;
      }
      if (statusPriority(cStatus) > statusPriority(combinedStatus)) {
        combinedStatus = cStatus;
      }

      return {
        id: desc.id,
        parentId: desc.parentId,
        depth: desc.depth,
        title: titleById.get(desc.id) || `子会话 ${desc.id.slice(0, 8)}`,
        role: cMeta.role,
        typeName: cMeta.typeName,
        updatedAt: cUpdatedAt,
        status: cStatus,
        requestCount: cOwn.requests,
        inputTokens: cOwn.inputTokens,
        freshInputTokens: cOwn.freshInputTokens,
        cacheReadTokens: cOwn.cacheReadTokens,
        cacheHitRatePct: cOwn.cacheHitRatePct,
        outputTokens: cOwn.outputTokens,
        totalTokens: cOwn.totalTokens,
        totalCostUsd: cOwn.totalCostUsd,
        cacheSavedUsd: cOwn.cacheSavedUsd,
        avgTokensPerSec: cOwn.avgTokensPerSec,
        sharePct: 0,
      };
    });

    const totalTokens = totalInput + totalOutput;
    for (const ch of childRows) {
      ch.sharePct = totalTokens > 0 ? Math.round((ch.totalTokens / totalTokens) * 1000) / 10 : 0;
    }
    childRows.sort((a, b) => b.totalTokens - a.totalTokens || (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));

    const avgTokensPerSec = totalMeasuredMs > 0
      ? Math.round((totalMeasuredOut / (totalMeasuredMs / 1000)) * 10) / 10
      : null;

    const convLatestModel = latestModelById.get(cid) || { model: null, label: null };

    conversations.push({
      id: cid,
      title: titleById.get(cid) || `会话 ${cid.slice(0, 8)}`,
      latestModel: convLatestModel.model,
      latestModelLabel: convLatestModel.label,
      updatedAt: maxUpdatedAt,
      _updatedMs: maxUpdatedMs,
      requestCount: totalRequests,
      inputTokens: totalInput,
      freshInputTokens: totalFreshInput,
      cacheReadTokens: totalCacheRead,
      cacheHitRatePct: computeCacheHitRatePct(totalCacheRead, totalInput),
      outputTokens: totalOutput,
      totalTokens,
      totalCostUsd,
      cacheSavedUsd: totalCacheSavedUsd,
      status: combinedStatus,
      avgTokensPerSec,
      own: {
        requestCount: own.requests,
        inputTokens: own.inputTokens,
        freshInputTokens: own.freshInputTokens,
        cacheReadTokens: own.cacheReadTokens,
        cacheHitRatePct: own.cacheHitRatePct,
        outputTokens: own.outputTokens,
        totalTokens: own.totalTokens,
        totalCostUsd: own.totalCostUsd,
        cacheSavedUsd: own.cacheSavedUsd,
        avgTokensPerSec: own.avgTokensPerSec,
      },
      childCount: childRows.length,
      childrenTokens,
      childrenCostUsd,
      children: childRows,
    });
  }

  conversations.sort((a, b) => b._updatedMs - a._updatedMs);
  for (const c of conversations) delete c._updatedMs;

  const resolvedActiveId = activeConversationId || conversations[0]?.id || '';

  const scopedIds = new Set();
  if (scope === 'all') {
    for (const id of parsedById.keys()) scopedIds.add(id);
  } else if (resolvedActiveId) {
    scopedIds.add(resolvedActiveId);
    for (const desc of descendantsByRoot.get(resolvedActiveId) || []) {
      scopedIds.add(desc.id);
    }
  }

  const cutoffMs = RANGE_MS[range] ? nowMs - RANGE_MS[range] : null;
  const scopedTurns = [];
  for (const id of scopedIds) {
    const turns = enrichedTurnsById.get(id) || [];
    const rootId = rootOf.get(id) || id;
    const isSub = id !== rootId;
    const meta = childMetaById.get(id) || null;
    for (const t of turns) {
      if (cutoffMs !== null && t.tMs && t.tMs < cutoffMs) continue;
      scopedTurns.push({
        conversationId: id,
        conversationTitle: titleById.get(id) || id.slice(0, 8),
        rootConversationId: rootId,
        parentConversationId: parentOf.get(id) || null,
        isSubSession: isSub,
        agentRole: meta?.role || '',
        ...t,
      });
    }
  }
  scopedTurns.sort((a, b) => a.tMs - b.tMs || a.stepIndex - b.stepIndex);

  let reqCount = 0;
  let sumInput = 0;
  let sumFreshInput = 0;
  let sumCacheRead = 0;
  let cacheHitTurns = 0;
  let sumOutput = 0;
  let sumCostUsd = 0;
  let sumCacheSavedUsd = 0;
  let recentCallCount = 0;
  const fiveMinAgo = nowMs - 5 * 60 * 1000;
  const modelMap = new Map();

  for (const item of scopedTurns) {
    reqCount += 1;
    sumInput += item.effectiveInputTokens;
    sumFreshInput += item.inputTokens;
    sumCacheRead += item.cacheReadTokens;
    if (item.cacheReadTokens > 0) cacheHitTurns += 1;
    sumOutput += item.outputTokens;
    sumCostUsd += item.cost.totalCost;
    sumCacheSavedUsd += item.cost.cacheSavedUsd || 0;
    if (item.tMs >= fiveMinAgo) recentCallCount += 1;

    const mKey = item.model || 'unknown';
    if (!modelMap.has(mKey)) {
      modelMap.set(mKey, {
        model: mKey,
        label: item.cost.modelSpec.label,
        unitPricing: {
          key: item.cost.modelSpec.key,
          inputPer1M: item.cost.modelSpec.inputPer1M,
          cacheReadPer1M: item.cost.modelSpec.cacheReadPer1M,
          outputPer1M: item.cost.modelSpec.outputPer1M,
          source: item.cost.modelSpec.source || '官方 API 公开定价',
        },
        requests: 0,
        inputTokens: 0,
        freshInputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        cacheSavedUsd: 0,
      });
    }
    const m = modelMap.get(mKey);
    m.requests += 1;
    m.inputTokens += item.effectiveInputTokens;
    m.freshInputTokens += item.inputTokens;
    m.cacheReadTokens += item.cacheReadTokens;
    m.outputTokens += item.outputTokens;
    m.totalTokens += item.totalTokens;
    m.costUsd += item.cost.totalCost;
    m.cacheSavedUsd += item.cost.cacheSavedUsd || 0;
  }

  const totalTokens = sumInput + sumOutput;
  const avgTokensPerCall = reqCount > 0 ? Math.round(totalTokens / reqCount) : 0;
  const avgCostPerCallUsd = reqCount > 0 ? sumCostUsd / reqCount : 0;
  const cacheHitRatePct = computeCacheHitRatePct(sumCacheRead, sumInput);
  const turnHitRatioPct = reqCount > 0 ? Math.round((cacheHitTurns / reqCount) * 1000) / 10 : null;
  const cacheSummary = {
    cacheReadTokens: sumCacheRead,
    freshInputTokens: sumFreshInput,
    effectiveInputTokens: sumInput,
    cacheHitRatePct,
    hitTurns: cacheHitTurns,
    totalTurns: reqCount,
    turnHitRatioPct,
    cacheSavedUsd: sumCacheSavedUsd,
    status: deriveCacheStatus(cacheHitRatePct, sumInput),
  };

  const models = [...modelMap.values()]
    .map((m) => ({
      ...m,
      cacheHitRatePct: computeCacheHitRatePct(m.cacheReadTokens, m.inputTokens),
      sharePct: totalTokens > 0 ? (m.totalTokens / totalTokens) * 100 : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  // Build daily trend chart data (14d default, 30d when range is 30d/all)
  const trendDays = (range === '30d' || range === 'all') ? 30 : 14;
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const trendBuckets = new Map();
  const dailyTrend = [];
  for (let i = trendDays - 1; i >= 0; i -= 1) {
    const d = new Date(todayMidnight.getTime() - i * 86_400_000);
    const key = toLocalDateKey(d);
    const row = {
      date: key,
      requests: 0,
      inputTokens: 0,
      freshInputTokens: 0,
      cacheReadTokens: 0,
      cacheHitRatePct: null,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      cacheSavedUsd: 0,
    };
    trendBuckets.set(key, row);
    dailyTrend.push(row);
  }
  for (const item of scopedTurns) {
    if (!item.tMs) continue;
    const key = toLocalDateKey(new Date(item.tMs));
    const bucket = trendBuckets.get(key);
    if (bucket) {
      bucket.requests += 1;
      bucket.inputTokens += item.effectiveInputTokens;
      bucket.freshInputTokens += item.inputTokens;
      bucket.cacheReadTokens += item.cacheReadTokens;
      bucket.outputTokens += item.outputTokens;
      bucket.totalTokens += item.totalTokens;
      bucket.costUsd += item.cost.totalCost;
      bucket.cacheSavedUsd += item.cost.cacheSavedUsd || 0;
    }
  }
  for (const row of dailyTrend) {
    row.cacheHitRatePct = computeCacheHitRatePct(row.cacheReadTokens, row.inputTokens);
  }

  // Live AI call stream (newest first, up to 100) + live in-flight sessions from passive hooks
  const inFlight = [];
  for (const [cid, hState] of Object.entries(hooksData.byConversation)) {
    if (isLiveHookState(hState, nowMs)) {
      const rootId = rootOf.get(cid) || cid;
      const activeInv = hState.activeInvocation || null;
      const elapsedSec = activeInv
        ? Math.max(0, Math.round(((nowMs - activeInv.startMs) / 1000) * 10) / 10)
        : null;
      const liveModelRaw = activeInv?.modelName || hState.lastModel || latestModelById.get(cid)?.model || null;
      const liveModelLabel = liveModelRaw ? matchModelSpec(liveModelRaw, config).label : null;
      inFlight.push({
        conversationId: cid,
        conversationTitle: titleById.get(cid) || `会话 ${cid.slice(0, 8)}`,
        rootConversationId: rootId,
        isSubSession: cid !== rootId,
        agentRole: childMetaById.get(cid)?.role || '',
        model: liveModelRaw,
        modelLabel: liveModelLabel,
        hookEventName: hState.lastEvent,
        lastTool: hState.lastTool,
        ts: hState.lastTs,
        startedAt: activeInv?.startTs || null,
        elapsedSec,
      });
    }
  }

  const callStream = [...scopedTurns]
    .reverse()
    .slice(0, 100)
    .map((item) => ({
      id: `${item.conversationId}:${item.stepIndex}`,
      conversationId: item.conversationId,
      conversationTitle: item.conversationTitle,
      rootConversationId: item.rootConversationId,
      parentConversationId: item.parentConversationId,
      isSubSession: item.isSubSession,
      agentRole: item.agentRole,
      stepIndex: item.stepIndex,
      createdAt: item.createdAt,
      model: item.model,
      modelLabel: item.cost.modelSpec.label,
      inputTokens: item.effectiveInputTokens,
      freshInputTokens: item.inputTokens,
      cacheReadTokens: item.cacheReadTokens,
      cacheHitRatePct: item.cacheHitRatePct,
      outputTokens: item.outputTokens,
      totalTokens: item.totalTokens,
      costUsd: item.cost.totalCost,
      cacheSavedUsd: item.cost.cacheSavedUsd || 0,
      durationMs: item.durationMs ?? null,
      tokensPerSec: item.tokensPerSec ?? null,
      tools: item.toolCalls,
      status: 'done',
    }));

  // Throughput (real-time & session-end average token/s)
  const measuredTurnsList = scopedTurns.filter(
    (item) => item.outputTokens > 0 && Number.isFinite(item.durationMs) && item.durationMs >= 200 && Number.isFinite(item.tokensPerSec) && item.tokensPerSec > 0
  );
  const totalOutputTokensMeasured = measuredTurnsList.reduce((acc, item) => acc + item.outputTokens, 0);
  const totalDurationMsMeasured = measuredTurnsList.reduce((acc, item) => acc + item.durationMs, 0);
  const totalDurationSecMeasured = Math.round((totalDurationMsMeasured / 1000) * 10) / 10;
  const sessionAvgTokensPerSec = totalDurationMsMeasured > 0
    ? Math.round((totalOutputTokensMeasured / (totalDurationMsMeasured / 1000)) * 10) / 10
    : null;
  const peakTokensPerSec = measuredTurnsList.length > 0
    ? measuredTurnsList.reduce((mx, item) => Math.max(mx, item.tokensPerSec), 0)
    : null;
  const currentTokensPerSec = measuredTurnsList.length > 0
    ? measuredTurnsList[measuredTurnsList.length - 1].tokensPerSec
    : null;

  const recentMeasured = measuredTurnsList.filter((item) => item.tMs >= fiveMinAgo);
  const recentWindow = recentMeasured.length > 0 ? recentMeasured : measuredTurnsList.slice(-5);
  const recentOut = recentWindow.reduce((acc, item) => acc + item.outputTokens, 0);
  const recentMs = recentWindow.reduce((acc, item) => acc + item.durationMs, 0);
  const recentTokensPerSec = recentMs > 0
    ? Math.round((recentOut / (recentMs / 1000)) * 10) / 10
    : null;

  let latestActiveInv = null;
  for (const cid of scopedIds) {
    const hState = hooksData.byConversation[cid];
    if (!isLiveHookState(hState, nowMs)) continue;
    const act = hState?.activeInvocation;
    if (act && (!latestActiveInv || act.startMs > latestActiveInv.startMs)) {
      latestActiveInv = act;
    }
  }
  const isGenerating = Boolean(latestActiveInv);
  const liveStartedAt = latestActiveInv?.startTs || null;
  const liveElapsedSec = latestActiveInv
    ? Math.max(0, Math.round(((nowMs - latestActiveInv.startMs) / 1000) * 10) / 10)
    : null;

  const activeConvObj = conversations.find((c) => c.id === resolvedActiveId) || null;
  const activeHook = resolvedActiveId ? hooksData.byConversation[resolvedActiveId] : null;
  const sessionEnded = !isGenerating && Boolean(activeConvObj && activeConvObj.status === 'idle') && (measuredTurnsList.length > 0 || reqCount > 0);
  const throughput = {
    measuredTurns: measuredTurnsList.length,
    totalOutputTokensMeasured,
    totalDurationSecMeasured,
    currentTokensPerSec,
    recentTokensPerSec,
    sessionAvgTokensPerSec,
    peakTokensPerSec,
    isGenerating,
    liveStartedAt,
    liveElapsedSec,
    sessionEnded,
    lastStopAt: activeHook?.lastStopTs || activeConvObj?.updatedAt || null,
    lastTerminationReason: activeHook?.lastTerminationReason || null,
  };

  // Build range-aware activeSession breakdown for focused main session + descendants
  let activeSession = null;
  if (resolvedActiveId && parsedById.has(resolvedActiveId)) {
    const filterByRange = (turns) => (cutoffMs === null
      ? turns
      : turns.filter((t) => !t.tMs || t.tMs >= cutoffMs));

    const ownRangeTurns = filterByRange(enrichedTurnsById.get(resolvedActiveId) || []);
    const ownSum = summarizeTurns(ownRangeTurns, config);
    const activeDesc = descendantsByRoot.get(resolvedActiveId) || [];

    let chReq = 0;
    let chIn = 0;
    let chFreshIn = 0;
    let chCacheRead = 0;
    let chOut = 0;
    let chCost = 0;
    let chSaved = 0;
    const chRows = activeDesc.map((desc) => {
      const dTurns = filterByRange(enrichedTurnsById.get(desc.id) || []);
      const dSum = summarizeTurns(dTurns, config);
      const cMeta = childMetaById.get(desc.id) || { role: '', typeName: '' };
      chReq += dSum.requests;
      chIn += dSum.inputTokens;
      chFreshIn += dSum.freshInputTokens;
      chCacheRead += dSum.cacheReadTokens;
      chOut += dSum.outputTokens;
      chCost += dSum.totalCostUsd;
      chSaved += dSum.cacheSavedUsd;
      return {
        id: desc.id,
        parentId: desc.parentId,
        depth: desc.depth,
        title: titleById.get(desc.id) || `子会话 ${desc.id.slice(0, 8)}`,
        role: cMeta.role,
        typeName: cMeta.typeName,
        status: statusById.get(desc.id) || 'idle',
        updatedAt: updatedAtById.get(desc.id) || null,
        requests: dSum.requests,
        inputTokens: dSum.inputTokens,
        freshInputTokens: dSum.freshInputTokens,
        cacheReadTokens: dSum.cacheReadTokens,
        cacheHitRatePct: dSum.cacheHitRatePct,
        outputTokens: dSum.outputTokens,
        totalTokens: dSum.totalTokens,
        costUsd: dSum.totalCostUsd,
        cacheSavedUsd: dSum.cacheSavedUsd,
        avgTokensPerSec: dSum.avgTokensPerSec,
        sharePct: 0,
      };
    });

    const chTok = chIn + chOut;
    const totReq = ownSum.requests + chReq;
    const totIn = ownSum.inputTokens + chIn;
    const totFreshIn = ownSum.freshInputTokens + chFreshIn;
    const totCacheRead = ownSum.cacheReadTokens + chCacheRead;
    const totOut = ownSum.outputTokens + chOut;
    const totTok = totIn + totOut;
    const totCost = ownSum.totalCostUsd + chCost;
    const totSaved = ownSum.cacheSavedUsd + chSaved;

    for (const ch of chRows) {
      ch.sharePct = totTok > 0 ? Math.round((ch.totalTokens / totTok) * 1000) / 10 : 0;
    }
    chRows.sort((a, b) => b.totalTokens - a.totalTokens || (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));

    activeSession = {
      id: resolvedActiveId,
      title: activeConvObj?.title || titleById.get(resolvedActiveId) || `会话 ${resolvedActiveId.slice(0, 8)}`,
      latestModel: activeConvObj?.latestModel || latestModelById.get(resolvedActiveId)?.model || null,
      latestModelLabel: activeConvObj?.latestModelLabel || latestModelById.get(resolvedActiveId)?.label || null,
      status: activeConvObj?.status || statusById.get(resolvedActiveId) || 'idle',
      sessionEnded,
      own: {
        requests: ownSum.requests,
        inputTokens: ownSum.inputTokens,
        freshInputTokens: ownSum.freshInputTokens,
        cacheReadTokens: ownSum.cacheReadTokens,
        cacheHitRatePct: ownSum.cacheHitRatePct,
        outputTokens: ownSum.outputTokens,
        totalTokens: ownSum.totalTokens,
        costUsd: ownSum.totalCostUsd,
        cacheSavedUsd: ownSum.cacheSavedUsd,
        avgTokensPerSec: ownSum.avgTokensPerSec,
        sharePct: totTok > 0 ? Math.round((ownSum.totalTokens / totTok) * 1000) / 10 : 100,
      },
      childrenTotal: {
        count: chRows.length,
        requests: chReq,
        inputTokens: chIn,
        freshInputTokens: chFreshIn,
        cacheReadTokens: chCacheRead,
        cacheHitRatePct: computeCacheHitRatePct(chCacheRead, chIn),
        outputTokens: chOut,
        totalTokens: chTok,
        costUsd: chCost,
        cacheSavedUsd: chSaved,
        sharePct: totTok > 0 ? Math.round((chTok / totTok) * 1000) / 10 : 0,
      },
      total: {
        requests: totReq,
        inputTokens: totIn,
        freshInputTokens: totFreshIn,
        cacheReadTokens: totCacheRead,
        cacheHitRatePct: computeCacheHitRatePct(totCacheRead, totIn),
        outputTokens: totOut,
        totalTokens: totTok,
        costUsd: totCost,
        cacheSavedUsd: totSaved,
      },
      children: chRows,
    };
  }

  // Global quota windows + 84-day & 7x24 heatmaps (across all discovered local transcripts)
  const fiveHourCutoff = nowMs - 5 * 60 * 60 * 1000;
  const todayKey = toLocalDateKey(now);
  const monthPrefix = todayKey.slice(0, 7);

  let fiveHourRequests = 0;
  let dailyRequests = 0;
  let dailyTokens = 0;
  let monthlyRequests = 0;
  let monthlyCostUsd = 0;

  const dailyBuckets = new Map();
  const dailyList = [];
  for (let i = 83; i >= 0; i -= 1) {
    const d = new Date(todayMidnight.getTime() - i * 86_400_000);
    const key = toLocalDateKey(d);
    const bucket = {
      date: key,
      weekday: d.getDay(),
      requests: 0,
      tokens: 0,
      costUsd: 0,
      level: 0,
    };
    dailyBuckets.set(key, bucket);
    dailyList.push(bucket);
  }

  const hourlyMatrix = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({
      requests: 0,
      tokens: 0,
      costUsd: 0,
      level: 0,
    }))
  );

  const rateLimitEvents = [...hooksData.quotaEvents];

  for (const [cid, p] of parsedById.entries()) {
    rateLimitEvents.push(...p.quotaEvents);
    const enrichedTurns = enrichedTurnsById.get(cid) || [];
    for (const t of enrichedTurns) {
      const tMs = t.tMs;
      if (!tMs) continue;
      const d = new Date(tMs);
      const dateKey = toLocalDateKey(d);
      const costUsd = t.cost ? t.cost.totalCost : calculateTurnCost(t, config).totalCost;

      if (tMs >= fiveHourCutoff) fiveHourRequests += 1;
      if (dateKey === todayKey) {
        dailyRequests += 1;
        dailyTokens += t.totalTokens;
      }
      if (dateKey.startsWith(monthPrefix)) {
        monthlyRequests += 1;
        monthlyCostUsd += costUsd;
      }

      if (cutoffMs === null || tMs >= cutoffMs) {
        const cell = hourlyMatrix[d.getDay()][d.getHours()];
        cell.requests += 1;
        cell.tokens += t.totalTokens;
        cell.costUsd += costUsd;
      }

      const dayBucket = dailyBuckets.get(dateKey);
      if (dayBucket) {
        dayBucket.requests += 1;
        dayBucket.tokens += t.totalTokens;
        dayBucket.costUsd += costUsd;
      }
    }
  }

  let maxDailyReq = 0;
  let activeDays = 0;
  let total84Req = 0;
  let peakDay = null;
  for (const b of dailyList) {
    if (b.requests > 0) activeDays += 1;
    total84Req += b.requests;
    if (b.requests > maxDailyReq) {
      maxDailyReq = b.requests;
      peakDay = { date: b.date, requests: b.requests, tokens: b.tokens };
    }
  }
  for (const b of dailyList) {
    b.level = quantizeLevel(b.requests, maxDailyReq);
  }

  let currentStreakDays = 0;
  for (let i = dailyList.length - 1; i >= 0; i -= 1) {
    if (dailyList[i].requests > 0) currentStreakDays += 1;
    else if (i < dailyList.length - 1) break;
  }

  const hourTotals = Array.from({ length: 24 }, () => 0);
  let maxHourReq = 0;
  for (const row of hourlyMatrix) {
    for (let h = 0; h < 24; h += 1) {
      const cell = row[h];
      hourTotals[h] += cell.requests;
      if (cell.requests > maxHourReq) maxHourReq = cell.requests;
    }
  }
  for (const row of hourlyMatrix) {
    for (const cell of row) {
      cell.level = quantizeLevel(cell.requests, maxHourReq);
    }
  }

  let peakHour = -1;
  let peakHourReq = 0;
  hourTotals.forEach((cnt, h) => {
    if (cnt > peakHourReq) {
      peakHourReq = cnt;
      peakHour = h;
    }
  });
  const peakHourLabel = peakHour >= 0
    ? `${String(peakHour).padStart(2, '0')}:00-${String(peakHour).padStart(2, '0')}:59`
    : '暂无';

  rateLimitEvents.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const makeQuotaItem = (used, limit) => ({
    used,
    limit,
    pct: limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 0,
  });

  // Burn-rate pace estimation
  const requestsPerHour5h = Math.round((fiveHourRequests / 5) * 10) / 10;
  const projectedDailyRequests = Math.round(requestsPerHour5h * 24);
  const dailyRemaining = Math.max(0, config.quotas.dailyRequests - dailyRequests);
  const estHoursToDailyCap = requestsPerHour5h > 0
    ? Math.round((dailyRemaining / requestsPerHour5h) * 10) / 10
    : null;

  const activeModelInfo = resolvedActiveId
    ? (latestModelById.get(resolvedActiveId) || { model: null, label: null })
    : { model: null, label: null };

  return {
    meta: {
      generatedAt: now.toISOString(),
      activeConversationId: resolvedActiveId,
      activeModel: activeModelInfo.model,
      activeModelLabel: activeModelInfo.label,
      conversationCount: conversations.length,
      subSessionCount: parsedById.size - conversations.length,
      scope,
      range,
      enricherAvailable: enricher.available,
      hookEventsTotal: hooksData.totalEvents,
      complianceNotice: '只读本地监测 · 零客户端修改 · 费用按模型官方 API 公开定价估算（非官方账单） · 合规免 TUN 仅使用标准环境变量与启动参数',
    },
    conversations,
    activeSession,
    kpis: {
      requests: reqCount,
      inputTokens: sumInput,
      freshInputTokens: sumFreshInput,
      cacheReadTokens: sumCacheRead,
      cacheHitRatePct,
      cacheSavedUsd: sumCacheSavedUsd,
      outputTokens: sumOutput,
      totalTokens,
      avgTokensPerCall,
      totalCostUsd: sumCostUsd,
      avgCostPerCallUsd,
      activeCallCount: inFlight.length,
      recentCallCount,
      avgTokensPerSec: throughput.sessionAvgTokensPerSec,
      currentTokensPerSec: throughput.currentTokensPerSec,
    },
    cache: cacheSummary,
    throughput,
    dailyTrend,
    callStream,
    inFlight,
    quota: {
      fiveHour: makeQuotaItem(fiveHourRequests, config.quotas.fiveHourRequests),
      dailyRequests: makeQuotaItem(dailyRequests, config.quotas.dailyRequests),
      monthlyRequests: makeQuotaItem(monthlyRequests, config.quotas.monthlyRequests),
      dailyTokens: makeQuotaItem(dailyTokens, config.quotas.dailyTokens),
      monthlyCostUsd: makeQuotaItem(
        Math.round(monthlyCostUsd * 10000) / 10000,
        config.quotas.monthlyCostUsd
      ),
      pace: {
        requestsPerHour5h,
        projectedDailyRequests,
        estHoursToDailyCap,
      },
      rateLimitEvents: rateLimitEvents.slice(0, 20),
    },
    heatmaps: {
      daily: dailyList,
      hourlyMatrix,
      insights: {
        activeDays,
        totalDays: 84,
        currentStreakDays,
        avgDailyRequests: activeDays > 0 ? Math.round((total84Req / activeDays) * 10) / 10 : 0,
        peakDay,
        peakHourLabel,
      },
    },
    models,
    hooksSummary: {
      totalEvents: hooksData.totalEvents,
      activeSessions: inFlight.length,
      recentEvents: [...hooksData.events].slice(-25).reverse(),
    },
    processes,
    config,
  };
}

/**
 * Build complete v2 telemetry snapshot asynchronously (fetching live metadata & OS processes).
 * @param {{
 *   appDataDirs?: string[],
 *   dataDir?: string,
 *   activeConversationId?: string,
 *   scope?: 'current' | 'all',
 *   range?: 'session' | '24h' | '7d' | '30d' | 'all',
 *   enrich?: boolean,
 *   includeProcesses?: boolean,
 *   processOptions?: Record<string, unknown>,
 *   now?: Date,
 * }} options
 */
export async function buildTelemetrySnapshot(options = {}) {
  const [enricher, processes] = await Promise.all([
    options.enrich === false ? Promise.resolve({ available: false, byId: {} }) : fetchConversationMetadata(),
    options.includeProcesses === false ? Promise.resolve(null) : getProcessTelemetry(options.processOptions),
  ]);

  return buildTelemetrySnapshotSync({
    ...options,
    enricher,
    processes,
  });
}
