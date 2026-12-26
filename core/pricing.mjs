/**
 * Official API reference model pricing catalog, cost calculation,
 * and persistent user config (`${PLUGIN_DATA}/config.json`).
 *
 * All model unit prices are read-only official API public rates (USD per 1M tokens)
 * for local reference estimation only (not official AGY billing).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStat } from './paths.mjs';

const configCache = new Map();
const modelSpecCache = new Map();

export const OFFICIAL_MODEL_PRICING = {
  'gemini-4-helium': {
    label: 'Gemini 4 Helium',
    inputPer1M: 1.50,
    cacheReadPer1M: 0.075,
    outputPer1M: 7.50,
    source: 'Google Gemini API 参考定价',
  },
  'gemini-helium': {
    label: 'Gemini Helium',
    inputPer1M: 1.50,
    cacheReadPer1M: 0.075,
    outputPer1M: 7.50,
    source: 'Google Gemini API 参考定价',
  },
  'gemini-4-hydrogen': {
    label: 'Gemini 4 Hydrogen',
    inputPer1M: 1.50,
    cacheReadPer1M: 0.075,
    outputPer1M: 7.50,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-hydrogen': {
    label: 'Gemini Hydrogen',
    inputPer1M: 1.50,
    cacheReadPer1M: 0.075,
    outputPer1M: 7.50,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-4-neon': {
    label: 'Gemini 4 Neon',
    inputPer1M: 3.00,
    cacheReadPer1M: 0.15,
    outputPer1M: 15.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-neon': {
    label: 'Gemini Neon',
    inputPer1M: 3.00,
    cacheReadPer1M: 0.15,
    outputPer1M: 15.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-4-carbon': {
    label: 'Gemini 4 Carbon',
    inputPer1M: 4.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 20.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-carbon': {
    label: 'Gemini Carbon',
    inputPer1M: 4.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 20.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-4-argon': {
    label: 'Gemini 4 Argon',
    inputPer1M: 4.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 20.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-argon': {
    label: 'Gemini Argon',
    inputPer1M: 4.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 20.00,
    source: 'Google Gemini API 官方定价',
  },
  'orchestrator-neon': {
    label: 'Orchestrator (Neon)',
    inputPer1M: 3.00,
    cacheReadPer1M: 0.15,
    outputPer1M: 15.00,
    source: 'Google Gemini API 参考定价',
  },
  'orchestrator-carbon': {
    label: 'Orchestrator (Carbon)',
    inputPer1M: 4.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 20.00,
    source: 'Google Gemini API 参考定价',
  },
  'gemini-4-pro': {
    label: 'Gemini 4 Pro',
    inputPer1M: 2.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 12.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-4-flash': {
    label: 'Gemini 4 Flash',
    inputPer1M: 0.50,
    cacheReadPer1M: 0.05,
    outputPer1M: 3.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-3.8-flash': {
    label: 'Gemini 3.8 Flash',
    inputPer1M: 0.75,
    cacheReadPer1M: 0.075,
    outputPer1M: 3.75,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-3.1-pro': {
    label: 'Gemini 3.1 Pro',
    inputPer1M: 2.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 12.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-3-pro': {
    label: 'Gemini 3 Pro',
    inputPer1M: 2.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 12.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-3-flash': {
    label: 'Gemini 3 Flash',
    inputPer1M: 0.50,
    cacheReadPer1M: 0.05,
    outputPer1M: 3.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-2.5-pro': {
    label: 'Gemini 2.5 Pro',
    inputPer1M: 1.25,
    cacheReadPer1M: 0.125,
    outputPer1M: 10.00,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-2.5-flash-lite': {
    label: 'Gemini 2.5 Flash-Lite',
    inputPer1M: 0.10,
    cacheReadPer1M: 0.01,
    outputPer1M: 0.40,
    source: 'Google Gemini API 官方定价',
  },
  'gemini-2.5-flash': {
    label: 'Gemini 2.5 Flash',
    inputPer1M: 0.30,
    cacheReadPer1M: 0.03,
    outputPer1M: 2.50,
    source: 'Google Gemini API 官方定价',
  },
  'claude-opus-5-5': {
    label: 'Claude Opus 5.5',
    inputPer1M: 4.00,
    cacheReadPer1M: 0.20,
    outputPer1M: 20.00,
    source: 'Anthropic API 官方定价',
  },
  'claude-opus': {
    label: 'Claude Opus',
    inputPer1M: 5.00,
    cacheReadPer1M: 0.50,
    outputPer1M: 25.00,
    source: 'Anthropic API 官方定价',
  },
  'claude-sonnet-5-5': {
    label: 'Claude Sonnet 5.5',
    inputPer1M: 2.00,
    cacheReadPer1M: 0.10,
    outputPer1M: 10.00,
    source: 'Anthropic API 官方定价',
  },
  'claude-sonnet-5': {
    label: 'Claude Sonnet 5',
    inputPer1M: 2.00,
    cacheReadPer1M: 0.10,
    outputPer1M: 10.00,
    source: 'Anthropic API 官方定价',
  },
  'claude-sonnet': {
    label: 'Claude Sonnet',
    inputPer1M: 3.00,
    cacheReadPer1M: 0.30,
    outputPer1M: 15.00,
    source: 'Anthropic API 官方定价',
  },
  'gpt-4o': {
    label: 'GPT-4o',
    inputPer1M: 2.50,
    cacheReadPer1M: 1.25,
    outputPer1M: 10.00,
    source: 'OpenAI API 官方定价',
  },
  default: {
    label: '未收录模型 (估算)',
    inputPer1M: 1.50,
    cacheReadPer1M: 0.075,
    outputPer1M: 7.50,
    source: '官方 API 通用参考',
  },
};

export const DEFAULT_MODEL_CATALOG = OFFICIAL_MODEL_PRICING;

export const DEFAULT_CONFIG = {
  currency: 'USD',
  usdToCnyRate: 7.25,
  uiPack: 'default',
  themeMode: 'auto',
  themeColor: '#635bff',
  quotas: {
    fiveHourRequests: 120,
    dailyRequests: 500,
    monthlyRequests: 10000,
    dailyTokens: 5_000_000,
    monthlyCostUsd: 50,
  },
  proxyAssistant: {
    enabled: false,
    scheme: 'http',
    host: '127.0.0.1',
    port: 7890,
    bypassList: 'localhost,127.0.0.1,::1,.local',
    agyExecutablePath: '',
  },
};

function sanitizePositiveNumber(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function sanitizeHexColor(val, fallback = '#635bff') {
  const s = String(val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

function sanitizeThemeMode(val, fallback = 'auto') {
  const s = String(val || '').trim().toLowerCase();
  return s === 'auto' || s === 'light' || s === 'paper' || s === 'dark' || s === 'glass' ? s : fallback;
}

function sanitizeUiPack(val, fallback = 'default') {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'default') return 'default';
  return /^[a-z0-9][a-z0-9_-]{0,47}$/.test(s) ? s : fallback;
}

function sanitizeHost(val, fallback = '127.0.0.1') {
  const s = String(val || '').trim();
  return /^[a-zA-Z0-9._:-]+$/.test(s) ? s : fallback;
}

function sanitizePort(val, fallback = 7890) {
  const n = Math.floor(Number(val));
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function sanitizeBypassList(raw, fallback = 'localhost,127.0.0.1,::1,.local') {
  const source = typeof raw === 'string' && raw.trim() ? raw : fallback;
  const required = ['localhost', '127.0.0.1', '::1'];
  const tokens = source
    .split(/[\s,;]+/)
    .map((s) => s.trim().replace(/["'\r\n]/g, ''))
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const item of [...required, ...tokens]) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.join(',');
}

function sanitizeExecutablePath(raw) {
  return String(raw || '').replace(/["'\r\n<>|&;`$]/g, '').trim();
}

function sanitizeProxyAssistant(raw, fallback = DEFAULT_CONFIG.proxyAssistant) {
  if (!raw || typeof raw !== 'object') return structuredClone(fallback);
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(fallback.enabled),
    scheme: raw.scheme === 'socks5' ? 'socks5' : (raw.scheme === 'http' ? 'http' : fallback.scheme),
    host: raw.host !== undefined ? sanitizeHost(raw.host, fallback.host) : fallback.host,
    port: raw.port !== undefined ? sanitizePort(raw.port, fallback.port) : fallback.port,
    bypassList: raw.bypassList !== undefined ? sanitizeBypassList(raw.bypassList, fallback.bypassList) : fallback.bypassList,
    agyExecutablePath: raw.agyExecutablePath !== undefined ? sanitizeExecutablePath(raw.agyExecutablePath) : fallback.agyExecutablePath,
  };
}

/**
 * Load user telemetry configuration from `<dataDir>/config.json` with (mtimeMs, size) caching.
 * Ignores legacy `modelPricingOverrides` to enforce read-only official API pricing.
 * @param {string} dataDir
 */
