/**
 * Incremental read-only parser for AGY `transcript.jsonl`.
 * Focused strictly on Token analytics, AI call history, and quota/rate-limit signals
 * (removes overlapping AGY built-in context/cache, task-step, and subagent views).
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { safeStat } from './paths.mjs';

const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|rate.?limit|MAX_TOKEN_BUDGET_EXCEEDED|MAX_INVOCATIONS|exhausted your capacity/i;
const ERROR_RE = /Encountered error|Command exited with code (?!0\b)\d+|HTTP Error \d{3}/i;
const FAST_GENERIC_TYPE_RE = /"type"\s*:\s*"GENERIC"/;
const FAST_CREATED_AT_RE = /"created_at"\s*:\s*"([^"]+)"/;
const MODEL_SELECTION_CHANGE_RE = /<USER_SETTINGS_CHANGE>[\s\S]*?Model Selection`?\s+from\s+[^\r\n]+?\s+to\s+([^\r\n<]+?)(?:\.(?:\s|$|<)|[\r\n<]|$)/gi;

function normalizeSettingsModelId(displayName) {
  const s = String(displayName || '').trim();
  if (!s) return '';
  return s
    .toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/\./g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const TRANSCRIPT_INDEX_VERSION = 4;
const TRANSCRIPT_INDEX_FILENAME = 'transcript_index_v1.json';

const transcriptCache = new Map();
const hydratedDataDirs = new Set();
const persistTimers = new Map();
let cacheMutationSeq = 0;
const persistedSeqByDir = new Map();

/**
 * Safely unwrap AGY JSON-encoded tool argument values.
 * @param {unknown} value
 * @returns {unknown}
 */
export function parseArgValue(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/**
 * Normalize a tool call's arguments object by unwrapping JSON-encoded string values.
 * @param {unknown} rawArgs
 * @returns {Record<string, unknown>}
 */
export function normalizeToolArgs(rawArgs) {
  const parsed = parseArgValue(rawArgs);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    out[k] = parseArgValue(v);
  }
  return out;
}

/**
 * Extract raw parsed tool calls with normalized args for internal inspection.
 * @param {unknown} rawToolCalls
 * @returns {Array<{ name: string, args: Record<string, unknown>, summary: string }>}
 */
function extractDetailedToolCalls(rawToolCalls) {
  const arr = Array.isArray(rawToolCalls)
    ? rawToolCalls
    : (typeof rawToolCalls === 'string' ? parseArgValue(rawToolCalls) : null);
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((tc) => tc && typeof tc === 'object' && typeof tc.name === 'string')
    .map((tc) => {
      const args = normalizeToolArgs(tc.args);
      let summary = tc.name;
      if (args.toolSummary) summary = String(args.toolSummary);
      else if (args.Path) summary = String(args.Path).split(/[/\\]/).pop() || String(args.Path);
      else if (args.CommandLine) {
        const cmd = String(args.CommandLine).replace(/\s+/g, ' ').trim();
        summary = cmd.length > 64 ? `${cmd.slice(0, 61)}...` : cmd;
      }
      return { name: tc.name, args, summary };
    });
}

/**
 * Extract a concise human-readable preview from the first user prompt or system delegation message.
 * @param {string} raw
 * @returns {string}
 */
function extractPromptPreview(raw) {
  if (typeof raw !== 'string') return '';
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const text = (match ? match[1] : raw).replace(/\s+/g, ' ').trim();
  return text.length > 90 ? `${text.slice(0, 87)}...` : text;
}

/**
 * Extract fallback prompt preview from a sub-agent SYSTEM_MESSAGE delegation payload.
 * @param {string} raw
 * @returns {string}
 */
function extractSystemMessagePreview(raw) {
  if (typeof raw !== 'string') return '';
  const msgMatch = raw.match(/content=([\s\S]*?)(?:\n---\n|\n<\/SYSTEM_MESSAGE>|$)/i);
  const body = msgMatch ? msgMatch[1] : raw;
  const cleaned = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 90 ? `${cleaned.slice(0, 87)}...` : cleaned;
}

/**
 * Compute valid generation duration and tokens/s when boundaries are reliable.
 * @param {number} outputTokens
 * @param {number | null} durationMs
 */
function finalizeTurnTiming(turn, durationMs, source) {
  if (!Number.isFinite(durationMs) || durationMs < 200 || durationMs > 600_000) return;
  turn.durationMs = Math.round(durationMs);
  turn.durationSource = source;
  turn.tokensPerSec = turn.outputTokens > 0
    ? Math.round((turn.outputTokens / (turn.durationMs / 1000)) * 10) / 10
    : null;
}

/**
 * Parse raw JSONL text of a transcript into token, call, subagent-link, and quota telemetry.
 * @param {string} text
 * @param {string} conversationId
 */
