/**
 * Build a clean, zero-dependency release zip archive in `dist/`
 * and generate `SHA256SUMS.txt` for verification.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf-8'));
const version = String(pkg.version || '0.0.0');

const distDir = join(ROOT, 'dist');
const stageRoot = join(distDir, `_stage_${Date.now()}`);
const stageDir = join(stageRoot, `agy-telemetry-monitor-v${version}`);
const archiveName = `agy-telemetry-monitor-v${version}.zip`;
const archivePath = join(distDir, archiveName);

const INCLUDE_ITEMS = [
  'assets',
  'core',
  'docs',
  'hooks',
  'mcp',
  'scripts',
  'sidecars',
  'skills',
  'tests',
  '.gitignore',
  'hooks.json',
  'LICENSE',
  'mcp_config.json',
  'package.json',
  'plugin.json',
  'README.md',
  'smithery.yaml',
];

mkdirSync(distDir, { recursive: true });
mkdirSync(stageDir, { recursive: true });

try {
  for (const item of INCLUDE_ITEMS) {
    const src = join(ROOT, item);
    if (!existsSync(src)) continue;
    cpSync(src, join(stageDir, item), { recursive: true });
  }

  if (existsSync(archivePath)) {
    rmSync(archivePath, { force: true });
  }

  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${stageDir}' -DestinationPath '${archivePath}' -CompressionLevel Optimal -Force`,
      ],
      { stdio: 'pipe' }
    );
  } else {
    execFileSync('zip', ['-r', '-q', archivePath, `agy-telemetry-monitor-v${version}`], {
      cwd: stageRoot,
      stdio: 'pipe',
    });
  }

  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
  writeFileSync(join(distDir, 'SHA256SUMS.txt'), `${sha256}  ${archiveName}\n`, 'utf-8');

  console.log(JSON.stringify({ ok: true, archivePath, sha256 }, null, 2));
} finally {
  rmSync(stageRoot, { recursive: true, force: true });
}