export function loadConfig(dataDir) {
  const base = structuredClone(DEFAULT_CONFIG);
  if (!dataDir) return base;
  const configPath = join(dataDir, 'config.json');
  const st = safeStat(configPath);
  if (!st || !st.isFile) {
    configCache.delete(configPath);
    return base;
  }

  const hit = configCache.get(configPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return structuredClone(hit.config);
  }

  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf-8'));
    if (raw.currency === 'USD' || raw.currency === 'CNY') base.currency = raw.currency;
    base.usdToCnyRate = sanitizePositiveNumber(raw.usdToCnyRate, base.usdToCnyRate) || 7.25;
    if (raw.uiPack !== undefined) {
      base.uiPack = sanitizeUiPack(raw.uiPack, base.uiPack);
    }
    if (raw.themeMode !== undefined) {
      base.themeMode = sanitizeThemeMode(raw.themeMode, base.themeMode);
    }
    if (raw.themeColor !== undefined) {
      base.themeColor = sanitizeHexColor(raw.themeColor, base.themeColor);
    }
    if (raw.quotas && typeof raw.quotas === 'object') {
      for (const k of Object.keys(base.quotas)) {
        if (k in raw.quotas) {
          base.quotas[k] = sanitizePositiveNumber(raw.quotas[k], base.quotas[k]);
        }
      }
    }
    if (raw.proxyAssistant && typeof raw.proxyAssistant === 'object') {
      base.proxyAssistant = sanitizeProxyAssistant(raw.proxyAssistant, base.proxyAssistant);
    }
  } catch {
    // Keep defaults on parse failure
  }
  configCache.set(configPath, { mtimeMs: st.mtimeMs, size: st.size, config: base });
  return structuredClone(base);
}