export function parseTranscriptText(text, conversationId) {
  const turns = [];
  const quotaEvents = [];
  const spawnedChildren = [];
  const seenChildIds = new Set();
  const pendingSpawns = [];

  let userInputs = 0;
  let firstPrompt = '';
  let inferredParentId = null;
  let firstTimestamp = null;
  let lastTimestamp = null;
  let pendingTimedTurn = null;
  let activeSettingsModel = null;
  let activeSettingsDisplayName = null;
  let activeSettingsModelAt = null;
  let latestModel = null;
  let latestModelAt = null;

  const lines = (text || '').split('\n');
  for (const line of lines) {
    if (!line || (line.length < 2 && !line.trim())) continue;

    // Fast-path for large GENERIC tool-output lines that contain no subagent IDs or quota/error signals
    if (
      line.length > 256 &&
      FAST_GENERIC_TYPE_RE.test(line.slice(0, 260)) &&
      !line.includes('conversationId') &&
      !line.includes('"error"') &&
      !QUOTA_RE.test(line)
    ) {
      const tsMatch = FAST_CREATED_AT_RE.exec(line.slice(0, 260));
      const fastTs = tsMatch ? tsMatch[1] : null;
      if (fastTs) {
        if (!firstTimestamp) firstTimestamp = fastTs;
        lastTimestamp = fastTs;
        if (pendingTimedTurn) {
          const fastTsMs = Date.parse(fastTs);
          if (!Number.isNaN(fastTsMs)) {
            finalizeTurnTiming(pendingTimedTurn.turn, fastTsMs - pendingTimedTurn.startMs, 'transcript');
          }
          pendingTimedTurn = null;
        }
      } else {
        pendingTimedTurn = null;
      }
      continue;
    }

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;

    const ts = typeof entry.created_at === 'string' ? entry.created_at : null;
    const tsMs = ts ? Date.parse(ts) : NaN;
    if (ts) {
      if (!firstTimestamp) firstTimestamp = ts;
      lastTimestamp = ts;
    }

    const type = entry.type;
    if (type === 'SYSTEM_MESSAGE') {
      pendingTimedTurn = null;
      const content = typeof entry.content === 'string' ? entry.content : '';
      if (!inferredParentId && userInputs === 0 && content) {
        const senderMatch = content.match(
          /sender=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/i
        );
        if (senderMatch && senderMatch[1] !== conversationId) {
          inferredParentId = senderMatch[1];
        }
      }
      if (!firstPrompt && userInputs === 0 && content) {
        firstPrompt = extractSystemMessagePreview(content);
      }
      continue;
    }

    if (type === 'USER_INPUT') {
      pendingTimedTurn = null;
      userInputs += 1;
      if (typeof entry.content === 'string') {
        const preview = extractPromptPreview(entry.content);
        if (preview) firstPrompt = firstPrompt && userInputs > 1 ? firstPrompt : preview;
        if (entry.content.includes('USER_SETTINGS_CHANGE')) {
          for (const modelMatch of entry.content.matchAll(MODEL_SELECTION_CHANGE_RE)) {
            const selectedModel = String(modelMatch[1] || '').trim().replace(/\.$/, '').trim();
            if (selectedModel && selectedModel.toLowerCase() !== 'none') {
              const normalizedId = normalizeSettingsModelId(selectedModel) || selectedModel;
              activeSettingsModel = normalizedId;
              activeSettingsDisplayName = selectedModel;
              activeSettingsModelAt = ts || lastTimestamp;
              latestModel = normalizedId;
              latestModelAt = ts || lastTimestamp;
            }
          }
        }
      }
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      pendingTimedTurn = null;
      const inputTokens = Math.max(0, Number(entry.input_tokens) || 0);
      const cacheReadTokens = Math.max(0, Number(entry.cache_read_tokens) || 0);
      const effectiveInputTokens = inputTokens + cacheReadTokens;
      const outputTokens = Math.max(0, Number(entry.output_tokens) || 0);
      const totalTokens = effectiveInputTokens + outputTokens;
      const rawModel = String(entry.model || entry.model_name || entry.model_id || '').trim();
      const resolvedModel = rawModel || activeSettingsModel || 'unknown';
      if (resolvedModel && resolvedModel !== 'unknown') {
        latestModel = resolvedModel;
        latestModelAt = ts || lastTimestamp;
      }
      const detailedTools = extractDetailedToolCalls(entry.tool_calls);
      const toolCalls = detailedTools.map(({ name, summary }) => ({ name, summary }));

      for (const tc of detailedTools) {
        if (tc.name === 'invoke_subagent') {
          pendingSpawns.push({
            role: String(tc.args.Role || '').trim(),
            typeName: String(tc.args.TypeName || '').trim(),
          });
        } else if (tc.name === 'swarm' && tc.args.action === 'add') {
          pendingSpawns.push({
            role: String(tc.args.name || 'swarm-worker').trim(),
            typeName: 'swarm',
          });
        }
      }

      const cacheHitRatePct = effectiveInputTokens > 0
        ? Math.round((cacheReadTokens / effectiveInputTokens) * 1000) / 10
        : null;

      const turn = {
        stepIndex: Number(entry.step_index) || turns.length,
        createdAt: ts,
        tMs: Number.isNaN(tsMs) ? 0 : tsMs,
        model: resolvedModel,
        inputTokens,
        cacheReadTokens,
        effectiveInputTokens,
        cacheHitRatePct,
        outputTokens,
        totalTokens,
        toolCalls,
        durationMs: null,
        durationSource: null,
        tokensPerSec: null,
      };

      const explicitDuration = Number(entry.duration_ms ?? entry.latency_ms);
      if (Number.isFinite(explicitDuration) && explicitDuration > 0) {
        finalizeTurnTiming(turn, explicitDuration, 'transcript');
      } else if (typeof entry.completed_at === 'string' && !Number.isNaN(tsMs)) {
        const compMs = Date.parse(entry.completed_at);
        if (!Number.isNaN(compMs)) {
          finalizeTurnTiming(turn, compMs - tsMs, 'transcript');
        }
      } else if (toolCalls.length > 0 && !Number.isNaN(tsMs)) {
        pendingTimedTurn = { turn, startMs: tsMs };
      }

      turns.push(turn);
      continue;
    }

    const content = typeof entry.content === 'string' ? entry.content : '';
    const errText = typeof entry.error === 'string' ? entry.error : '';

    if (type === 'GENERIC' && pendingTimedTurn) {
      if (!Number.isNaN(tsMs)) {
        finalizeTurnTiming(pendingTimedTurn.turn, tsMs - pendingTimedTurn.startMs, 'transcript');
      }
      pendingTimedTurn = null;
    } else {
      pendingTimedTurn = null;
    }

    if (type === 'GENERIC' && content) {
      const subRe = /Created the following subagent:\s*\{[\s\S]*?"conversationId"\s*:\s*"([0-9a-fA-F-]{8,64})"/g;
      let subMatch;
      let foundDirectSub = false;
      while ((subMatch = subRe.exec(content)) !== null) {
        foundDirectSub = true;
        const childId = subMatch[1];
        if (!childId || childId === conversationId || seenChildIds.has(childId)) continue;
        seenChildIds.add(childId);
        const hint = pendingSpawns.shift() || { role: '', typeName: '' };
        spawnedChildren.push({
          conversationId: childId,
          role: hint.role,
          typeName: hint.typeName,
        });
      }

      if (!foundDirectSub && /\b(swarm|worker|subagent)\b/i.test(content)) {
        const swarmRe = /"conversationId"\s*:\s*"([0-9a-fA-F-]{8,64})"/g;
        let swMatch;
        while ((swMatch = swarmRe.exec(content)) !== null) {
          const childId = swMatch[1];
          if (!childId || childId === conversationId || seenChildIds.has(childId)) continue;
          seenChildIds.add(childId);
          const hint = pendingSpawns.shift() || { role: '', typeName: 'swarm' };
          spawnedChildren.push({
            conversationId: childId,
            role: hint.role,
            typeName: hint.typeName,
          });
        }
      }
    }

    // GENERIC or error step: detect real quota / 429 alerts without false positives on docs or passing commands
    const combinedErr = errText || content;
    if (combinedErr) {
      const isDocOrPassingCmd =
        content.includes('Showing lines ') ||
        content.includes('Command exited with code 0.');
      const looksLikeRealQuotaErr =
        Boolean(errText && QUOTA_RE.test(errText)) ||
        (!isDocOrPassingCmd &&
          (ERROR_RE.test(content) || /\b429\b|RESOURCE_EXHAUSTED|exhausted your capacity|rate.?limit(?: exceeded)?/i.test(content)) &&
          QUOTA_RE.test(content));

      if (looksLikeRealQuotaErr) {
        quotaEvents.push({
          conversationId,
          stepIndex: Number(entry.step_index) || 0,
          createdAt: ts,
          source: 'transcript',
          excerpt: combinedErr.replace(/\s+/g, ' ').trim().slice(0, 180),
        });
      }
    }
  }

  return {
    conversationId,
    userInputs,
    firstPrompt,
    inferredParentId,
    spawnedChildren,
    firstTimestamp,
    lastTimestamp,
    latestModel,
    latestModelAt,
    latestSettingsModel: activeSettingsModel,
    latestSettingsDisplayName: activeSettingsDisplayName,
    latestSettingsModelAt: activeSettingsModelAt,
    turns,
    quotaEvents,
  };
}

/**
 * Hydrate in-memory transcript cache from `${PLUGIN_DATA}/transcript_index_v1.json` (read-only on AGY brain).
 * Restores previously parsed summaries in a few milliseconds on cold start.
 * @param {string | null | undefined} dataDir
 */
export function hydrateTranscriptIndex(dataDir) {
  if (!dataDir || hydratedDataDirs.has(dataDir)) return;
  hydratedDataDirs.add(dataDir);

  const indexPath = join(dataDir, TRANSCRIPT_INDEX_FILENAME);
  if (!existsSync(indexPath)) return;

  try {
    const raw = JSON.parse(readFileSync(indexPath, 'utf-8'));
    if (!raw || raw.version !== TRANSCRIPT_INDEX_VERSION || !raw.entries || typeof raw.entries !== 'object') {
      return;
    }
    for (const [filePath, item] of Object.entries(raw.entries)) {
      if (!item || typeof item !== 'object' || !item.parsed || !Array.isArray(item.parsed.turns)) continue;
      if (!transcriptCache.has(filePath)) {
        transcriptCache.set(filePath, {
          mtimeMs: Number(item.mtimeMs) || 0,
          size: Number(item.size) || 0,
          parsed: item.parsed,
        });
      }
    }
    persistedSeqByDir.set(dataDir, cacheMutationSeq);
  } catch {
    // Ignore corrupted index cache; will rebuild cleanly on next parse
  }
}

/**
 * Schedule an async atomic write of the parsed transcript index inside `${PLUGIN_DATA}`
 * without blocking synchronous Sidecar route handlers.
 * @param {string | null | undefined} dataDir
 * @param {Set<string>} [activePaths]
 */
export function schedulePersistTranscriptIndex(dataDir, activePaths) {
  if (!dataDir) return;
  if (persistedSeqByDir.get(dataDir) === cacheMutationSeq && !persistTimers.has(dataDir)) {
    return;
  }
  if (persistTimers.has(dataDir)) return;

  const snapshotSeq = cacheMutationSeq;
  const timer = setTimeout(() => {
    persistTimers.delete(dataDir);
    try {
      mkdirSync(dataDir, { recursive: true });
      const entries = {};
      for (const [filePath, item] of transcriptCache.entries()) {
        if (activePaths && activePaths.size > 0 && !activePaths.has(filePath)) continue;
        entries[filePath] = {
          mtimeMs: item.mtimeMs,
          size: item.size,
          parsed: item.parsed,
        };
      }
      const payload = JSON.stringify({
        version: TRANSCRIPT_INDEX_VERSION,
        updatedAt: new Date().toISOString(),
        entries,
      });
      const indexPath = join(dataDir, TRANSCRIPT_INDEX_FILENAME);
      const tmpPath = `${indexPath}.${process.pid}.tmp`;
      writeFile(tmpPath, payload, 'utf-8')
        .then(() => rename(tmpPath, indexPath))
        .then(() => {
          persistedSeqByDir.set(dataDir, snapshotSeq);
        })
        .catch(() => {});
    } catch {
      // Never throw from background cache persistence
    }
  }, 350);

  if (typeof timer.unref === 'function') timer.unref();
  persistTimers.set(dataDir, timer);
}

/**
 * Parse a transcript.jsonl file using (mtimeMs, size) caching.
 * Accepts optional pre-fetched stat metadata to avoid redundant `statSync` calls.
 * @param {string} filePath
 * @param {string} conversationId
 * @param {{ mtimeMs: number, size: number, isFile?: boolean } | null} [preStat]
 */
export function parseTranscriptFile(filePath, conversationId, preStat = null) {
  const st = preStat && typeof preStat.mtimeMs === 'number' && typeof preStat.size === 'number'
    ? { mtimeMs: preStat.mtimeMs, size: preStat.size, isFile: preStat.isFile !== false }
    : safeStat(filePath);
  if (!st || !st.isFile) return null;

  const hit = transcriptCache.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit.parsed;
  }

  let text = '';
  try {
    text = readFileSync(filePath, 'utf-8');
  } catch {
    return hit ? hit.parsed : null;
  }

  const parsed = parseTranscriptText(text, conversationId);
  parsed.mtimeMs = st.mtimeMs;
  parsed.size = st.size;
  transcriptCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, parsed });
  cacheMutationSeq += 1;
  return parsed;
}

/**
 * Clear in-memory transcript cache and hydration state (for tests).
 */
export function clearTranscriptCache() {
  transcriptCache.clear();
  hydratedDataDirs.clear();
  persistedSeqByDir.clear();
  for (const timer of persistTimers.values()) clearTimeout(timer);
  persistTimers.clear();
  cacheMutationSeq = 0;
}
