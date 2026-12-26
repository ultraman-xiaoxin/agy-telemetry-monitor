import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateTurnCost, loadConfig, matchModelSpec, saveConfig } from '../core/pricing.mjs';

test('matchModelSpec resolves official API pricing for Gemini 4, 3.x, 2.5, and Claude models', () => {
  const hydrogen = matchModelSpec('gemini-4-hydrogen-high');
  assert.equal(hydrogen.key, 'gemini-4-hydrogen');
  assert.equal(hydrogen.inputPer1M, 1.5);
  assert.equal(hydrogen.cacheReadPer1M, 0.075);
  assert.equal(hydrogen.outputPer1M, 7.5);

  const neon = matchModelSpec('gemini-4-neon-high');
  assert.equal(neon.key, 'gemini-4-neon');
  assert.equal(neon.inputPer1M, 3.0);
  assert.equal(neon.cacheReadPer1M, 0.15);
  assert.equal(neon.outputPer1M, 15.0);

  const carbon = matchModelSpec('gemini-4-carbon');
  assert.equal(carbon.key, 'gemini-4-carbon');
  assert.equal(carbon.inputPer1M, 4.0);
  assert.equal(carbon.outputPer1M, 20.0);

  const opus55 = matchModelSpec('claude-opus-5.5');
  assert.equal(opus55.key, 'claude-opus-5-5');
  assert.equal(opus55.inputPer1M, 4.0);
  assert.equal(opus55.cacheReadPer1M, 0.2);
  assert.equal(opus55.outputPer1M, 20.0);

  const sonnet55 = matchModelSpec('claude-sonnet-5-5');
  assert.equal(sonnet55.key, 'claude-sonnet-5-5');
  assert.equal(sonnet55.inputPer1M, 2.0);
  assert.equal(sonnet55.cacheReadPer1M, 0.1);
  assert.equal(sonnet55.outputPer1M, 10.0);

  const helium = matchModelSpec('gemini-helium-high');
  assert.equal(helium.key, 'gemini-helium');
  assert.equal(helium.label, 'Gemini Helium (High)');

  const tieredHydrogen = matchModelSpec('gemini-4-hydrogen-tiered-high');
  assert.equal(tieredHydrogen.key, 'gemini-4-hydrogen');
  assert.equal(tieredHydrogen.label, 'Gemini 4 Hydrogen (Tiered High)');

  // Newly introduced / future models must format dynamically instead of generic "未收录模型"
  const futureModel = matchModelSpec('gemini-5-lithium-xhigh');
  assert.equal(futureModel.key, 'default');
  assert.equal(futureModel.label, 'Gemini 5 Lithium (XHigh)');

  // Newer variants matching a family pricing prefix must NEVER be clobbered by hardcoded catalog labels
  const opus6 = matchModelSpec('claude-opus-6-high');
  assert.equal(opus6.key, 'claude-opus');
  assert.equal(opus6.label, 'Claude Opus 6 (High)');

  const sonnet46 = matchModelSpec('claude-sonnet-4-6-medium');
  assert.equal(sonnet46.key, 'claude-sonnet');
  assert.equal(sonnet46.label, 'Claude Sonnet 4.6 (Medium)');

  const gpt4oMini = matchModelSpec('gpt-4o-mini');
  assert.equal(gpt4oMini.key, 'gpt-4o');
  assert.equal(gpt4oMini.label, 'GPT-4o Mini');

  const neonUltra = matchModelSpec('gemini-4-neon-ultra-xhigh');
  assert.equal(neonUltra.key, 'gemini-4-neon');
  assert.equal(neonUltra.label, 'Gemini 4 Neon Ultra (XHigh)');

  const flashLite = matchModelSpec('gemini-2.5-flash-lite');
  assert.equal(flashLite.label, 'Gemini 2.5 Flash-Lite');

  const orchNeon = matchModelSpec('orchestrator-neon');
  assert.equal(orchNeon.label, 'Orchestrator (Neon)');

  const deepseek = matchModelSpec('deepseek-v4-pro');
  assert.equal(deepseek.label, 'DeepSeek V4 Pro');

  // Human-readable model names from <USER_SETTINGS_CHANGE> resolve pricing & preserve label
  const settingsHelium = matchModelSpec('Gemini Helium (High)');
  assert.equal(settingsHelium.key, 'gemini-helium');
  assert.equal(settingsHelium.label, 'Gemini Helium (High)');

  const res = calculateTurnCost({
    model: 'gemini-4-neon-high',
    inputTokens: 100_000,
    cacheReadTokens: 900_000,
    outputTokens: 10_000,
  });

  // input: 0.1 * 3.00 = 0.30; cacheRead: 0.9 * 0.15 = 0.135; output: 0.01 * 15 = 0.15 => 0.585
  assert.ok(Math.abs(res.totalCost - 0.585) < 1e-9);
});

test('loadConfig and saveConfig ignore legacy custom pricing overrides and enforce official API rates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-cfg3-'));
  try {
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        currency: 'USD',
        modelPricingOverrides: {
          'gemini-4-neon': { inputPer1M: 999, cacheReadPer1M: 88, outputPer1M: 9999 },
        },
      }),
      'utf-8'
    );

    const initial = loadConfig(dir);
    assert.equal(initial.currency, 'USD');
    assert.equal(initial.uiPack, 'default');
    assert.equal(initial.themeMode, 'auto');
    assert.equal('modelPricingOverrides' in initial, false);
    assert.equal(matchModelSpec('gemini-4-neon-high', initial).inputPer1M, 3.0);

    const saved = saveConfig(dir, {
      currency: 'CNY',
      uiPack: 'five-realms',
      themeMode: 'paper',
      themeColor: '#10B981',
      modelPricingOverrides: {
        'gemini-4-hydrogen': { inputPer1M: 777, cacheReadPer1M: 77, outputPer1M: 7777 },
      },
      proxyAssistant: { enabled: true, port: 7897 },
    });
    assert.equal(saved.currency, 'CNY');
    assert.equal(saved.uiPack, 'five-realms');
    assert.equal(saved.themeMode, 'paper');
    assert.equal(saved.themeColor, '#10b981');
    assert.equal('modelPricingOverrides' in saved, false);
    assert.equal(saved.proxyAssistant.port, 7897);

    const glassSaved = saveConfig(dir, { themeMode: 'glass' });
    assert.equal(glassSaved.themeMode, 'glass');

    const invalidSaved = saveConfig(dir, { uiPack: '../evil', themeMode: 'neon-hack', themeColor: 'javascript:alert(1)' });
    assert.equal(invalidSaved.uiPack, 'five-realms');
    assert.equal(invalidSaved.themeMode, 'glass');
    assert.equal(invalidSaved.themeColor, '#10b981');

    const reloaded = loadConfig(dir);
    assert.deepEqual(reloaded, invalidSaved);
    assert.equal(matchModelSpec('gemini-4-hydrogen-high', reloaded).inputPer1M, 1.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
