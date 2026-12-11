/**
 * Optional external UI theme pack registry and safe read-only asset loader.
 *
 * Theme packs are stored outside the core repository under `${PLUGIN_DATA}/themes/<packId>/`
 * so heavy artwork/video themes remain strictly opt-in without bloating the main plugin.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

export const BUILTIN_DEFAULT_PACK = {
  id: 'default',
  name: 'Crisp Bento (默认)',
  description: '原版现代极简 Bento 工作台，支持浅色/暖纸/深色与自定义强调色',
  version: '2.6.0',
  author: 'ultraman-xiaoxin',
  builtin: true,
  installed: true,
  transitionBg: '#f6f7f9',
  transitionAccent: '#635bff',
};

export const RECOMMENDED_THEME_PACKS = [
  {
    id: 'five-realms',
    name: '五境观测录',
    description: '五境立绘与宽屏动态背景主题包（独立可选安装，不占用主仓库体积）',
    version: '1.0.0',
    author: 'sphnix-lab',
    repoUrl: 'https://github.com/ultraman-xiaoxin/agy-telemetry-theme-five-realms',
    installHint: 'git clone https://github.com/ultraman-xiaoxin/agy-telemetry-theme-five-realms.git && cd agy-telemetry-theme-five-realms && .\\scripts\\install-theme.ps1',
    builtin: false,
    installed: false,
    transitionBg: '#1c1917',
    transitionAccent: '#c08457',
  },
];

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export function isValidPackId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(id);
}

export function resolveThemesDir(dataDir) {
  return dataDir ? join(dataDir, 'themes') : '';
}

function sanitizeColor(val, fallback) {
  const s = String(val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

/**
 * Resolve and validate an installed theme pack from `<dataDir>/themes/<packId>`.
 * Returns `null` if missing or incomplete.
 * @param {string} dataDir
 * @param {string} packId
 */
export function getInstalledThemePack(dataDir, packId) {
  if (!dataDir || !isValidPackId(packId) || packId === 'default') {
    return null;
  }

  const themesRoot = resolve(resolveThemesDir(dataDir));
  const packDir = resolve(themesRoot, packId);
  if (!packDir.startsWith(`${themesRoot}${sep}`)) {
    return null;
  }

  const metaPath = join(packDir, 'theme.json');
  const entryHtml = join(packDir, 'index.html');
  const entryCss = join(packDir, 'styles.css');
  const entryJs = join(packDir, 'app.js');

  if (!existsSync(metaPath) || !existsSync(entryHtml) || !existsSync(entryCss) || !existsSync(entryJs)) {
    return null;
  }

  try {
    const raw = JSON.parse(readFileSync(metaPath, 'utf-8'));
    if (!raw || typeof raw !== 'object') return null;

    return {
      id: packId,
      name: String(raw.name || packId).trim() || packId,
      description: String(raw.description || '').trim(),
      version: String(raw.version || '1.0.0').trim(),
      author: String(raw.author || '').trim(),
      repoUrl: typeof raw.repoUrl === 'string' ? raw.repoUrl.trim() : '',
      installHint: typeof raw.installHint === 'string' ? raw.installHint.trim() : '',
      transitionBg: sanitizeColor(raw.transitionBg, '#1c1917'),
      transitionAccent: sanitizeColor(raw.transitionAccent, '#635bff'),
      builtin: false,
      installed: true,
      dir: packDir,
      entryHtml,
      entryCss,
      entryJs,
    };
  } catch {
    return null;
  }
}

/**
 * List built-in default pack, installed optional packs, and recommended uninstalled packs.
 * @param {string} dataDir
 */
export function listThemePacks(dataDir) {
  const byId = new Map();
  byId.set(BUILTIN_DEFAULT_PACK.id, { ...BUILTIN_DEFAULT_PACK });

  const themesDir = resolveThemesDir(dataDir);
  if (themesDir && existsSync(themesDir)) {
    let entries = [];
    try {
      entries = readdirSync(themesDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const installed = getInstalledThemePack(dataDir, ent.name);
      if (installed) {
        byId.set(installed.id, {
          id: installed.id,
          name: installed.name,
          description: installed.description,
          version: installed.version,
          author: installed.author,
          repoUrl: installed.repoUrl,
          installHint: installed.installHint,
          transitionBg: installed.transitionBg,
          transitionAccent: installed.transitionAccent,
          builtin: false,
          installed: true,
        });
      }
    }
  }

  for (const rec of RECOMMENDED_THEME_PACKS) {
    if (!byId.has(rec.id)) {
      byId.set(rec.id, { ...rec, installed: false });
    }
  }

  return [...byId.values()];
}

/**
 * Resolve requested theme pack safely; automatically falls back to `BUILTIN_DEFAULT_PACK`
 * if an optional pack is missing or uninstalled.
 * @param {string} dataDir
 * @param {string} requestedPackId
 */
export function resolveActiveThemePack(dataDir, requestedPackId) {
  if (requestedPackId && requestedPackId !== 'default') {
    const installed = getInstalledThemePack(dataDir, requestedPackId);
    if (installed) return installed;
  }
  return { ...BUILTIN_DEFAULT_PACK };
}

/**
 * Safely read an asset from an installed theme pack (`styles.css`, `app.js`, `index.html`, or `assets/<file>`).
 * @param {string} dataDir
 * @param {string} packId
 * @param {string} relPath
 */
export function readThemePackAsset(dataDir, packId, relPath) {
  const pack = getInstalledThemePack(dataDir, packId);
  if (!pack) {
    return { ok: false, status: 404, error: 'Theme pack not found' };
  }

  const rawPath = String(relPath || '').trim();
  if (!rawPath || rawPath.includes('\\') || rawPath.includes('..') || rawPath.startsWith('/') || rawPath.includes('\0')) {
    return { ok: false, status: 400, error: 'Invalid asset path' };
  }

  const allowedRootFiles = new Set(['index.html', 'styles.css', 'app.js']);
  const isAssetFile = /^assets\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(rawPath);
  if (!allowedRootFiles.has(rawPath) && !isAssetFile) {
    return { ok: false, status: 400, error: 'Unsupported asset path' };
  }

  const packRoot = resolve(pack.dir);
  const absPath = resolve(packRoot, rawPath);
  if (!absPath.startsWith(`${packRoot}${sep}`)) {
    return { ok: false, status: 400, error: 'Path escapes theme pack root' };
  }

  if (!existsSync(absPath)) {
    return { ok: false, status: 404, error: 'Asset not found' };
  }

  try {
    const st = statSync(absPath);
    if (!st.isFile()) {
      return { ok: false, status: 404, error: 'Asset is not a file' };
    }
    const buffer = readFileSync(absPath);
    const ext = extname(absPath).toLowerCase();
    return {
      ok: true,
      status: 200,
      buffer,
      contentType: MIME_BY_EXT[ext] || 'application/octet-stream',
      size: buffer.length,
    };
  } catch (err) {
    return { ok: false, status: 500, error: err instanceof Error ? err.message : 'Read error' };
  }
}
