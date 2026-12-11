import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getInstalledThemePack,
  isValidPackId,
  listThemePacks,
  readThemePackAsset,
  resolveActiveThemePack,
} from '../core/theme-packs.mjs';
import { createTelemetrySidecar } from '../sidecars/telemetry_panel/main.mjs';

function seedPack(dataDir, packId = 'five-realms') {
  const packDir = join(dataDir, 'themes', packId);
  mkdirSync(join(packDir, 'assets'), { recursive: true });
  writeFileSync(
    join(packDir, 'theme.json'),
    JSON.stringify({
      id: packId,
      name: '五境观测录',
      description: '测试扩展主题包',
      version: '1.0.0',
      author: 'sphnix-lab',
      transitionBg: '#1c1917',
      transitionAccent: '#c08457',
    }),
    'utf-8'
  );
  writeFileSync(join(packDir, 'index.html'), '<!doctype html><html><body><div id="custom-pack-root">five-realms</div></body></html>', 'utf-8');
  writeFileSync(join(packDir, 'styles.css'), 'body { background: #1c1917; }', 'utf-8');
  writeFileSync(join(packDir, 'app.js'), '(() => { window.__PACK_LOADED__ = true; })();', 'utf-8');
  writeFileSync(join(packDir, 'assets', 'sample.webp'), Buffer.from('RIFFWEBPTEST'));
  return packDir;
}

test('theme-packs registry discovers installed packs, enforces safe paths, and degrades gracefully', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-tp-'));
  const dataDir = join(root, 'pluginData');
  mkdirSync(dataDir, { recursive: true });

  try {
    assert.equal(isValidPackId('five-realms'), true);
    assert.equal(isValidPackId('../escape'), false);
    assert.equal(isValidPackId('bad\\slash'), false);

    // Empty dataDir: only default + recommended uninstalled pack
    const emptyList = listThemePacks(dataDir);
    assert.equal(emptyList[0].id, 'default');
    assert.equal(emptyList[0].installed, true);
    const rec = emptyList.find((p) => p.id === 'five-realms');
    assert.ok(rec);
    assert.equal(rec.installed, false);

    // Uninstalled requested pack falls back to default without crashing
    assert.equal(resolveActiveThemePack(dataDir, 'five-realms').id, 'default');
    assert.equal(getInstalledThemePack(dataDir, 'five-realms'), null);

    // Install pack
    seedPack(dataDir, 'five-realms');
    const installedList = listThemePacks(dataDir);
    const active = resolveActiveThemePack(dataDir, 'five-realms');
    assert.equal(active.id, 'five-realms');
    assert.equal(active.installed, true);
    assert.equal(installedList.find((p) => p.id === 'five-realms')?.installed, true);

    // Asset reading and traversal protection
    const okAsset = readThemePackAsset(dataDir, 'five-realms', 'assets/sample.webp');
    assert.equal(okAsset.ok, true);
    assert.equal(okAsset.contentType, 'image/webp');
    assert.equal(okAsset.buffer.toString(), 'RIFFWEBPTEST');

    for (const badPath of ['../config.json', 'assets/../theme.json', '/etc/passwd', 'assets\\sample.webp', 'theme.json']) {
      const res = readThemePackAsset(dataDir, 'five-realms', badPath);
      assert.equal(res.ok, false, `Should reject ${badPath}`);
      assert.equal(res.status, 400);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sidecar routes /api/themes, /api/themes/select, and /api/theme/asset stay synchronous and switch skins safely', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-tp-srv-'));
  const appData = join(root, 'appData');
  const dataDir = join(root, 'pluginData');
  mkdirSync(appData, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const { app } = await createTelemetrySidecar({
    standalone: true,
    port: 0,
    host: '127.0.0.1',
    appDataDirs: [appData],
    dataDir,
    enrich: false,
    processOptions: {
      platform: 'win32',
      execFileAsync: async () => ({ stdout: '[]' }),
      env: {},
    },
  });
  await app.run();

  try {
    // Ensure all routes (including new theme endpoints) are synchronous
    for (const r of app.routes) {
      assert.notEqual(r.handler.constructor.name, 'AsyncFunction', `Route ${r.method} ${r.path} must be synchronous`);
    }

    const base = `http://127.0.0.1:${app.boundPort}`;

    // 1. Selecting an uninstalled pack returns 404
    const selectMissing = await fetch(`${base}/api/themes/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packId: 'five-realms' }),
    });
    assert.equal(selectMissing.status, 404);

    // 2. Install five-realms and re-check /api/themes
    seedPack(dataDir, 'five-realms');
    const listResp = await (await fetch(`${base}/api/themes`)).json();
    assert.equal(listResp.activePack, 'default');
    assert.equal(listResp.packs.find((p) => p.id === 'five-realms')?.installed, true);

    // 3. Switch to five-realms
    const selectOk = await (await fetch(`${base}/api/themes/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packId: 'five-realms' }),
    })).json();
    assert.equal(selectOk.ok, true);
    assert.equal(selectOk.activePack, 'five-realms');

    // 4. Root /styles.css /app.js now serve the installed pack with Cache-Control: no-store
    const rootResp = await fetch(`${base}/`);
    assert.equal(rootResp.headers.get('cache-control'), 'no-store');
    assert.match(await rootResp.text(), /custom-pack-root/);
    assert.match(await (await fetch(`${base}/styles.css`)).text(), /#1c1917/);
    assert.match(await (await fetch(`${base}/app.js`)).text(), /__PACK_LOADED__/);

    // 5. Asset endpoint serves binary & base64 JSON and rejects traversal
    const b64Asset = await (await fetch(`${base}/api/theme/asset?pack=five-realms&file=assets/sample.webp&encoding=base64`)).json();
    assert.equal(b64Asset.ok, true);
    assert.equal(b64Asset.type, 'image/webp');
    assert.equal(Buffer.from(b64Asset.data, 'base64').toString(), 'RIFFWEBPTEST');

    const badAsset = await fetch(`${base}/api/theme/asset?pack=five-realms&file=../theme.json`);
    assert.equal(badAsset.status, 400);

    // 6. Switch back to default
    const backDefault = await (await fetch(`${base}/api/themes/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packId: 'default' }),
    })).json();
    assert.equal(backDefault.activePack, 'default');
    assert.match(await (await fetch(`${base}/`)).text(), /bento-shell/);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