/**
 * Atomically merge and persist config changes to `<dataDir>/config.json`.
 * Custom pricing overrides are no longer persisted.
 * @param {string} dataDir
 * @param {Record<string, unknown>} patch
 */
export function saveConfig(dataDir, patch) {
  const current = loadConfig(dataDir);
  const next = structuredClone(current);

  if (patch && typeof patch === 'object') {
    if (patch.currency === 'USD' || patch.currency === 'CNY') {
      next.currency = patch.currency;
    }
    if (patch.usdToCnyRate !== undefined) {
      const rate = sanitizePositiveNumber(patch.usdToCnyRate, next.usdToCnyRate);
      if (rate > 0) next.usdToCnyRate = rate;
    }
    if (patch.uiPack !== undefined) {
      next.uiPack = sanitizeUiPack(patch.uiPack, next.uiPack);
    }
    if (patch.themeMode !== undefined) {
      next.themeMode = sanitizeThemeMode(patch.themeMode, next.themeMode);
    }
    if (patch.themeColor !== undefined) {
      next.themeColor = sanitizeHexColor(patch.themeColor, next.themeColor);
    }
    if (patch.quotas && typeof patch.quotas === 'object') {
      for (const k of Object.keys(next.quotas)) {
        if (k in patch.quotas) {
          next.quotas[k] = sanitizePositiveNumber(patch.quotas[k], next.quotas[k]);
        }
      }
    }
    if (patch.proxyAssistant && typeof patch.proxyAssistant === 'object') {
      next.proxyAssistant = sanitizeProxyAssistant(patch.proxyAssistant, next.proxyAssistant);
    }
  }

  mkdirSync(dataDir, { recursive: true });
  const configPath = join(dataDir, 'config.json');
  const tmpPath = `${configPath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
  renameSync(tmpPath, configPath);
  const st = safeStat(configPath);
  if (st && st.isFile) {
    configCache.set(configPath, { mtimeMs: st.mtimeMs, size: st.size, config: structuredClone(next) });
  } else {
    configCache.delete(configPath);
  }
  return next;
}

const EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  'tiered-low': 'Tiered Low',
  'tiered-medium': 'Tiered Medium',
  'tiered-high': 'Tiered High',
  'tiered-xhigh': 'Tiered XHigh',
  lite: 'Lite',
  mini: 'Mini',
};

const WORD_CASING = {
  gemini: 'Gemini',
  claude: 'Claude',
  gpt: 'GPT',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  llama: 'Llama',
  mistral: 'Mistral',
  o1: 'o1',
  o3: 'o3',
  o4: 'o4',
  helium: 'Helium',
  hydrogen: 'Hydrogen',
  neon: 'Neon',
  carbon: 'Carbon',
  argon: 'Argon',
  lithium: 'Lithium',
  boron: 'Boron',
  oxygen: 'Oxygen',
  nitrogen: 'Nitrogen',
  xenon: 'Xenon',
  krypton: 'Krypton',
  pro: 'Pro',
  flash: 'Flash',
  ultra: 'Ultra',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  codex: 'Codex',
  thinking: 'Thinking',
  orchestrator: 'Orchestrator',
  tiered: 'Tiered',
  preview: 'Preview',
  exp: 'Exp',
  mini: 'Mini',
  lite: 'Lite',
  nano: 'Nano',
  turbo: 'Turbo',
  max: 'Max',
  fast: 'Fast',
};

function titleCaseModelToken(tok) {
  const lower = tok.toLowerCase();
  if (WORD_CASING[lower]) return WORD_CASING[lower];
  if (/^\d+(?:\.\d+)*$/.test(tok)) return tok;
  if (/^\d+(?:\.\d+)*[a-z]$/i.test(tok)) return tok.toLowerCase();
  if (/^v\d+(?:\.\d+)*$/i.test(tok)) return `V${tok.slice(1)}`;
  if (/^gpt\d/i.test(tok)) return tok.toUpperCase();
  return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
}

/**
 * Dynamically format any raw AGY model ID (or human-readable settings model name)
 * into a clean, accurate real-time display label directly from the live model string.
 * Never overwrites or truncates real-time versions/variants with hardcoded catalog names.
 * @param {string} rawModelId
 * @param {string | null} [_baseSpecLabel]
 * @param {boolean} [_isDefault]
 */
export function formatModelDisplayName(rawModelId, _baseSpecLabel = null, _isDefault = false) {
  const raw = String(rawModelId || '').trim();
  if (!raw || raw.toLowerCase() === 'unknown') {
    return '未知模型 (估算)';
  }

  // Already a human-readable display name (e.g. from <USER_SETTINGS_CHANGE>: "Gemini Helium (High)")
  if (/\s/.test(raw) && /[A-Z]/.test(raw)) {
    return raw;
  }

  const tokens = raw
    .replace(/[()]/g, ' ')
    .replace(/[_\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .split('-')
    .filter(Boolean);

  if (!tokens.length) return '未知模型 (估算)';

  // Extract trailing effort/tier qualifier (e.g. "tiered-high", "xhigh", "high", "medium", "low")
  let suffix = '';
  const tail2 = tokens.length >= 2 ? `${tokens[tokens.length - 2]}-${tokens[tokens.length - 1]}`.toLowerCase() : '';
  const tail1 = tokens[tokens.length - 1].toLowerCase();
  let coreTokens = tokens;
  if (EFFORT_LABELS[tail2]) {
    suffix = EFFORT_LABELS[tail2];
    coreTokens = tokens.slice(0, -2);
  } else if (EFFORT_LABELS[tail1] && tokens.length >= 2 && !['lite', 'mini'].includes(tail1)) {
    suffix = EFFORT_LABELS[tail1];
    coreTokens = tokens.slice(0, -1);
  }

  // Format Orchestrator (<Codename>) cleanly when given `orchestrator-neon` / `orchestrator-carbon`
  if (coreTokens.length === 2 && coreTokens[0].toLowerCase() === 'orchestrator') {
    const baseName = `Orchestrator (${titleCaseModelToken(coreTokens[1])})`;
    return suffix ? `${baseName} (${suffix})` : baseName;
  }

  // Dynamically assemble model tokens while preserving versions & variants verbatim
  const formatted = [];
  for (let i = 0; i < coreTokens.length; i += 1) {
    const cur = coreTokens[i];
    const next = coreTokens[i + 1];
    const curLower = cur.toLowerCase();
    const nextLower = next ? next.toLowerCase() : '';

    // `gpt` + `4o` / `4` / `5.2` -> `GPT-4o` / `GPT-5.2`
    if (curLower === 'gpt' && next && /^\d+(?:\.\d+)*[a-z]?$/i.test(next)) {
      formatted.push(`GPT-${next.toLowerCase()}`);
      i += 1;
      continue;
    }

    // `flash` + `lite` -> `Flash-Lite`
    if (curLower === 'flash' && nextLower === 'lite') {
      formatted.push('Flash-Lite');
      i += 1;
      continue;
    }

    // Merge adjacent single-digit version pairs like ["5", "5"] -> "5.5" after a model name
    if (
      formatted.length > 0 &&
      /^\d+$/.test(cur) &&
      next &&
      /^\d+$/.test(next) &&
      cur.length === 1 &&
      next.length === 1
    ) {
      formatted.push(`${cur}.${next}`);
      i += 1;
      continue;
    }
    formatted.push(titleCaseModelToken(cur));
  }

  const baseName = formatted.join(' ').trim() || raw;
  return suffix ? `${baseName} (${suffix})` : baseName;
}

/**
 * Match a model ID (e.g., `gemini-helium-high`, `gemini-4-neon-high`, `claude-opus-5.5`,
 * or human-readable `Gemini Helium (High)`) to official API reference pricing specs
 * while preserving the real-time dynamic display label.
 * @param {string} modelName
 * @param {typeof DEFAULT_CONFIG} [_config]
 */
export function matchModelSpec(modelName, _config = DEFAULT_CONFIG) {
  const rawKey = String(modelName || '');
  const cached = modelSpecCache.get(rawKey);
  if (cached) return cached;

  const normalized = rawKey.toLowerCase().trim();
  const dashNorm = normalized
    .replace(/[()]/g, ' ')
    .replace(/[._\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  let matchedKey = null;

  if (OFFICIAL_MODEL_PRICING[normalized]) {
    matchedKey = normalized;
  }

  if (!matchedKey && OFFICIAL_MODEL_PRICING[dashNorm]) {
    matchedKey = dashNorm;
  }

  if (!matchedKey) {
    for (const key of Object.keys(OFFICIAL_MODEL_PRICING)) {
      if (key === 'default') continue;
      if (key.replace(/[._]/g, '-') === dashNorm) {
        matchedKey = key;
        break;
      }
    }
  }

  if (!matchedKey) {
    let bestKey = 'default';
    let bestLen = 0;
    for (const key of Object.keys(OFFICIAL_MODEL_PRICING)) {
      if (key === 'default') continue;
      const keyDash = key.replace(/[._]/g, '-');
      if (
        normalized.startsWith(key) ||
        normalized.includes(key) ||
        dashNorm.startsWith(keyDash) ||
        dashNorm.includes(keyDash)
      ) {
        if (key.length > bestLen) {
          bestKey = key;
          bestLen = key.length;
        }
      }
    }
    matchedKey = bestKey;
  }

  const isDefault = matchedKey === 'default';
  const baseObj = {
    ...OFFICIAL_MODEL_PRICING.default,
    ...(OFFICIAL_MODEL_PRICING[matchedKey] || {}),
  };
  const spec = {
    key: matchedKey,
    ...baseObj,
    baseLabel: baseObj.label,
    label: formatModelDisplayName(rawKey, baseObj.label, isDefault),
  };

  if (modelSpecCache.size > 512) modelSpecCache.clear();
  modelSpecCache.set(rawKey, spec);
  return spec;
}

/**
 * Compute USD reference cost and estimated cache savings for one planner turn based on official API pricing.
 * @param {{ model?: string, inputTokens: number, cacheReadTokens?: number, outputTokens: number }} turn
 * @param {typeof DEFAULT_CONFIG} [config]
 */
export function calculateTurnCost(turn, config = DEFAULT_CONFIG) {
  const spec = matchModelSpec(turn.model, config);
  const inputTokens = Math.max(0, Number(turn.inputTokens) || 0);
  const cacheReadTokens = Math.max(0, Number(turn.cacheReadTokens) || 0);
  const outputTokens = Math.max(0, Number(turn.outputTokens) || 0);

  const inputCost = (inputTokens / 1_000_000) * spec.inputPer1M;
  const cacheReadCost = (cacheReadTokens / 1_000_000) * spec.cacheReadPer1M;
  const cacheSavedUsd = (cacheReadTokens / 1_000_000) * Math.max(0, spec.inputPer1M - spec.cacheReadPer1M);
  const outputCost = (outputTokens / 1_000_000) * spec.outputPer1M;
  const totalCost = inputCost + cacheReadCost + outputCost;

  return {
    inputCost,
    cacheReadCost,
    cacheSavedUsd,
    outputCost,
    totalCost,
    modelSpec: spec,
  };
}
