/**
 * Compliant read-only local process monitor and proxy environment diagnostics.
 * - Never injects proxies, certificates, or client flags.
 * - Never inspects command lines, other processes' environment variables, or sockets.
 * - Reads only allowlisted process resource metrics (name, PID, memory, CPU) and
 *   masked standard proxy environment variables in the current process.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { attachLiveModelToProcesses, resolveRuntimeLiveModelSummary } from './live-model.mjs';

const defaultExecFileAsync = promisify(execFile);

const PROCESS_ALLOWLIST_RE = /^(antigravity|language_server|node|python|python3|git|mcp)/i;
const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
];

const CACHE_TTL_MS = 5000;
let cachedProcesses = null;
let cachedAt = 0;

/**
 * Mask embedded credentials in proxy URLs (e.g. `http://user:pass@host:8080` -> `http://***:***@host:8080`).
 * @param {string} raw
 * @returns {string}
 */
export function maskProxyUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  return val.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/@\s]+)@/i, (_, scheme, creds) => {
    return creds.includes(':') ? `${scheme}***:***@` : `${scheme}***@`;
  });
}

/**
 * Read standard proxy environment variables from the current process (read-only, masked).
 * @param {Record<string, string | undefined>} env
 */
export function readProxyEnvDiagnostics(env = process.env) {
  const entries = [];
  const seen = new Set();
  for (const key of PROXY_ENV_KEYS) {
    const val = env?.[key];
    if (!val || !String(val).trim()) continue;
    const upper = key.toUpperCase();
    if (seen.has(upper)) continue;
    seen.add(upper);
    entries.push({
      name: key,
      value: key.toUpperCase() === 'NO_PROXY' ? String(val).trim() : maskProxyUrl(val),
    });
  }
  return {
    hasProxyEnv: entries.length > 0,
    entries,
    complianceNote: '仅只读检查标准代理环境变量；严守 AGY 官方协议（零客户端修改、零 DLL 注入、零 MITM 流量劫持）',
  };
}

function parseWindowsProcessesJson(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .filter((r) => r && typeof r === 'object' && r.ProcessName && PROCESS_ALLOWLIST_RE.test(String(r.ProcessName)))
    .map((r) => ({
      name: String(r.ProcessName),
      pid: Number(r.Id) || 0,
      memoryMB: Math.round(((Number(r.WorkingSet64) || 0) / (1024 * 1024)) * 10) / 10,
      cpuSec: Math.round((Number(r.CPU) || 0) * 10) / 10,
    }))
    .sort((a, b) => b.memoryMB - a.memoryMB);
}

function parsePosixPsOutput(stdout) {
  const out = [];
  for (const line of String(stdout || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]) || 0;
    const name = parts[1];
    const rssKb = Number(parts[2]) || 0;
    if (!PROCESS_ALLOWLIST_RE.test(name)) continue;
    out.push({
      name,
      pid,
      memoryMB: Math.round((rssKb / 1024) * 10) / 10,
      cpuSec: null,
    });
  }
  return out.sort((a, b) => b.memoryMB - a.memoryMB);
}

/**
 * List read-only resource metrics for allowlisted local AI / dev processes.
 * Uses PowerShell Get-Process on Windows (avoiding WMI tasklist hangs) and ps on POSIX.
 * @param {{ execFileAsync?: Function, platform?: string, force?: boolean }} options
 */
export async function listAllowedProcesses(options = {}) {
  const useCache = !options.execFileAsync && !options.platform && !options.force;
  const now = Date.now();
  if (useCache && cachedProcesses && now - cachedAt < CACHE_TTL_MS) {
    return cachedProcesses;
  }

  const execFn = options.execFileAsync || defaultExecFileAsync;
  const platform = options.platform || process.platform;
  let result = [];

  try {
    if (platform === 'win32') {
      const cmd = "Get-Process | Where-Object { $_.ProcessName -match '^(antigravity|language_server|node|python|python3|git|mcp)' } | Select-Object ProcessName, Id, WorkingSet64, CPU | ConvertTo-Json -Compress";
      const { stdout } = await execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
        timeout: 2000,
        windowsHide: true,
        maxBuffer: 512 * 1024,
      });
      result = parseWindowsProcessesJson(stdout);
    } else {
      const { stdout } = await execFn('ps', ['-eo', 'pid=,comm=,rss='], {
        timeout: 2000,
        maxBuffer: 512 * 1024,
      });
      result = parsePosixPsOutput(stdout);
    }
  } catch {
    result = [];
  }

  if (useCache) {
    cachedProcesses = result;
    cachedAt = now;
  }
  return result;
}

/**
 * Return a fresh copy of process telemetry annotated with the latest real-time model summary
 * without mutating the underlying cached OS process snapshot.
 * @param {Record<string, any> | null | undefined} telemetry
 * @param {ReturnType<typeof resolveRuntimeLiveModelSummary> | null | undefined} liveModel
 */
export function enrichProcessTelemetryWithLiveModel(telemetry, liveModel) {
  if (!telemetry || typeof telemetry !== 'object') return telemetry;
  const selfPid = telemetry.self?.pid || process.pid;
  const enrichedProcesses = attachLiveModelToProcesses(telemetry.processes || [], liveModel, selfPid);
  return {
    ...telemetry,
    liveModel: liveModel || null,
    processes: enrichedProcesses,
  };
}

/**
 * Gather combined read-only plugin self-health, allowlisted processes, real-time AGY model info,
 * and proxy diagnostics.
 * @param {{
 *   execFileAsync?: Function,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   force?: boolean,
 *   dataDir?: string,
 *   appDataDirs?: string[],
 *   activeConversationId?: string,
 *   includeLiveModel?: boolean,
 *   liveModel?: Record<string, any> | null,
 *   nowMs?: number,
 * }} options
 */
export async function getProcessTelemetry(options = {}) {
  const mem = process.memoryUsage();
  const rawProcesses = await listAllowedProcesses(options);
  const totalMemoryMB = Math.round(rawProcesses.reduce((sum, p) => sum + (p.memoryMB || 0), 0) * 10) / 10;

  let liveModel = null;
  if (options.includeLiveModel !== false && options.liveModel !== null) {
    if (options.liveModel && typeof options.liveModel === 'object') {
      liveModel = options.liveModel;
    } else {
      try {
        liveModel = resolveRuntimeLiveModelSummary({
          dataDir: options.dataDir,
          appDataDirs: options.appDataDirs,
          activeConversationId: options.activeConversationId,
          nowMs: options.nowMs,
        });
      } catch {
        liveModel = null;
      }
    }
  }

  const processes = attachLiveModelToProcesses(rawProcesses.slice(0, 30), liveModel, process.pid);

  return {
    self: {
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      nodeVersion: process.version,
      platform: options.platform || process.platform,
    },
    liveModel,
    processes,
    processCount: rawProcesses.length,
    totalMemoryMB,
    proxyEnv: readProxyEnvDiagnostics(options.env),
    sampledAt: new Date().toISOString(),
  };
}

/**
 * Clear cached process snapshot (for tests).
 */
export function clearProcessCache() {
  cachedProcesses = null;
  cachedAt = 0;
}
