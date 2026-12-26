(() => {
  'use strict';

  const SNAPSHOT_CACHE_KEY = 'agy_tm_snapshot_cache_v1';
  const state = {
    conversationId: window.sidecar?.conversationId || '',
    scope: 'current',
    range: 'session',
    currency: null,
    themeMode: 'auto',
    themeModeLoaded: false,
    themeColor: null,
    heatmapMetric: 'requests',
    callSearch: '',
    callModel: '',
    polling: true,
    etag: '',
    snapshot: null,
    proxyStatus: null,
    selectedScript: 'launch-agy-proxy.bat',
    activeTab: 'overview',
    renderedTabs: new Set(),
    expandedCostConvs: new Set(),
  };

  let liveSpeedTimer = null;

  const TAB_META = {
    overview: {
      title: '总览',
      sub: '当前周期 Token 消耗、缓存命中率、调用速率与参考费用',
    },
    monitor: {
      title: '调用与进程',
      sub: '实时模型调用流、进行中 Hook 状态与本地允许列表进程资源监视',
    },
    heatmap: {
      title: '活动热力图',
      sub: '84 天活跃密度日历与 7×24 小时时段分布强度矩阵',
    },
    cost: {
      title: '模型参考费用',
      sub: '基于各模型官方 API 公开定价的本地参考估算费用（非官方账单）',
    },
    proxy: {
      title: '免 TUN 代理',
      sub: '零客户端修改的一键用户级代理环境变量管理、端口探测与启动器生成',
    },
  };

  const HOOK_EVENT_LABELS = {
    SessionStart: '会话启动',
    PreInvocation: '模型调用中',
    PostInvocation: '模型响应完成',
    PostToolUse: '工具调用完成',
    Stop: '轮次结束',
  };

  const ALERT_SOURCE_LABELS = {
    transcript: '会话日志',
    hook: '生命周期钩子',
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const on = (sel, ev, fn) => {
    const el = $(sel);
    if (el) el.addEventListener(ev, fn);
  };

  const ICONS = {
    'check-circle': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    'alert-triangle': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    'x-circle': '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
    sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  };

  function iconSvg(name, cls = 'ui-icon') {
    const body = ICONS[name] || ICONS.info;
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  async function sidecarFetch(path, init = {}) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    return f(path, init);
  }

  // ---------- Native AGY Client Theme Sync + Custom Theme Mode ----------
  const THEME_MODE_LABELS = {
    light: '浅色主题',
    paper: '暖纸主题',
    dark: '深色主题',
    glass: '液态玻璃',
  };

  function parseCssColorRgb(str) {
    if (!str) return null;
    const nums = (String(str).match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) return null;
    const scale = String(str).startsWith('color(') ? 1 : 255;
    return nums.slice(0, 3).map((v) => Math.max(0, Math.min(1, v / scale)));
  }

  function hexToRgb(hex) {
    const clean = String(hex || '').trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }

  function srgbToLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function relativeLuminance(rgb) {
    if (!rgb) return 0.5;
    return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
  }

  function contrastRatio(lumA, lumB) {
    const hi = Math.max(lumA, lumB);
    const lo = Math.min(lumA, lumB);
    return (hi + 0.05) / (lo + 0.05);
  }

  function rgbToHex(rgb) {
    return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
  }

  function blendRgb(rgbA, rgbB, weightA) {
    const w = Math.max(0, Math.min(1, weightA));
    return [
      rgbA[0] * w + rgbB[0] * (1 - w),
      rgbA[1] * w + rgbB[1] * (1 - w),
      rgbA[2] * w + rgbB[2] * (1 - w),
    ];
  }

  function probeHostColor(varName) {
    const raw = document.documentElement.style.getPropertyValue(varName).trim();
    if (!raw) return null;
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;color:var(${varName})`;
    document.documentElement.appendChild(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();
    const rgb = parseCssColorRgb(computed);
    if (!rgb) return null;
    return {
      raw,
      hex: rgbToHex(rgb),
      rgb,
      lum: relativeLuminance(rgb),
    };
  }

  function ensureReadableInk(candidateRgb, surfaceLum, targetRatio, isDark) {
    const anchor = isDark ? [0.97, 0.98, 1.0] : [0.06, 0.09, 0.15];
    if (!candidateRgb) return rgbToHex(anchor);
    if (contrastRatio(relativeLuminance(candidateRgb), surfaceLum) >= targetRatio) {
      return rgbToHex(candidateRgb);
    }
    for (let step = 1; step <= 10; step += 1) {
      const mixed = blendRgb(anchor, candidateRgb, step / 10);
      if (contrastRatio(relativeLuminance(mixed), surfaceLum) >= targetRatio) {
        return rgbToHex(mixed);
      }
    }
    return rgbToHex(anchor);
  }

  function ensureVibrantAccent(accentRgb, surfaceLum, isDark) {
    if (!accentRgb) return isDark ? '#0a84ff' : '#007aff';
    if (contrastRatio(relativeLuminance(accentRgb), surfaceLum) >= 3.2) return rgbToHex(accentRgb);
    const target = isDark ? [0.92, 0.94, 1.0] : [0.08, 0.14, 0.35];
    for (let step = 1; step <= 8; step += 1) {
      const mixed = blendRgb(target, accentRgb, step / 10);
      if (contrastRatio(relativeLuminance(mixed), surfaceLum) >= 3.2) {
        return rgbToHex(mixed);
      }
    }
    return rgbToHex(accentRgb);
  }

  const GLASS_DYNAMIC_VARS = [
    '--glass-host-bg',
    '--glass-host-card',
    '--glass-host-fg',
    '--glass-host-secondary',
    '--glass-host-muted',
    '--glass-host-primary',
    '--glass-host-primary-fg',
    '--glass-host-accent-fg',
  ];

  let rootStyleObserver = null;

  function applyGlassHostTokens(detectedDark) {
    const rootStyle = document.documentElement.style;
    if (state.themeMode !== 'glass') {
      delete document.documentElement.dataset.glassPolarity;
      for (const k of GLASS_DYNAMIC_VARS) rootStyle.removeProperty(k);
      return;
    }

    const hostBg = probeHostColor('--background');
    const hostCard = probeHostColor('--card');
    const hostFg = probeHostColor('--foreground');
    const hostMutedFg = probeHostColor('--muted-foreground');
    const hostPrimary = probeHostColor('--primary');
    const hostPrimaryFg = probeHostColor('--primary-foreground');

    const isDark = hostBg ? hostBg.lum < 0.42 : detectedDark;
    document.documentElement.dataset.glassPolarity = isDark ? 'dark' : 'light';

    const fallbackBgRgb = isDark ? [0.075, 0.082, 0.106] : [0.935, 0.948, 0.968];
    const bgRgb = hostBg ? hostBg.rgb : fallbackBgRgb;
    const bgHex = rgbToHex(bgRgb);

    const cardRgb = hostCard
      ? hostCard.rgb
      : (isDark ? blendRgb([1, 1, 1], bgRgb, 0.09) : [1, 1, 1]);
    const cardHex = rgbToHex(cardRgb);
    const effectiveCardLum = relativeLuminance(blendRgb(cardRgb, bgRgb, 0.78));

    const safeFgHex = ensureReadableInk(hostFg?.rgb, effectiveCardLum, 7.5, isDark);
    const secondaryCandidate = hostMutedFg?.rgb
      || (hostFg ? blendRgb(hostFg.rgb, cardRgb, 0.74) : (isDark ? [0.76, 0.79, 0.85] : [0.27, 0.31, 0.38]));
    const safeSecondaryHex = ensureReadableInk(secondaryCandidate, effectiveCardLum, 5.2, isDark);
    const mutedCandidate = hostMutedFg?.rgb
      ? blendRgb(hostMutedFg.rgb, cardRgb, 0.85)
      : (hostFg ? blendRgb(hostFg.rgb, cardRgb, 0.62) : (isDark ? [0.62, 0.65, 0.72] : [0.38, 0.42, 0.49]));
    const safeMutedHex = ensureReadableInk(mutedCandidate, effectiveCardLum, 4.5, isDark);

    const hasCustomAccent = Boolean(state.themeColor && state.themeColor !== '#635bff');
    const brandHex = hasCustomAccent
      ? state.themeColor
      : (hostPrimary ? ensureVibrantAccent(hostPrimary.rgb, effectiveCardLum, isDark) : (isDark ? '#0a84ff' : '#007aff'));
    const brandRgb = hexToRgb(brandHex) || (isDark ? [0.04, 0.52, 1] : [0, 0.48, 1]);
    const brandLum = relativeLuminance(brandRgb);
    const brandOnFg = hostPrimaryFg && !hasCustomAccent && contrastRatio(hostPrimaryFg.lum, brandLum) >= 4.5
      ? hostPrimaryFg.hex
      : (contrastRatio(1, brandLum) >= contrastRatio(0.02, brandLum) ? '#ffffff' : '#111827');

    const accentTextHex = ensureReadableInk(brandRgb, effectiveCardLum, 4.6, isDark);

    rootStyle.setProperty('--glass-host-bg', bgHex);
    rootStyle.setProperty('--glass-host-card', cardHex);
    rootStyle.setProperty('--glass-host-fg', safeFgHex);
    rootStyle.setProperty('--glass-host-secondary', safeSecondaryHex);
    rootStyle.setProperty('--glass-host-muted', safeMutedHex);
    rootStyle.setProperty('--glass-host-primary', brandHex);
    rootStyle.setProperty('--glass-host-primary-fg', brandOnFg);
    rootStyle.setProperty('--glass-host-accent-fg', accentTextHex);
  }

  function syncScheme() {
    if (rootStyleObserver) rootStyleObserver.disconnect();
    try {
      const hostBg = probeHostColor('--background');
      const hasHostBg = Boolean(hostBg);
      let detected = 'light';

      if (hostBg) {
        detected = hostBg.lum < 0.42 ? 'dark' : 'light';
      } else if (window.matchMedia) {
        detected = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }

      const effective = state.themeMode === 'auto' ? detected : state.themeMode;
      if (effective && document.documentElement.dataset.theme !== effective) {
        document.documentElement.dataset.theme = effective;
      }

      applyGlassHostTokens(detected === 'dark');

      $$('#theme-mode-group button').forEach((btn) => {
        const match = btn.dataset.themeMode === state.themeMode;
        btn.classList.toggle('active', match);
        btn.setAttribute('aria-pressed', match ? 'true' : 'false');
      });

      const badge = $('#theme-badge');
      if (badge) {
        if (state.themeMode === 'auto') {
          badge.textContent = hasHostBg
            ? `跟随 AGY 主题 (${detected === 'dark' ? '深色' : '浅色'})`
            : `跟随系统主题 (${detected === 'dark' ? '深色' : '浅色'})`;
        } else if (state.themeMode === 'glass') {
          const polarityLabel = document.documentElement.dataset.glassPolarity === 'dark' ? '深色' : '浅色';
          badge.textContent = hasHostBg
            ? `液态玻璃 · 融合 AGY ${polarityLabel}`
            : `液态玻璃 · Apple ${polarityLabel}`;
        } else {
          badge.textContent = `已自定义 · ${THEME_MODE_LABELS[state.themeMode] || state.themeMode}`;
        }
      }
    } finally {
      if (rootStyleObserver) {
        rootStyleObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['style'],
        });
      }
    }
  }

  function applyThemeMode(mode, markLoaded = true) {
    const clean = mode === 'light' || mode === 'paper' || mode === 'dark' || mode === 'glass' ? mode : 'auto';
    state.themeMode = clean;
    if (markLoaded) state.themeModeLoaded = true;
    try {
      localStorage.setItem('agy_tm_theme_mode', clean);
    } catch {
      // Ignore storage errors inside restricted iframes
    }
    syncScheme();
  }

  async function persistThemeMode(mode) {
    try {
      await sidecarFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ themeMode: mode }),
      });
    } catch {
      // Keep UI state even if background persistence fails
    }
  }

  rootStyleObserver = new MutationObserver(() => syncScheme());
  try {
    const cachedMode = localStorage.getItem('agy_tm_theme_mode');
    if (cachedMode) applyThemeMode(cachedMode, false);
    else syncScheme();
  } catch {
    syncScheme();
  }
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => syncScheme());
  }

  function applyThemeColor(hex) {
    const clean = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim())
      ? hex.trim().toLowerCase()
      : '#635bff';
    state.themeColor = clean;
    try {
      localStorage.setItem('agy_tm_theme_color', clean);
    } catch {
      // Ignore storage errors inside restricted iframes
    }
    const root = document.documentElement;
    if (clean === '#635bff') {
      root.style.removeProperty('--brand');
      root.removeAttribute('data-custom-accent');
    } else {
      root.style.setProperty('--brand', clean);
      root.dataset.customAccent = '1';
    }

    $$('#accent-picker .accent-dot').forEach((btn) => {
      const match = (btn.dataset.accent || '').toLowerCase() === clean;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-pressed', match ? 'true' : 'false');
    });
    const pickerInput = $('#accent-color-input');
    if (pickerInput) pickerInput.value = clean;
    if (state.themeMode === 'glass') {
      syncScheme();
    }
  }

  async function persistThemeColor(color) {
    try {
      await sidecarFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ themeColor: color }),
      });
    } catch {
      // Keep UI state even if background persistence fails
    }
  }

  try {
    const cachedAccent = localStorage.getItem('agy_tm_theme_color');
    if (cachedAccent) applyThemeColor(cachedAccent);
  } catch {
    // Ignore storage read errors
  }

  const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  function runSmoothThemeTransition(mutateFn) {
    if (prefersReducedMotion()) {
      mutateFn();
      return;
    }
    if (typeof document.startViewTransition === 'function') {
      try {
        document.startViewTransition(() => mutateFn());
        return;
      } catch {
        // Fallback to CSS transition below
      }
    }
    const docEl = document.documentElement;
    docEl.classList.add('theme-transitioning');
    mutateFn();
    window.setTimeout(() => docEl.classList.remove('theme-transitioning'), 400);
  }

  function playIncomingSkinReveal() {
    const docEl = document.documentElement;
    let info = null;
    try {
      const raw = sessionStorage.getItem('agy_tm_skin_transition');
      if (raw) info = JSON.parse(raw);
      sessionStorage.removeItem('agy_tm_skin_transition');
    } catch {
      // ignore
    }
    if (!info || Date.now() - Number(info.ts || 0) > 5000) {
      delete docEl.dataset.skinEntering;
      return;
    }
    const shell = $('.bento-shell');
    if (shell) shell.classList.add('skin-reveal-ready');

    if (prefersReducedMotion()) {
      delete docEl.dataset.skinEntering;
      return;
    }

    const veil = document.createElement('div');
    veil.className = 'skin-transition-veil visible';
    veil.setAttribute('aria-hidden', 'true');
    if (info.fromBg) veil.style.setProperty('--skin-veil-from', info.fromBg);
    if (info.toBg) veil.style.setProperty('--skin-veil-to', info.toBg);
    if (info.toAccent) veil.style.setProperty('--skin-veil-accent', info.toAccent);
    veil.innerHTML = `<div class="skin-transition-veil-card"><span class="skin-transition-veil-dot"></span><span>已切换至 ${esc(info.targetName || '默认主题')}</span></div>`;
    document.body.appendChild(veil);

    requestAnimationFrame(() => {
      delete docEl.dataset.skinEntering;
      requestAnimationFrame(() => {
        veil.classList.add('fading-out');
        window.setTimeout(() => {
          veil.remove();
          if (shell) shell.classList.remove('skin-reveal-ready');
        }, 520);
      });
    });
  }

  let themePacksState = { activePack: 'default', themesDir: '', packs: [] };
  let activeDialogPack = null;

  function renderThemePacks(data) {
    if (data) themePacksState = data;
    const listEl = $('#theme-pack-list');
    if (!listEl) return;
    const activeId = themePacksState.activePack || 'default';
    const packs = Array.isArray(themePacksState.packs) ? themePacksState.packs : [];
    if (!packs.length) return;

    listEl.innerHTML = packs.map((pack) => {
      const isActive = pack.id === activeId;
      const badgeText = isActive ? '使用中' : (pack.installed ? '切换' : '未安装');
      return `
        <button type="button" class="theme-pack-btn${isActive ? ' active' : ''}" data-pack-id="${esc(pack.id)}" aria-pressed="${isActive ? 'true' : 'false'}" title="${esc(pack.description || pack.name)}">
          <span class="theme-pack-name">${esc(pack.name)}</span>
          <span class="theme-pack-tag">${esc(badgeText)}</span>
        </button>
      `;
    }).join('');

    $$('#theme-pack-list .theme-pack-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const packId = btn.dataset.packId;
        const pack = packs.find((p) => p.id === packId);
        if (!pack || pack.id === activeId) return;
        if (!pack.installed) {
          openThemeInstallDialog(pack);
          return;
        }
        void switchThemePack(pack);
      });
    });
  }

  async function fetchThemePacks() {
    try {
      const resp = await sidecarFetch('/api/themes');
      if (!resp.ok) return;
      const data = await resp.json();
      renderThemePacks(data);
    } catch {
      // Keep default fallback
    }
  }

  function openThemeInstallDialog(pack) {
    activeDialogPack = pack;
    const dialog = $('#theme-pack-dialog');
    if (!dialog) return;
    const targetDir = themePacksState.themesDir
      ? `${themePacksState.themesDir}\\${pack.id}`
      : `%USERPROFILE%\\.gemini\\antigravity\\plugin_data\\agy-telemetry-monitor\\themes\\${pack.id}`;
    $('#theme-pack-dialog-title').textContent = `安装可选主题包：${pack.name}`;
    $('#theme-pack-dialog-desc').textContent = pack.description || '独立主题扩展包，按需安装后即可一键切换。';
    $('#theme-pack-dialog-dir').textContent = targetDir;
    $('#theme-pack-dialog-cmd').textContent = pack.installHint || `请将主题包放置于 ${targetDir}`;
    $('#theme-pack-dialog-status').textContent = pack.repoUrl ? `独立仓库：${pack.repoUrl}` : '';
    if (typeof dialog.showModal === 'function') dialog.showModal();
  }

  async function switchThemePack(targetPack) {
    const docStyle = getComputedStyle(document.documentElement);
    const fromBg = docStyle.getPropertyValue('--bg-canvas').trim() || '#f6f7f9';
    const toBg = targetPack.transitionBg || '#1c1917';
    const toAccent = targetPack.transitionAccent || '#c08457';

    const veil = document.createElement('div');
    veil.className = 'skin-transition-veil';
    veil.setAttribute('aria-hidden', 'true');
    veil.style.setProperty('--skin-veil-from', fromBg);
    veil.style.setProperty('--skin-veil-to', toBg);
    veil.style.setProperty('--skin-veil-accent', toAccent);
    veil.innerHTML = `<div class="skin-transition-veil-card"><span class="skin-transition-veil-dot"></span><span>正在切换至 ${esc(targetPack.name)}…</span></div>`;
    document.body.appendChild(veil);

    if (!prefersReducedMotion()) {
      requestAnimationFrame(() => veil.classList.add('visible'));
    } else {
      veil.classList.add('visible');
    }

    const waitFade = new Promise((r) => setTimeout(r, prefersReducedMotion() ? 20 : 340));
    try {
      const [resp] = await Promise.all([
        sidecarFetch('/api/themes/select', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ packId: targetPack.id }),
        }),
        waitFade,
      ]);
      if (!resp.ok) {
        veil.remove();
        await fetchThemePacks();
        return;
      }
      try {
        sessionStorage.setItem('agy_tm_skin_transition', JSON.stringify({
          fromBg,
          toBg,
          toAccent,
          targetName: targetPack.name,
          ts: Date.now(),
        }));
      } catch {
        // ignore storage errors
      }
      window.location.reload();
    } catch {
      veil.remove();
    }
  }

  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
  const fmtCompact = (n) => {
    const num = Number(n || 0);
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
    return String(num);
  };

  function esc(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function fmtMoney(usd, snap) {
    const cur = state.currency || snap?.config?.currency || 'USD';
    const rate = snap?.config?.usdToCnyRate || 7.25;
    const val = cur === 'CNY' ? Number(usd || 0) * rate : Number(usd || 0);
    const symbol = cur === 'CNY' ? '¥' : '$';
    return `${symbol}${val.toFixed(val >= 1 ? 3 : 4)}`;
  }

  function fmtTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  }

  // ---------- Compositor-Driven Tooltip ----------
  function showTooltip(ev, html) {
    const tip = $('#tooltip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.hidden = false;
    const x = Math.max(8, Math.min(window.innerWidth - 290, ev.clientX + 12));
    const y = Math.max(8, Math.min(window.innerHeight - 104, ev.clientY + 12));
    tip.style.setProperty('--tip-x', `${x}px`);
    tip.style.setProperty('--tip-y', `${y}px`);
  }

  function hideTooltip() {
    const tip = $('#tooltip');
    if (tip) tip.hidden = true;
  }

  // ---------- Signature Discrete Segmented Block Progress ----------
  function renderBlockMeter(ratio, segments = 22) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const filled = clamped <= 0 ? 0 : Math.max(1, Math.round(clamped * segments));
    let html = '<div class="block-meter" aria-hidden="true">';
    for (let i = 0; i < segments; i += 1) {
      const cls = i < filled ? 'block-pip filled' : 'block-pip';
      html += `<span class="${cls}"></span>`;
    }
    html += '</div>';
    return html;
  }

  // ---------- View Transitions Tab Switch ----------
  function switchTab(nextTab, routeFocus = true) {
    if (!TAB_META[nextTab]) return;

    const applyDom = () => {
      state.activeTab = nextTab;
      $$('#tab-nav button').forEach((b) => {
        const active = b.dataset.tab === nextTab;
        b.classList.toggle('active', active);
        if (active) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      });
      $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${nextTab}`));

      const meta = TAB_META[nextTab];
      const crumb = $('#breadcrumb-current');
      const heading = $('#page-heading');
      const sub = $('#page-subtitle');
      if (crumb) crumb.textContent = meta.title;
      if (heading) heading.textContent = meta.title;
      if (sub) sub.textContent = meta.sub;

      if (state.snapshot && !state.renderedTabs.has(nextTab)) {
        renderTabContent(nextTab, state.snapshot);
      }
    };

    const focusHeading = () => {
      if (routeFocus) {
        $('#page-heading')?.focus({ preventScroll: true });
      }
    };

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof document.startViewTransition === 'function' && !reducedMotion && state.activeTab !== nextTab) {
      const vt = document.startViewTransition(() => applyDom());
      vt.finished.finally(focusHeading);
    } else {
      applyDom();
      focusHeading();
    }

    if (nextTab === 'proxy' && !state.proxyStatus) {
      fetchProxyStatus(true);
    }
  }

  // ---------- Charts & Bento Renderers (De-AI UI Craft) ----------
  function buildSmoothSplinePaths(points, baselineY) {
    if (!points.length) return { linePath: '', areaPath: '' };
    if (points.length === 1) {
      const p = points[0];
      return {
        linePath: `M ${p.cx.toFixed(1)} ${p.cy.toFixed(1)}`,
        areaPath: `M ${p.cx.toFixed(1)} ${baselineY.toFixed(1)} L ${p.cx.toFixed(1)} ${p.cy.toFixed(1)} L ${p.cx.toFixed(1)} ${baselineY.toFixed(1)} Z`,
      };
    }

    let linePath = `M ${points[0].cx.toFixed(1)} ${points[0].cy.toFixed(1)}`;
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[Math.max(0, i - 1)];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[Math.min(points.length - 1, i + 2)];
      const cp1x = p1.cx + (p2.cx - p0.cx) / 6;
      const cp1y = Math.min(baselineY, Math.max(0, p1.cy + (p2.cy - p0.cy) / 6));
      const cp2x = p2.cx - (p3.cx - p1.cx) / 6;
      const cp2y = Math.min(baselineY, Math.max(0, p2.cy - (p3.cy - p1.cy) / 6));
      linePath += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.cx.toFixed(1)} ${p2.cy.toFixed(1)}`;
    }
    const last = points[points.length - 1];
    const areaPath = `${linePath} L ${last.cx.toFixed(1)} ${baselineY.toFixed(1)} L ${points[0].cx.toFixed(1)} ${baselineY.toFixed(1)} Z`;
    return { linePath, areaPath };
  }

  function formatHeatPeak(metric, val, snap) {
    const num = Number(val || 0);
    if (num <= 0) return '暂无活动';
    if (metric === 'tokens') return `峰值 ${fmtCompact(num)} Token`;
    if (metric === 'costUsd') return `峰值 ${fmtMoney(num, snap)}`;
    return `峰值 ${fmtInt(Math.round(num))} 次`;
  }

  function renderDailyTrendChart(container, dailyTrend, snap) {
    if (!dailyTrend || dailyTrend.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无每日趋势数据</div>';
      return;
    }

    const w = 640;
    const h = 218;
    const padL = 46;
    const padR = 38;
    const padT = 18;
    const padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseLineY = padT + plotH;

    const maxTok = Math.max(1000, ...dailyTrend.map((d) => d.totalTokens));
    const maxReq = Math.max(1, ...dailyTrend.map((d) => d.requests));
    const slot = plotW / dailyTrend.length;
    const barW = Math.max(6, Math.min(18, slot * 0.58));

    const linePts = dailyTrend.map((d, idx) => {
      const x = padL + idx * slot + (slot - barW) / 2;
      const cx = x + barW / 2;
      const cy = padT + plotH * (1 - d.requests / maxReq);
      return { cx, cy, req: d.requests };
    });

    const { linePath, areaPath } = buildSmoothSplinePaths(linePts, baseLineY);

    const bars = dailyTrend.map((d, idx) => {
      const x = padL + idx * slot + (slot - barW) / 2;
      const hIn = (d.inputTokens / maxTok) * plotH;
      const hOut = (d.outputTokens / maxTok) * plotH;
      const yIn = baseLineY - hIn;
      const yOut = yIn - hOut;
      const { cx, cy } = linePts[idx];

      const cacheLine = d.cacheHitRatePct !== null && d.cacheHitRatePct !== undefined
        ? `<br>缓存命中率: ${d.cacheHitRatePct}% (读取 ${fmtInt(d.cacheReadTokens || 0)})`
        : '';
      const tip = `${d.date}<br>请求: ${fmtInt(d.requests)} 次<br>输入 Token: ${fmtInt(d.inputTokens)}<br>输出 Token: ${fmtInt(d.outputTokens)}${cacheLine}<br>参考费用: ${fmtMoney(d.costUsd, snap)}`;
      return (
        `<g class="chart-bar" data-tip="${esc(tip)}">` +
        `<line class="chart-crosshair" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${baseLineY}" stroke="var(--ink-muted)" stroke-opacity="0.32" stroke-width="1" stroke-dasharray="2 2"/>` +
        `<rect x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, hIn).toFixed(1)}" rx="3.5" fill="var(--brand)" opacity="0.88"/>` +
        `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, hOut).toFixed(1)}" rx="3.5" fill="var(--brand-light)" opacity="0.92"/>` +
        `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, hOut).toFixed(1)}" rx="3.5" fill="url(#trendDiagHatch)"/>` +
        `<circle class="chart-focus-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.5" fill="var(--bg-card)" stroke="var(--sem-emerald)" stroke-width="2"/>` +
        `<rect x="${(padL + idx * slot).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${plotH}" fill="transparent"/>` +
        `</g>`
      );
    }).join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}">
        <defs>
          <pattern id="trendDiagHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--bg-card)" stroke-width="1.5" stroke-opacity="0.48" />
          </pattern>
          <linearGradient id="trendLineFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--sem-emerald)" stop-opacity="0.16" />
            <stop offset="100%" stop-color="var(--sem-emerald)" stop-opacity="0" />
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${baseLineY}" x2="${w - padR}" y2="${baseLineY}" stroke="var(--border-card)" />
        <line x1="${padL}" y1="${padT + plotH * 0.5}" x2="${w - padR}" y2="${padT + plotH * 0.5}" stroke="var(--border-dashed)" stroke-dasharray="3 3" />
        <text x="4" y="${padT + 10}" fill="var(--ink-muted)" font-size="10">${fmtCompact(maxTok)}</text>
        <text x="4" y="${baseLineY}" fill="var(--ink-muted)" font-size="10">0</text>
        <text x="${w - padR + 5}" y="${padT + 10}" fill="var(--ink-secondary)" font-size="10">${maxReq}次</text>
        <text x="${w - padR + 5}" y="${baseLineY}" fill="var(--ink-muted)" font-size="10">0</text>
        <path d="${areaPath}" fill="url(#trendLineFill)" />
        <path d="${linePath}" fill="none" stroke="var(--sem-emerald)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        ${bars}
        <g transform="translate(${padL},${h - 8})" font-size="10" fill="var(--ink-secondary)">
          <circle cx="4" cy="-4" r="3.5" fill="var(--brand)"/><text x="12" y="0">输入 Token</text>
          <circle cx="84" cy="-4" r="3.5" fill="var(--brand-light)"/><text x="92" y="0">输出 Token（斜纹）</text>
          <circle cx="196" cy="-4" r="3.5" fill="var(--sem-emerald)"/><text x="204" y="0">每日请求</text>
        </g>
      </svg>
    `;

    container.querySelectorAll('.chart-bar').forEach((el) => {
      el.addEventListener('mousemove', (ev) => showTooltip(ev, el.getAttribute('data-tip')));
      el.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderDailyCostChart(container, dailyTrend, snap) {
    if (!dailyTrend || dailyTrend.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无每日费用数据</div>';
      return;
    }
    const w = 780;
    const h = 212;
    const padL = 56;
    const padR = 16;
    const padT = 18;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseLineY = padT + plotH;
    const maxCost = Math.max(0.01, ...dailyTrend.map((d) => d.costUsd));
    const activeDays = dailyTrend.filter((d) => Number(d.costUsd || 0) > 0);
    const avgCost = activeDays.length
      ? activeDays.reduce((sum, d) => sum + Number(d.costUsd || 0), 0) / activeDays.length
      : 0;
    const avgY = padT + plotH * (1 - Math.min(1, avgCost / maxCost));
    const slot = plotW / dailyTrend.length;
    const barW = Math.max(6, Math.min(20, slot * 0.58));

    const bars = dailyTrend.map((d, idx) => {
      const x = padL + idx * slot + (slot - barW) / 2;
      const cx = x + barW / 2;
      const bh = (d.costUsd / maxCost) * plotH;
      const y = baseLineY - bh;
      const tip = `${d.date}<br>参考费用: ${fmtMoney(d.costUsd, snap)}<br>请求: ${fmtInt(d.requests)} 次<br>Token: ${fmtInt(d.totalTokens)}`;
      return (
        `<g class="chart-bar" data-tip="${esc(tip)}">` +
        `<line class="chart-crosshair" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${baseLineY}" stroke="var(--ink-muted)" stroke-opacity="0.3" stroke-width="1" stroke-dasharray="2 2"/>` +
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, bh).toFixed(1)}" rx="4" fill="var(--brand)" opacity="0.88"/>` +
        `<rect x="${(padL + idx * slot).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${plotH}" fill="transparent"/>` +
        `</g>`
      );
    }).join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}">
        <line x1="${padL}" y1="${baseLineY}" x2="${w - padR}" y2="${baseLineY}" stroke="var(--border-card)" />
        <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${w - padR}" y2="${avgY.toFixed(1)}" stroke="var(--border-dashed)" stroke-dasharray="3 3" />
        <text x="4" y="${padT + 10}" fill="var(--ink-muted)" font-size="10">${fmtMoney(maxCost, snap)}</text>
        <text x="4" y="${baseLineY}" fill="var(--ink-muted)" font-size="10">0</text>
        <text x="${w - padR}" y="${padT + 10}" text-anchor="end" fill="var(--ink-secondary)" font-size="10">活跃日均 ${fmtMoney(avgCost, snap)}</text>
        ${bars}
      </svg>
    `;
    container.querySelectorAll('.chart-bar').forEach((el) => {
      el.addEventListener('mousemove', (ev) => showTooltip(ev, el.getAttribute('data-tip')));
      el.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderQuotaBars(container, quota, snap) {
    const pace = quota.pace || {};
    $('#quota-pace-hint').textContent = `5小时速率 ${pace.requestsPerHour5h || 0} 次/小时 · 按当前速率预计日耗 ${pace.projectedDailyRequests || 0} 次`;

    const r5h = quota.fiveHour?.used || 0;
    const rDay = quota.dailyRequests?.used || 0;
    const rMonth = quota.monthlyRequests?.used || 0;
    const reqBase = Math.max(1, rMonth, rDay, r5h);
    const dayTok = quota.dailyTokens?.used || 0;
    const monCost = Number(quota.monthlyCostUsd?.used || 0);

    const rows = [
      { label: '近 5 小时请求次数', value: `${fmtInt(r5h)} 次`, meta: `${pace.requestsPerHour5h || 0} 次/h`, ratio: r5h / reqBase },
      { label: '今日请求次数', value: `${fmtInt(rDay)} 次`, meta: `${reqBase > 0 ? Math.round((rDay / reqBase) * 100) : 0}%`, ratio: rDay / reqBase },
      { label: '本月请求次数', value: `${fmtInt(rMonth)} 次`, meta: rMonth > 0 ? '100%' : '0%', ratio: rMonth > 0 ? 1 : 0 },
      { label: '今日 Token 总量', value: fmtCompact(dayTok), meta: '日累计', ratio: dayTok > 0 ? 0.72 : 0 },
      { label: '本月官方参考费用', value: fmtMoney(monCost, snap), meta: '参考值', ratio: monCost > 0 ? 0.56 : 0 },
    ];

    const footerBanner = quota.rateLimitEvents.length
      ? `<div class="insight-callout warn">${iconSvg('alert-triangle', 'ui-icon-xs status-icon-bad')}<span>检测到 ${quota.rateLimitEvents.length} 条本地限流或配额告警记录</span></div>`
      : `<div class="insight-callout">${iconSvg('sparkles', 'ui-icon-xs status-icon-brand')}<span>近 5 小时调用速率 ${pace.requestsPerHour5h || 0} 次/小时 · 未检测到本地限流中断</span></div>`;

    container.innerHTML = rows.map((r) => `
      <div class="meter-row">
        <div class="meter-top">
          <span class="meter-name">${r.label}</span>
          <span class="meter-val mono"><span class="hint">${esc(r.meta)}</span> <strong>${r.value}</strong></span>
        </div>
        ${renderBlockMeter(r.ratio, 26)}
      </div>
    `).join('') + footerBanner;
  }

  function renderOverviewModels(container, models, snap) {
    if (!models || models.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无模型消耗数据</div>';
      return;
    }
    const dotClasses = ['amber', 'blue', 'indigo', 'emerald', 'rose'];
    container.innerHTML = models.slice(0, 5).map((m, idx) => {
      const hitTag = m.cacheHitRatePct !== null && m.cacheHitRatePct !== undefined
        ? ` · 缓存 ${m.cacheHitRatePct}%`
        : '';
      return `
      <div class="engage-row" title="${esc(m.model)}">
        <div class="engage-left">
          <span class="engage-dot ${dotClasses[idx % dotClasses.length]}" aria-hidden="true"></span>
          <span class="engage-name">${esc(m.label)}</span>
        </div>
        ${renderBlockMeter(m.sharePct / 100, 12)}
        <div class="engage-right mono">
          <span class="engage-pct">${m.sharePct.toFixed(0)}%</span>
          <span class="engage-meta">${fmtCompact(m.totalTokens)}${esc(hitTag)} · ${fmtMoney(m.costUsd, snap)}</span>
        </div>
      </div>
    `;
    }).join('');
  }

  function renderOverviewHeatmap(snap) {
    const wrap = $('#overview-heatmap-wrap');
    if (!wrap) return;
    const ins = snap.heatmaps?.insights || {};
    const peakPill = $('#overview-peak-pill');
    if (peakPill) {
      peakPill.innerHTML = `${iconSvg('sparkles', 'ui-icon-xs')}<span>高峰: ${esc(ins.peakHourLabel || '暂无')}</span>`;
    }

    const metric = state.heatmapMetric;
    const matrix = snap.heatmaps?.hourlyMatrix || [];
    const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];
    const weekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

    const buckets = weekdayOrder.map((w) => {
      const row = [];
      for (let b = 0; b < 12; b += 1) {
        const h1 = b * 2;
        const h2 = h1 + 1;
        const c1 = matrix[w]?.[h1] || { requests: 0, tokens: 0, costUsd: 0 };
        const c2 = matrix[w]?.[h2] || { requests: 0, tokens: 0, costUsd: 0 };
        row.push({
          w,
          h1,
          h2,
          requests: Number(c1.requests || 0) + Number(c2.requests || 0),
          tokens: Number(c1.tokens || 0) + Number(c2.tokens || 0),
          costUsd: Number(c1.costUsd || 0) + Number(c2.costUsd || 0),
        });
      }
      return row;
    });

    let rawMaxVal = 0;
    for (const row of buckets) {
      for (const cell of row) rawMaxVal = Math.max(rawMaxVal, Number(cell[metric] || 0));
    }
    const maxVal = Math.max(0.00001, rawMaxVal);

    let html = '<div class="overview-matrix-grid">';
    for (const row of buckets) {
      html += `<div class="matrix-label">${weekdayLabels[row[0].w]}</div>`;
      for (const cell of row) {
        const val = Number(cell[metric] || 0);
        const ratio = val <= 0 ? 0 : Math.min(1, val / maxVal);
        const lvl = val <= 0 ? 0 : Math.min(4, Math.ceil(ratio * 4));
        const pct = val <= 0 ? 0 : Math.round(16 + Math.pow(ratio, 0.72) * 84);
        const tip = `${weekdayLabels[cell.w]} ${String(cell.h1).padStart(2, '0')}:00-${String(cell.h2).padStart(2, '0')}:59<br>请求: ${fmtInt(cell.requests)} 次<br>Token: ${fmtInt(cell.tokens)}<br>参考费用: ${fmtMoney(cell.costUsd, snap)}`;
        html += `<div class="heat-cell" data-level="${lvl}"${val > 0 ? ` data-active="1" style="--heat-pct:${pct}%"` : ''} data-tip="${esc(tip)}"></div>`;
      }
    }
    html += '<div></div>';
    for (let b = 0; b < 12; b += 1) {
      html += `<div class="matrix-label mono">${String(b * 2).padStart(2, '0')}</div>`;
    }
    html += '</div>';
    html += `
      <div class="heat-legend">
        <span class="mono">0</span>
        <div class="heat-cell" data-level="0"></div>
        <div class="heat-cell" data-level="1"></div>
        <div class="heat-cell" data-level="2"></div>
        <div class="heat-cell" data-level="3"></div>
        <div class="heat-cell" data-level="4"></div>
        <span class="mono">${esc(formatHeatPeak(metric, rawMaxVal, snap))}</span>
      </div>
    `;
    wrap.innerHTML = html;

    wrap.querySelectorAll('.heat-cell[data-tip]').forEach((el) => {
      el.addEventListener('mousemove', (ev) => showTooltip(ev, el.getAttribute('data-tip')));
      el.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderOverviewCalls(container, calls, snap) {
    if (!calls || calls.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无近期调用</div>';
      return;
    }
    container.innerHTML = calls.slice(0, 6).map((c) => {
      const toolsStr = (c.tools || []).map((t) => t.name).join(', ');
      const tpsText = c.tokensPerSec !== null && c.tokensPerSec !== undefined ? `${c.tokensPerSec} tok/s` : '';
      const cacheText = c.cacheHitRatePct !== null && c.cacheHitRatePct !== undefined ? `缓存 ${c.cacheHitRatePct}%` : '';
      const subTag = c.isSubSession ? `<span class="pill info">子会话</span> ` : '';
      const subParts = [fmtTime(c.createdAt)];
      if (cacheText) subParts.push(cacheText);
      if (tpsText) subParts.push(tpsText);
      if (toolsStr) subParts.push(toolsStr);
      else subParts.push(c.conversationTitle);
      return `
        <div class="compact-row">
          <div class="compact-left">
            <span class="compact-badge mono">#${c.stepIndex}</span>
            <div class="compact-text">
              <div class="compact-title">${subTag}${esc(c.modelLabel)}</div>
              <div class="compact-sub mono">${esc(subParts.join(' · '))}</div>
            </div>
          </div>
          <div class="compact-right mono">
            <strong>${fmtCompact(c.totalTokens)}</strong>
            <span>${fmtMoney(c.costUsd, snap)}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderSubsessionBreakdown(snap) {
    const card = $('#subsession-breakdown-card');
    const list = $('#overview-subsessions-list');
    const summaryPill = $('#subsession-summary-pill');
    if (!card || !list) return;

    const activeSess = snap.activeSession;
    const children = activeSess?.children || [];
    if (!activeSess || children.length === 0) {
      card.hidden = true;
      list.innerHTML = '';
      return;
    }

    card.hidden = false;
    if (summaryPill) {
      summaryPill.textContent = `主会话 ${activeSess.own.sharePct}% · ${activeSess.childrenTotal.count} 个子会话 ${activeSess.childrenTotal.sharePct}%`;
    }

    const totalTok = Math.max(1, Number(activeSess.total?.totalTokens || 0));
    const own = activeSess.own;
    const ownTps = own.avgTokensPerSec !== null && own.avgTokensPerSec !== undefined
      ? ` · ${own.avgTokensPerSec} tok/s`
      : '';
    const ownCache = own.cacheHitRatePct !== null && own.cacheHitRatePct !== undefined
      ? ` · 缓存 ${own.cacheHitRatePct}%`
      : '';

    const ownRow = `
      <div class="subsession-row">
        <div class="subsession-left">
          <span class="pill info">主会话</span>
          <div class="compact-text">
            <div class="compact-title">${esc(activeSess.title)}</div>
            <div class="compact-sub mono">${fmtInt(own.requests)} 轮 · 入 ${fmtCompact(own.inputTokens)} / 出 ${fmtCompact(own.outputTokens)}${esc(ownCache)}${esc(ownTps)}</div>
          </div>
        </div>
        ${renderBlockMeter(own.totalTokens / totalTok, 16)}
        <div class="compact-right mono">
          <strong>${fmtCompact(own.totalTokens)} (${own.sharePct}%)</strong>
          <span>${fmtMoney(own.costUsd, snap)}</span>
        </div>
      </div>
    `;

    const childRows = children.map((ch) => {
      const indentCls = ch.depth > 1 ? ' subsession-tree-indent' : '';
      const roleLabel = ch.role ? `子会话 · ${ch.role}` : (ch.typeName ? `子会话 · ${ch.typeName}` : '子会话');
      const statusDot = ch.status === 'running' ? '<span class="live-pulse-dot" title="运行中"></span>' : '';
      const chTps = ch.avgTokensPerSec !== null && ch.avgTokensPerSec !== undefined
        ? ` · ${ch.avgTokensPerSec} tok/s`
        : '';
      const chCache = ch.cacheHitRatePct !== null && ch.cacheHitRatePct !== undefined
        ? ` · 缓存 ${ch.cacheHitRatePct}%`
        : '';
      return `
        <div class="subsession-row">
          <div class="subsession-left${indentCls}">
            ${statusDot}
            <span class="pill">${esc(roleLabel)}</span>
            <div class="compact-text">
              <div class="compact-title">${esc(ch.title)}</div>
              <div class="compact-sub mono">${fmtInt(ch.requests)} 轮 · 入 ${fmtCompact(ch.inputTokens)} / 出 ${fmtCompact(ch.outputTokens)}${esc(chCache)}${esc(chTps)}</div>
            </div>
          </div>
          ${renderBlockMeter(ch.totalTokens / totalTok, 16)}
          <div class="compact-right mono">
            <strong>${fmtCompact(ch.totalTokens)} (${ch.sharePct}%)</strong>
            <span>${fmtMoney(ch.costUsd, snap)}</span>
          </div>
        </div>
      `;
    }).join('');

    list.innerHTML = ownRow + childRows;
  }

  function updateLiveElapsedDom(startTs) {
    const startMs = Date.parse(startTs || '');
    if (Number.isNaN(startMs)) return;
    const elapsed = Math.max(0, (Date.now() - startMs) / 1000).toFixed(1);
    const pillElapsed = $('#kpi-live-elapsed');
    if (pillElapsed) pillElapsed.textContent = `${elapsed}s`;
    const bannerElapsed = $('#banner-live-elapsed');
    if (bannerElapsed) bannerElapsed.textContent = `${elapsed}s`;
    const subElapsed = $('#kpi-sub-elapsed');
    if (subElapsed) subElapsed.textContent = `${elapsed}s`;
  }

  function renderThroughputKpiAndBanner(snap) {
    const tp = snap.throughput || {};
    const activeSess = snap.activeSession;
    const speedEl = $('#kpi-speed');
    const pillEl = $('#kpi-speed-pill');
    const subEl = $('#kpi-speed-sub');
    const bannerEl = $('#session-speed-banner');

    if (liveSpeedTimer) {
      clearInterval(liveSpeedTimer);
      liveSpeedTimer = null;
    }

    if (speedEl && pillEl && subEl) {
      speedEl.classList.remove('compact-val');
      if (tp.isGenerating) {
        const liveVal = tp.recentTokensPerSec ?? tp.currentTokensPerSec;
        if (liveVal !== null && liveVal !== undefined) {
          speedEl.textContent = `${liveVal} tok/s`;
        } else {
          speedEl.classList.add('compact-val');
          speedEl.textContent = '实时生成中';
        }
        const elStr = Number(tp.liveElapsedSec || 0).toFixed(1);
        pillEl.className = 'kpi-pill good';
        pillEl.innerHTML = `<span class="live-pulse-dot" aria-hidden="true"></span><span>实时 · <span id="kpi-live-elapsed">${elStr}s</span></span>`;
        subEl.innerHTML = `已耗时 <span id="kpi-sub-elapsed">${elStr}s</span>${tp.sessionAvgTokensPerSec != null ? ` · 累计均速 ${tp.sessionAvgTokensPerSec} tok/s` : ' · 完成后计算全轮均值'}`;
      } else if (tp.sessionEnded && tp.sessionAvgTokensPerSec !== null && tp.sessionAvgTokensPerSec !== undefined) {
        speedEl.classList.add('compact-val');
        speedEl.textContent = `会话平均 ${tp.sessionAvgTokensPerSec} tok/s`;
        pillEl.className = 'kpi-pill info';
        pillEl.textContent = '会话已结束 · 平均';
        subEl.textContent = `峰值 ${tp.peakTokensPerSec ?? '--'} tok/s · 已测 ${tp.measuredTurns} 轮 (${fmtCompact(tp.totalOutputTokensMeasured)} 出)`;
      } else if (tp.sessionAvgTokensPerSec !== null && tp.sessionAvgTokensPerSec !== undefined) {
        speedEl.textContent = `${tp.recentTokensPerSec ?? tp.sessionAvgTokensPerSec} tok/s`;
        pillEl.className = 'kpi-pill info';
        pillEl.textContent = `均 ${tp.sessionAvgTokensPerSec} tok/s`;
        subEl.textContent = `峰值 ${tp.peakTokensPerSec ?? '--'} tok/s · 已测 ${tp.measuredTurns} 轮 (${fmtCompact(tp.totalOutputTokensMeasured)} 出)`;
      } else {
        speedEl.classList.add('compact-val');
        speedEl.textContent = '暂无样本';
        pillEl.className = 'kpi-pill';
        pillEl.textContent = `今日 ${fmtInt(snap.quota.dailyRequests.used)} 次`;
        subEl.textContent = '完成模型输出后自动统计 token/s';
      }
    }

    if (bannerEl) {
      const childNote = activeSess?.childrenTotal?.count > 0
        ? ` · 含 ${activeSess.childrenTotal.count} 个子会话`
        : '';
      if (tp.isGenerating) {
        const elStr = Number(tp.liveElapsedSec || 0).toFixed(1);
        bannerEl.hidden = false;
        bannerEl.className = 'speed-banner live';
        bannerEl.innerHTML = `
          <div class="speed-banner-left">
            <span class="live-pulse-dot" aria-hidden="true"></span>
            <strong>实时输出监测中</strong>
            <span>已耗时 <strong class="mono" id="banner-live-elapsed">${elStr}s</strong>${esc(childNote)}</span>
          </div>
          <div class="speed-banner-right mono">
            ${tp.recentTokensPerSec != null ? `<span>近期 ${tp.recentTokensPerSec} tok/s</span>` : ''}
            ${tp.sessionAvgTokensPerSec != null ? `<span>· 累计平均 ${tp.sessionAvgTokensPerSec} tok/s</span>` : ''}
          </div>
        `;
      } else if (tp.sessionEnded && tp.sessionAvgTokensPerSec !== null && tp.sessionAvgTokensPerSec !== undefined) {
        bannerEl.hidden = false;
        bannerEl.className = 'speed-banner ended';
        bannerEl.innerHTML = `
          <div class="speed-banner-left">
            ${iconSvg('check-circle', 'ui-icon-xs status-icon-brand')}
            <strong>会话已结束 · 平均生成速率 ${tp.sessionAvgTokensPerSec} tok/s</strong>
            <span>${esc(childNote.replace(/^ · /, '') || '本会话统计已完成')}</span>
          </div>
          <div class="speed-banner-right mono">
            <span>峰值 ${tp.peakTokensPerSec ?? '--'} tok/s</span>
            <span>· 已测 ${tp.measuredTurns} 轮</span>
            <span>· 输出 ${fmtCompact(tp.totalOutputTokensMeasured)} Token (${tp.totalDurationSecMeasured}s)</span>
          </div>
        `;
      } else {
        bannerEl.hidden = true;
        bannerEl.innerHTML = '';
      }
    }

    if (tp.isGenerating && tp.liveStartedAt && state.polling) {
      liveSpeedTimer = setInterval(() => updateLiveElapsedDom(tp.liveStartedAt), 1000);
    }
  }

  function cachePillClass(ratePct) {
    if (ratePct === null || ratePct === undefined) return '';
    if (ratePct >= 70) return 'good';
    if (ratePct >= 30) return 'warn';
    return 'info';
  }

  function renderCacheKpi(snap) {
    const rateEl = $('#kpi-cache-rate');
    const badgesEl = $('#kpi-cache-badges');
    const meterEl = $('#kpi-cache-meter');
    const subEl = $('#kpi-cache-sub');
    if (!rateEl || !badgesEl || !subEl) return;

    const hasCacheField = Boolean(snap && (snap.cache || (snap.kpis && 'cacheHitRatePct' in snap.kpis)));
    rateEl.classList.remove('compact-val');
    if (!hasCacheField) {
      rateEl.classList.add('compact-val');
      rateEl.textContent = '需重载插件';
      badgesEl.innerHTML = '<span class="kpi-pill warn">后端待重启</span>';
      if (meterEl) meterEl.innerHTML = renderBlockMeter(0, 14);
      subEl.textContent = '检测到旧版后台服务，请重启 AGY 或重载插件生效';
      return;
    }

    const cache = snap.cache || {};
    const ratePct = cache.cacheHitRatePct;
    if (ratePct !== null && ratePct !== undefined) {
      rateEl.textContent = `${ratePct.toFixed(1)}%`;
      const statusMeta = cache.status === 'high'
        ? { cls: 'good', label: '高效复用' }
        : (cache.status === 'medium' ? { cls: 'warn', label: '中等复用' } : { cls: 'info', label: '偏低/冷启' });
      const savedHtml = Number(cache.cacheSavedUsd || 0) > 0
        ? `<span class="kpi-pill good" title="按官方 API 公开单价估算的缓存节省费用">省 ${fmtMoney(cache.cacheSavedUsd, snap)}</span>`
        : '';
      badgesEl.innerHTML = `<span class="kpi-pill ${statusMeta.cls}">${statusMeta.label}</span>${savedHtml}`;
      if (meterEl) meterEl.innerHTML = renderBlockMeter(ratePct / 100, 14);
      subEl.textContent = `读 ${fmtCompact(cache.cacheReadTokens)} / 入 ${fmtCompact(cache.effectiveInputTokens)} · ${fmtInt(cache.hitTurns)}/${fmtInt(cache.totalTurns)} 轮`;
    } else {
      rateEl.classList.add('compact-val');
      rateEl.textContent = '暂无样本';
      badgesEl.innerHTML = '<span class="kpi-pill">等待输入</span>';
      if (meterEl) meterEl.innerHTML = renderBlockMeter(0, 14);
      subEl.textContent = '提示词缓存读取 / 总输入 Token';
    }
  }

  function renderModelsTable(container, models, snap) {
    if (!models || models.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无模型消耗数据</div>';
      return;
    }
    container.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>模型</th>
            <th data-numeric="true">请求</th>
            <th data-numeric="true">总 Token</th>
            <th data-numeric="true">缓存命中 / 节省</th>
            <th>官方 API 单价 ($/1M)</th>
            <th data-numeric="true">参考费用</th>
          </tr>
        </thead>
        <tbody>
          ${models.map((m) => {
            const hitCell = m.cacheHitRatePct !== null && m.cacheHitRatePct !== undefined
              ? `<span class="pill ${cachePillClass(m.cacheHitRatePct)}">${m.cacheHitRatePct.toFixed(1)}%</span><div class="hint mono nowrap">省 ${fmtMoney(m.cacheSavedUsd || 0, snap)}</div>`
              : '<span class="hint">-</span>';
            return `
            <tr>
              <td>
                <strong>${esc(m.label)}</strong>
                <div class="hint mono">${esc(m.model)}</div>
                ${m.unitPricing?.source ? `<div class="hint">${esc(m.unitPricing.source)}</div>` : ''}
              </td>
              <td data-numeric="true">${fmtInt(m.requests)}</td>
              <td data-numeric="true">${fmtCompact(m.totalTokens)}</td>
              <td data-numeric="true">${hitCell}</td>
              <td class="mono hint">入 $${Number(m.unitPricing?.inputPer1M ?? 0)} · 缓 $${Number(m.unitPricing?.cacheReadPer1M ?? 0)} · 出 $${Number(m.unitPricing?.outputPer1M ?? 0)}</td>
              <td data-numeric="true">${fmtMoney(m.costUsd, snap)}</td>
            </tr>
          `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  function renderMonitorTab(snap) {
    const calls = snap.callStream || [];
    const inFlight = snap.inFlight || [];

    const modelSel = $('#call-model-filter');
    const prevModel = state.callModel;
    const modelLabelById = new Map();
    for (const c of calls) {
      if (c.model && !modelLabelById.has(c.model)) {
        modelLabelById.set(c.model, c.modelLabel || c.model);
      }
    }
    const distinctModels = [...modelLabelById.keys()];
    modelSel.innerHTML = '<option value="">全部模型</option>' +
      distinctModels.map((m) => {
        const lbl = modelLabelById.get(m);
        const text = lbl && lbl !== m ? `${lbl} (${m})` : m;
        return `<option value="${esc(m)}">${esc(text)}</option>`;
      }).join('');
    if (prevModel && distinctModels.includes(prevModel)) modelSel.value = prevModel;

    $('#inflight-banner').innerHTML = inFlight.map((f) => `
      <div class="inflight-item">
        <span>${f.isSubSession ? '<span class="pill">子会话</span> ' : ''}${f.modelLabel ? `<span class="pill info">${esc(f.modelLabel)}</span> ` : ''}<strong>进行中调用</strong> · ${esc(f.conversationTitle)}（${esc(HOOK_EVENT_LABELS[f.hookEventName] || f.hookEventName || '模型调用中')}）</span>
        <span class="pill info">${esc(f.lastTool || '等待模型响应')} · ${f.elapsedSec !== null && f.elapsedSec !== undefined ? `${f.elapsedSec}s · ` : ''}${fmtTime(f.ts)}</span>
      </div>
    `).join('');

    const q = state.callSearch.trim().toLowerCase();
    const filtered = calls.filter((c) => {
      if (state.callModel && c.model !== state.callModel) return false;
      if (!q) return true;
      const toolText = (c.tools || []).map((t) => t.name).join(' ').toLowerCase();
      return (
        c.model.toLowerCase().includes(q) ||
        c.modelLabel.toLowerCase().includes(q) ||
        c.conversationTitle.toLowerCase().includes(q) ||
        (c.agentRole || '').toLowerCase().includes(q) ||
        toolText.includes(q)
      );
    });

    $('#call-stream-table').innerHTML = filtered.length
      ? `<table>
          <thead><tr><th>时间</th><th>会话 / 步骤</th><th>模型</th><th data-numeric="true">输入</th><th data-numeric="true">缓存命中</th><th data-numeric="true">输出</th><th data-numeric="true">速率</th><th data-numeric="true">参考费用</th><th>工具调用</th></tr></thead>
          <tbody>
            ${filtered.slice(0, 60).map((c) => {
              const hitHtml = c.cacheHitRatePct !== null && c.cacheHitRatePct !== undefined
                ? `<span class="pill ${cachePillClass(c.cacheHitRatePct)}" title="缓存读取 ${fmtInt(c.cacheReadTokens || 0)} / 新输入 ${fmtInt(c.freshInputTokens || 0)}">${c.cacheHitRatePct.toFixed(1)}%</span>`
                : '<span class="hint">-</span>';
              return `
              <tr>
                <td class="mono">${fmtTime(c.createdAt)}</td>
                <td>${c.isSubSession ? `<span class="pill info">${esc(c.agentRole || '子会话')}</span> ` : ''}${esc(c.conversationTitle)} <span class="hint mono">#${c.stepIndex}</span></td>
                <td>
                  <strong>${esc(c.modelLabel || c.model)}</strong>
                  ${c.modelLabel && c.modelLabel !== c.model ? `<div class="hint mono">${esc(c.model)}</div>` : ''}
                </td>
                <td data-numeric="true">${fmtCompact(c.inputTokens)}</td>
                <td class="mono" data-numeric="true">${hitHtml}</td>
                <td data-numeric="true">${fmtCompact(c.outputTokens)}</td>
                <td class="mono" data-numeric="true">${c.tokensPerSec !== null && c.tokensPerSec !== undefined ? `${c.tokensPerSec} tok/s` : '-'}</td>
                <td data-numeric="true">${fmtMoney(c.costUsd, snap)}</td>
                <td class="mono">${esc((c.tools || []).map((t) => t.name).join(', ') || '-')}</td>
              </tr>
            `;
            }).join('')}
          </tbody>
        </table>`
      : '<div class="empty-state">当前筛选条件下暂无模型调用记录</div>';

    renderOverviewCalls($('#overview-calls-preview'), calls, snap);

    const proc = snap.processes;
    if (proc) {
      const lm = proc.liveModel || null;
      const liveHintPart = lm?.label
        ? ` · 实时模型 ${lm.label}${lm.isGenerating ? ' (生成中)' : ''}`
        : '';
      $('#proc-summary-hint').textContent = `匹配 ${proc.processCount} 个进程 · 合计 ${proc.totalMemoryMB} MB${liveHintPart} · ${fmtTime(proc.sampledAt)}`;
      const liveModelPillHtml = lm?.label
        ? `<span class="pill ${lm.isGenerating ? 'good' : 'info'}" title="${esc(`原始 ID: ${lm.model || '-'} · 来源: ${lm.sourceLabel || lm.source || '-'}${lm.updatedAt ? ` · 更新于 ${fmtTime(lm.updatedAt)}` : ''}`)}">实时模型: ${esc(lm.label)}${lm.isGenerating ? ' · 生成中' : ''}</span>`
        : '';
      $('#self-health-pills').innerHTML = `
        ${liveModelPillHtml}
        <span class="pill info">插件 PID ${proc.self.pid}</span>
        <span class="pill">常驻内存 ${proc.self.rssMB} MB</span>
        <span class="pill">堆内存 ${proc.self.heapUsedMB} MB</span>
        <span class="pill">已运行 ${proc.self.uptimeSec} 秒</span>
        <span class="pill">${esc(proc.self.nodeVersion)}</span>
      `;
      $('#process-list-table').innerHTML = proc.processes.length
        ? `<table>
            <thead><tr><th>进程名</th><th data-numeric="true">PID</th><th>实时模型</th><th data-numeric="true">工作集内存</th><th data-numeric="true">CPU 时间</th></tr></thead>
            <tbody>
              ${proc.processes.map((p) => {
                const labels = Array.isArray(p.activeModelLabels) && p.activeModelLabels.length
                  ? p.activeModelLabels
                  : (p.activeModelLabel ? [p.activeModelLabel] : []);
                const raws = Array.isArray(p.activeModels) && p.activeModels.length
                  ? p.activeModels
                  : (p.activeModel ? [p.activeModel] : []);
                const modelCell = labels.length
                  ? `<span class="pill ${p.isGenerating ? 'good' : 'info'}" title="${esc(`原始 ID: ${raws.join(', ')}${p.modelSourceLabel ? ` · 来源: ${p.modelSourceLabel}` : ''}`)}">${esc(labels[0])}${labels.length > 1 ? ` +${labels.length - 1}` : ''}</span>`
                  : '<span class="hint">-</span>';
                return `
                <tr>
                  <td class="mono"><strong>${esc(p.name)}</strong></td>
                  <td class="mono" data-numeric="true">${p.pid}</td>
                  <td>${modelCell}</td>
                  <td class="mono" data-numeric="true">${p.memoryMB} MB</td>
                  <td class="mono" data-numeric="true">${p.cpuSec !== null ? `${p.cpuSec} 秒` : '-'}</td>
                </tr>
              `;
              }).join('')}
            </tbody>
          </table>`
        : '<div class="empty-state">当前未检测到匹配允许列表的活跃进程</div>';

      const pe = proc.proxyEnv;
      $('#proxy-env-box').innerHTML = `
        <div class="hint">${esc(pe.complianceNote)}</div>
        ${lm?.provenanceNote ? `<div class="hint" style="margin-block-start:4px">${esc(lm.provenanceNote)}</div>` : ''}
        ${pe.entries.length
          ? pe.entries.map((e) => `<div class="proxy-row"><span class="mono"><strong>${esc(e.name)}</strong></span><span class="mono">${esc(e.value)}</span></div>`).join('')
          : '<div class="hint">当前进程未配置 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY 环境变量</div>'}
      `;
    }

    const hs = snap.hooksSummary || { totalEvents: 0, recentEvents: [] };
    $('#hook-events-hint').textContent = `累计 ${hs.totalEvents} 条事件`;
    $('#hooks-recent-list').innerHTML = hs.recentEvents.length
      ? hs.recentEvents.slice(0, 8).map((ev) => {
          const evModelText = ev.modelLabel || ev.modelName || '';
          const evModelPill = evModelText
            ? ` <span class="pill" title="${esc(ev.modelName || evModelText)}">${esc(evModelText)}</span>`
            : '';
          return `
          <div class="hook-row">
            <span class="mono"><strong>${esc(HOOK_EVENT_LABELS[ev.hookEventName] || ev.hookEventName)}</strong> ${ev.toolName ? `(${esc(ev.toolName)})` : ''}${evModelPill}</span>
            <span class="mono hint">${fmtTime(ev.ts)}</span>
          </div>
        `;
        }).join('')
      : '<div class="empty-state">暂无被动生命周期事件记录</div>';
  }

  function renderHeatmaps(snap) {
    const ins = snap.heatmaps.insights || {};
    $('#heatmap-insights').innerHTML = `
      <div class="insight-box"><div class="lbl">84 天活跃天数</div><div class="val">${ins.activeDays || 0} / ${ins.totalDays || 84}</div></div>
      <div class="insight-box"><div class="lbl">当前连续活跃</div><div class="val">${ins.currentStreakDays || 0} 天</div></div>
      <div class="insight-box"><div class="lbl">活跃日均请求</div><div class="val">${ins.avgDailyRequests || 0} 次</div></div>
      <div class="insight-box"><div class="lbl">高峰时段</div><div class="val">${esc(ins.peakHourLabel || '暂无')}</div></div>
    `;
    const peakPill = $('#heatmap-peak-pill');
    if (peakPill) {
      peakPill.innerHTML = `${iconSvg('sparkles', 'ui-icon-xs')}<span>高峰时段: ${esc(ins.peakHourLabel || '暂无')}</span>`;
    }

    const metric = state.heatmapMetric;
    const daily = snap.heatmaps.daily || [];
    const rawMaxDaily = daily.reduce((mx, d) => Math.max(mx, Number(d[metric] || 0)), 0);
    const maxDaily = Math.max(0.00001, rawMaxDaily);

    const firstWeekday = daily[0]?.weekday ?? 0;
    const cells = [];
    for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
    for (const d of daily) cells.push(d);

    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) {
      weeks.push(cells.slice(i, i + 7));
    }

    const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
    let dailyHtml = `<div class="heatmap-grid" style="grid-template-columns: 28px repeat(${weeks.length}, 1fr);">`;
    for (let row = 0; row < 7; row += 1) {
      dailyHtml += `<div class="matrix-label">${dayNames[row]}</div>`;
      for (let col = 0; col < weeks.length; col += 1) {
        const cell = weeks[col][row];
        if (!cell) {
          dailyHtml += '<div></div>';
        } else {
          const val = Number(cell[metric] || 0);
          const ratio = val <= 0 ? 0 : Math.min(1, val / maxDaily);
          const lvl = val <= 0 ? 0 : Math.min(4, Math.ceil(ratio * 4));
          const pct = val <= 0 ? 0 : Math.round(14 + Math.pow(ratio, 0.72) * 86);
          const tip = `${cell.date} (周${dayNames[cell.weekday]})<br>请求: ${fmtInt(cell.requests)} 次<br>Token: ${fmtInt(cell.tokens)}<br>参考费用: ${fmtMoney(cell.costUsd, snap)}`;
          dailyHtml += `<div class="heat-cell" data-level="${lvl}"${val > 0 ? ` data-active="1" style="--heat-pct:${pct}%"` : ''} data-tip="${esc(tip)}"></div>`;
        }
      }
    }
    dailyHtml += '</div>';
    dailyHtml += `
      <div class="heat-legend">
        <span class="mono">0</span>
        <div class="heat-cell" data-level="0"></div>
        <div class="heat-cell" data-level="1"></div>
        <div class="heat-cell" data-level="2"></div>
        <div class="heat-cell" data-level="3"></div>
        <div class="heat-cell" data-level="4"></div>
        <span class="mono">近 84 天 · ${esc(formatHeatPeak(metric, rawMaxDaily, snap))}</span>
      </div>
    `;
    $('#daily-heatmap-wrap').innerHTML = dailyHtml;

    const matrix = snap.heatmaps.hourlyMatrix || [];
    let maxCell = 0.00001;
    for (const r of matrix) {
      for (const c of r) maxCell = Math.max(maxCell, Number(c[metric] || 0));
    }

    let mHtml = '<div class="matrix-grid"><div></div>';
    for (let h = 0; h < 24; h += 1) {
      mHtml += `<div class="matrix-label">${String(h).padStart(2, '0')}</div>`;
    }
    for (let w = 0; w < 7; w += 1) {
      mHtml += `<div class="matrix-label">周${dayNames[w]}</div>`;
      for (let h = 0; h < 24; h += 1) {
        const cell = matrix[w]?.[h] || { requests: 0, tokens: 0, costUsd: 0 };
        const val = Number(cell[metric] || 0);
        const ratio = val <= 0 ? 0 : Math.min(1, val / maxCell);
        const lvl = val <= 0 ? 0 : Math.min(4, Math.ceil(ratio * 4));
        const pct = val <= 0 ? 0 : Math.round(14 + Math.pow(ratio, 0.72) * 86);
        const tip = `周${dayNames[w]} ${String(h).padStart(2, '0')}:00-${String(h).padStart(2, '0')}:59<br>请求: ${fmtInt(cell.requests)} 次<br>Token: ${fmtInt(cell.tokens)}<br>参考费用: ${fmtMoney(cell.costUsd, snap)}`;
        mHtml += `<div class="heat-cell" data-level="${lvl}"${val > 0 ? ` data-active="1" style="--heat-pct:${pct}%"` : ''} data-tip="${esc(tip)}"></div>`;
      }
    }
    mHtml += '</div>';
    $('#hourly-matrix-wrap').innerHTML = mHtml;

    $$('#panel-heatmap .heat-cell[data-tip]').forEach((el) => {
      el.addEventListener('mousemove', (ev) => showTooltip(ev, el.getAttribute('data-tip')));
      el.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderCostConvsList(snap) {
    const convs = [...(snap.conversations || [])].sort((a, b) => b.totalCostUsd - a.totalCostUsd).slice(0, 12);
    const box = $('#cost-convs-table');
    if (!box) return;
    box.innerHTML = convs.length
      ? convs.map((c, idx) => {
          const hasChildren = (c.children || []).length > 0;
          const isExpanded = hasChildren && state.expandedCostConvs.has(c.id);
          const subSummary = hasChildren
            ? ` · 含 ${c.childCount} 子会话 (${fmtCompact(c.childrenTokens)})`
            : '';
          const expandBtn = hasChildren
            ? `<button type="button" class="subsession-expand-btn" data-expand-conv="${esc(c.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">${isExpanded ? '收起子会话 ▴' : `子会话 (${c.childCount}) ▾`}</button>`
            : '';
          const childrenHtml = isExpanded
            ? `<div class="cost-sub-list">${c.children.map((ch) => `
                <div class="cost-sub-row">
                  <div class="compact-text">
                    <div class="compact-title">${ch.role ? `<span class="pill">${esc(ch.role)}</span> ` : ''}${esc(ch.title)}</div>
                    <div class="compact-sub mono">${fmtInt(ch.requestCount)} 轮 · ${fmtCompact(ch.totalTokens)} Token (${ch.sharePct}%)</div>
                  </div>
                  <div class="compact-right mono"><strong>${fmtMoney(ch.totalCostUsd, snap)}</strong></div>
                </div>
              `).join('')}</div>`
            : '';
          const cacheNote = c.cacheHitRatePct !== null && c.cacheHitRatePct !== undefined
            ? ` · 缓存 ${c.cacheHitRatePct}%`
            : '';
          return `
            <div class="compact-row clickable conv-row" data-conv="${esc(c.id)}">
              <div class="compact-left">
                <span class="compact-badge mono">${idx + 1}</span>
                <div class="compact-text">
                  <div class="compact-title">${esc(c.title)}</div>
                  <div class="compact-sub mono">${fmtInt(c.requestCount)} 次请求 · ${fmtCompact(c.totalTokens)} Token${esc(cacheNote)}${esc(subSummary)}</div>
                </div>
              </div>
              <div class="compact-right mono">
                ${expandBtn}
                <strong>${fmtMoney(c.totalCostUsd, snap)}</strong>
              </div>
            </div>
            ${childrenHtml}
          `;
        }).join('')
      : '<div class="empty-state">暂无会话数据</div>';

    $$('.subsession-expand-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const cid = btn.dataset.expandConv;
        if (!cid) return;
        if (state.expandedCostConvs.has(cid)) state.expandedCostConvs.delete(cid);
        else state.expandedCostConvs.add(cid);
        renderCostConvsList(snap);
      });
    });

    $$('.conv-row').forEach((row) => {
      row.addEventListener('click', () => {
        state.conversationId = row.getAttribute('data-conv') || '';
        state.scope = 'current';
        state.etag = '';
        syncControls();
        fetchTelemetry(true);
      });
    });
  }

  function renderCostTab(snap) {
    renderDailyCostChart($('#cost-daily-chart'), snap.dailyTrend, snap);
    renderModelsTable($('#cost-models-table'), snap.models, snap);
    renderCostConvsList(snap);

    const alerts = snap.quota?.rateLimitEvents || [];
    $('#rate-limit-list').innerHTML = alerts.length
      ? alerts.map((a) => `
          <div class="step-item">
            <div>
              <strong>${esc(ALERT_SOURCE_LABELS[a.source] || a.source)}</strong> <span class="hint mono">${fmtTime(a.createdAt)}</span>
              <div class="hint">${esc(a.excerpt)}</div>
            </div>
            <span class="pill bad">告警</span>
          </div>
        `).join('')
      : '<div class="empty-state">未发现 429 / 配额 / 预算超限告警</div>';
  }

  function renderTabContent(tabName, snap) {
    if (!snap) return;
    if (tabName === 'overview') {
      renderSubsessionBreakdown(snap);
      renderOverviewCalls($('#overview-calls-preview'), snap.callStream || [], snap);
      renderDailyTrendChart($('#overview-trend-chart'), snap.dailyTrend, snap);
      renderOverviewHeatmap(snap);
      renderQuotaBars($('#overview-quota-bars'), snap.quota, snap);
      renderOverviewModels($('#overview-models-table'), snap.models, snap);
      state.renderedTabs.add('overview');
    } else if (tabName === 'monitor') {
      renderMonitorTab(snap);
      state.renderedTabs.add('monitor');
    } else if (tabName === 'heatmap') {
      renderHeatmaps(snap);
      state.renderedTabs.add('heatmap');
    } else if (tabName === 'cost') {
      renderCostTab(snap);
      state.renderedTabs.add('cost');
    }
  }

  function persistSnapshotCache(snap) {
    try {
      const compact = {
        ...snap,
        callStream: (snap.callStream || []).slice(0, 30),
        hooksSummary: snap.hooksSummary
          ? {
              totalEvents: snap.hooksSummary.totalEvents,
              activeSessions: snap.hooksSummary.activeSessions,
              recentEvents: (snap.hooksSummary.recentEvents || []).slice(0, 8),
            }
          : undefined,
      };
      localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify({
        ts: Date.now(),
        scope: state.scope,
        range: state.range,
        snapshot: compact,
      }));
    } catch {
      // Ignore storage quota or iframe restrictions
    }
  }

  function hydrateCachedSnapshot() {
    try {
      const raw = localStorage.getItem(SNAPSHOT_CACHE_KEY);
      if (!raw) return;
      const entry = JSON.parse(raw);
      if (!entry || !entry.snapshot || !entry.snapshot.kpis || !entry.snapshot.config) return;
      if (Date.now() - Number(entry.ts || 0) > 24 * 60 * 60 * 1000) return;
      if (entry.scope !== state.scope || entry.range !== state.range) return;
      renderSnapshot(entry.snapshot, { fromCache: true });
    } catch {
      // Ignore malformed cached snapshot
    }
  }

  function renderSnapshot(snap, opts = {}) {
    state.snapshot = snap;
    state.renderedTabs.clear();
    if (!state.currency) state.currency = snap.config.currency;
    if (!state.themeModeLoaded && snap.config?.themeMode) {
      applyThemeMode(snap.config.themeMode, true);
    }
    if (!state.themeColor && snap.config?.themeColor) {
      applyThemeColor(snap.config.themeColor);
    }
    if (!state.conversationId && snap.meta.activeConversationId) {
      state.conversationId = snap.meta.activeConversationId;
    }

    const select = $('#conv-select');
    const currentVal = state.conversationId || snap.meta.activeConversationId;
    select.innerHTML = (snap.conversations || []).map((c) => {
      const childTag = c.childCount > 0 ? ` · ${c.childCount}子` : '';
      const rawTitle = String(c.title || '');
      const shortTitle = rawTitle.length > 22 ? `${rawTitle.slice(0, 21)}…` : rawTitle;
      const modelHint = c.latestModelLabel ? ` · ${c.latestModelLabel}` : '';
      return `<option value="${esc(c.id)}" title="${esc(rawTitle + modelHint)}">${esc(shortTitle)} (${c.requestCount}轮${childTag})</option>`;
    }).join('') || '<option value="">未发现本地会话</option>';
    if (currentVal) select.value = currentVal;

    const modelPill = $('#active-model-pill');
    if (modelPill) {
      const procLive = snap.processes?.liveModel || null;
      const liveLabel = snap.meta?.activeModelLabel || snap.activeSession?.latestModelLabel || procLive?.label || '';
      const liveRaw = snap.meta?.activeModel || snap.activeSession?.latestModel || procLive?.model || '';
      const liveSource = snap.meta?.activeModelSourceLabel || procLive?.sourceLabel || '';
      if (liveLabel) {
        modelPill.hidden = false;
        modelPill.textContent = `当前模型: ${liveLabel}`;
        const detailParts = [
          liveRaw && liveRaw !== liveLabel ? `原始 ID: ${liveRaw}` : liveLabel,
          liveSource ? `来源: ${liveSource}` : '',
        ].filter(Boolean);
        modelPill.title = `实时识别模型 (${detailParts.join(' · ')})`;
      } else {
        modelPill.hidden = true;
        modelPill.textContent = '';
      }
    }

    $('#meta-summary').textContent = opts.fromCache
      ? `主会话 ${snap.meta.conversationCount} · 同步中...`
      : `主会话 ${snap.meta.conversationCount} · ${fmtTime(snap.meta.generatedAt)}`;

    const k = snap.kpis;
    const activeSess = snap.activeSession;
    const hasChildren = Boolean(activeSess && activeSess.childrenTotal?.count > 0);
    $('#kpi-tokens').textContent = fmtCompact(k.totalTokens);
    $('#kpi-tokens-sub').textContent = hasChildren && state.scope === 'current'
      ? `主会话 ${fmtCompact(activeSess.own.totalTokens)} + ${activeSess.childrenTotal.count} 子会话 ${fmtCompact(activeSess.childrenTotal.totalTokens)}`
      : `共 ${fmtInt(k.requests)} 次请求 · 均次 ${fmtCompact(k.avgTokensPerCall)}`;
    $('#kpi-token-pills').innerHTML = `
      <span class="pill info">入 ${fmtCompact(k.inputTokens)}</span>
      <span class="pill good">出 ${fmtCompact(k.outputTokens)}</span>
      ${hasChildren && state.scope === 'current'
        ? `<button type="button" class="pill info clickable-pill" id="kpi-subsession-jump" title="查看主会话与子会话 Token 归属明细">含 ${activeSess.childrenTotal.count} 子会话 ▾</button>`
        : ''}
    `;
    on('#kpi-subsession-jump', 'click', () => {
      $('#subsession-breakdown-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    renderCacheKpi(snap);
    renderThroughputKpiAndBanner(snap);

    $('#kpi-cost').textContent = fmtMoney(k.totalCostUsd, snap);
    const savedHint = Number(k.cacheSavedUsd || 0) > 0
      ? ` · 缓存省 ${fmtMoney(k.cacheSavedUsd, snap)}`
      : '';
    $('#kpi-cost-sub').textContent = `均次约 ${fmtMoney(k.avgCostPerCallUsd, snap)}${savedHint}`;
    $('#kpi-cost-badge').innerHTML = `<span class="pill">官方 API 参考估算</span>`;

    const procCount = snap.processes?.processCount ?? 0;
    $('#kpi-monitor').textContent = `${k.activeCallCount} 活跃 / ${procCount} 进程`;
    $('#kpi-monitor-sub').textContent = `近 5 分钟 ${k.recentCallCount} 次调用 · 进程内存 ${snap.processes?.totalMemoryMB ?? 0} MB`;

    const monitorBadge = $('#nav-badge-monitor');
    if (monitorBadge) {
      monitorBadge.textContent = String(procCount);
    }

    // Render active tab immediately; other tabs render lazily on demand for fast first paint
    renderTabContent(state.activeTab, snap);
    syncControls();
    if (!opts.fromCache) {
      persistSnapshotCache(snap);
    }
  }

  function syncControls() {
    $$('#scope-group button').forEach((b) => b.classList.toggle('active', b.dataset.scope === state.scope));
    $$('#range-group button').forEach((b) => b.classList.toggle('active', b.dataset.range === state.range));
    $$('#heatmap-metric-group button').forEach((b) => b.classList.toggle('active', b.dataset.metric === state.heatmapMetric));
    const overviewMetricSel = $('#overview-heatmap-metric');
    if (overviewMetricSel) overviewMetricSel.value = state.heatmapMetric;
    const curCode = state.currency || state.snapshot?.config?.currency || 'USD';
    $('#currency-btn').textContent = curCode === 'CNY' ? '人民币 (¥)' : '美元 ($)';
    $('#poll-btn').textContent = state.polling ? '暂停' : '恢复';
    $('#live-dot').classList.toggle('active', state.polling);
    $('#live-label').textContent = state.polling ? '实时监测 · 2秒' : '已暂停刷新';
  }

  async function fetchTelemetry(force = false) {
    const qs = new URLSearchParams({
      scope: state.scope,
      range: state.range,
    });
    if (state.conversationId) qs.set('conversationId', state.conversationId);
    if (!force && state.etag) qs.set('etag', state.etag);

    try {
      const init = force ? { method: 'GET' } : { method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' } };
      const resp = await sidecarFetch(`/api/telemetry?${qs.toString()}`, init);
      if (!resp.ok) {
        $('#meta-summary').textContent = `接口响应异常 (${resp.status})`;
        return;
      }
      const data = await resp.json();
      if (data.etag) state.etag = data.etag;
      if (data.unchanged) {
        $('#meta-summary').textContent = `主会话 ${state.snapshot?.meta?.conversationCount || 0} · ${fmtTime(data.generatedAt)}`;
        return;
      }
      if (data && data.kpis && data.config) {
        renderSnapshot(data);
      } else {
        $('#meta-summary').textContent = '返回数据结构异常';
      }
    } catch (err) {
      $('#meta-summary').textContent = `连接监测服务失败: ${err?.message || '未知错误'}`;
    }
  }

  async function fetchProxyStatus(forceForm = false, refresh = false) {
    try {
      const url = refresh ? '/api/proxy/status?refresh=1' : '/api/proxy/status';
      const resp = await sidecarFetch(url);
      if (!resp.ok) return;
      const data = await resp.json();
      state.proxyStatus = data;
      renderProxyTab(data, forceForm);
    } catch {
      // Keep existing proxy panel state
    }
  }

  function renderProxyScriptPreview() {
    const scripts = state.proxyStatus?.scripts || [];
    const chosen = scripts.find((s) => s.name === state.selectedScript) || scripts[0];
    if (!chosen) return;
    state.selectedScript = chosen.name;
    $('#proxy-script-desc').textContent = chosen.description || '';
    $('#proxy-script-preview').textContent = chosen.content || '';
  }

  function syncProxyPill(data) {
    const pill = $('#topbar-proxy-pill');
    const navDot = $('#nav-badge-proxy');
    const isOn = Boolean(data?.enabled || data?.overallStatus === 'ready');
    if (navDot) navDot.classList.toggle('on', isOn);
    if (!pill || !data) return;
    pill.classList.toggle('on', isOn);
    if (data.overallStatus === 'ready') {
      pill.textContent = `免 TUN: 已生效 (${data.config?.port || 7890})`;
    } else if (data.restartRequired) {
      pill.textContent = '免 TUN: 待完全重启 AGY';
    } else if (data.enabled) {
      pill.textContent = `免 TUN: 已开启 (${data.config?.port || 7890})`;
    } else {
      pill.textContent = '免 TUN: 未开启';
    }
  }

  function renderProxyTab(data, forceForm = false) {
    if (!data) return;
    syncProxyPill(data);
    const toggleEl = $('#proxy-master-toggle');
    if (toggleEl) {
      toggleEl.checked = Boolean(data.enabled);
    }
    const switchDesc = $('#proxy-switch-desc');
    if (switchDesc) {
      if (data.enabled && data.checks?.userEnvPersisted && !data.checks.userEnvPersisted.ok) {
        switchDesc.textContent = `检测到 ${data.checks.userEnvPersisted.detail}；请点击右侧「重新写入环境变量」修复`;
      } else if (data.restartRequired) {
        switchDesc.textContent = `已写入用户级代理环境变量 (${data.proxyUrl})，请完全退出 Antigravity（含托盘图标）后重新打开使其生效`;
      } else if (data.enabled) {
        switchDesc.textContent = `已开启免 TUN 代理 (${data.proxyUrl})，当前进程与用户级环境变量均已就绪`;
      } else {
        switchDesc.textContent = '未开启免 TUN 代理；打开右侧开关即可一键写入标准代理环境变量并生成启动器';
      }
    }

    const banner = $('#proxy-restart-banner');
    if (banner) {
      if (data.lastError) {
        banner.hidden = false;
        banner.classList.add('error');
        banner.innerHTML = `${iconSvg('x-circle', 'ui-icon status-icon-bad')}<div><strong>免 TUN 操作失败：</strong>${esc(data.lastError)}</div>`;
      } else if (data.restartRequired) {
        banner.hidden = false;
        banner.classList.remove('error');
        banner.innerHTML = `${iconSvg('alert-triangle', 'ui-icon status-icon-warn')}<div><strong>已写入用户级环境变量（含 <code>HTTPS_PROXY=${esc(data.proxyUrl)}</code>），但当前 Antigravity 进程启动于设置之前。</strong><br>请<strong>完全退出 Antigravity（包括右下角系统托盘图标）后重新打开</strong>；否则 Electron 单实例机制会复用旧进程环境，导致代理不生效。</div>`;
      } else if (data.enabled && data.checks?.userEnvPersisted && !data.checks.userEnvPersisted.ok) {
        banner.hidden = false;
        banner.classList.remove('error');
        banner.innerHTML = `${iconSvg('alert-triangle', 'ui-icon status-icon-warn')}<div><strong>用户级环境变量写入不完整：</strong>${esc(data.checks.userEnvPersisted.detail)}。请点击上方「重新写入环境变量」完成落盘。</div>`;
      } else {
        banner.classList.remove('error');
        banner.hidden = true;
        banner.textContent = '';
      }
    }

    const badgeMap = {
      ready: { icon: 'check-circle', cls: 'status-icon-good', text: '免 TUN 代理环境已就绪' },
      partial: { icon: 'alert-triangle', cls: 'status-icon-warn', text: '部分就绪（请确认启动器环境变量与 NO_PROXY）' },
      idle: { icon: 'info', cls: '', text: '尚未启用本地代理或未继承环境变量' },
    };
    const badgeInfo = badgeMap[data.overallStatus] || { icon: 'info', cls: '', text: data.overallStatus || '检测中' };
    $('#proxy-overall-badge').innerHTML = `${iconSvg(badgeInfo.icon, `ui-icon-xs ${badgeInfo.cls}`)}<span>${esc(badgeInfo.text)}</span>`;

    const checks = Object.values(data.checks || {});
    $('#proxy-checks-grid').innerHTML = checks.map((c) => `
      <div class="check-item ${c.ok ? 'ok' : 'warn'}">
        <div class="quota-row-top">
          ${iconSvg(c.ok ? 'check-circle' : 'alert-triangle', `ui-icon-xs ${c.ok ? 'status-icon-good' : 'status-icon-warn'}`)}
          <strong>${esc(c.label)}</strong>
        </div>
        <div class="hint">${esc(c.detail)}</div>
      </div>
    `).join('');

    const ports = data.detectedPorts || [];
    $('#proxy-detected-ports').innerHTML = ports.length
      ? ports.map((p) => `
          <button type="button" class="ui-btn proxy-port-pill" data-scheme="${esc(p.scheme)}" data-port="${p.port}">
            填入 127.0.0.1:${p.port} · ${esc(p.label)} (${p.latencyMs}ms)
          </button>
        `).join('')
      : '<span class="hint">未探测到常见默认本地代理端口（7890 / 7897 / 10808 / 10809 / 1080 / 20171），请确保代理客户端已开启并在下方手动填写。</span>';

    $$('.proxy-port-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const form = $('#proxy-form');
        form.scheme.value = btn.dataset.scheme || 'http';
        form.host.value = '127.0.0.1';
        form.port.value = btn.dataset.port || '7890';
        $('#proxy-action-status').textContent = `已填入 127.0.0.1:${form.port.value}，可点击“测试代理与 Google API 隧道”或“保存并生成启动器”`;
      });
    });

    const form = $('#proxy-form');
    if (forceForm || !form.contains(document.activeElement)) {
      const cfg = data.config || {};
      form.scheme.value = cfg.scheme || 'http';
      form.host.value = cfg.host || '127.0.0.1';
      form.port.value = cfg.port || 7890;
      form.bypassList.value = cfg.bypassList || 'localhost,127.0.0.1,::1';
      form.agyExecutablePath.value = cfg.agyExecutablePath || '';
    }

    const sel = $('#proxy-script-select');
    const scripts = data.scripts || [];
    sel.innerHTML = scripts.map((s) => `<option value="${esc(s.name)}">${esc(s.label)}</option>`).join('');
    if (scripts.some((s) => s.name === state.selectedScript)) {
      sel.value = state.selectedScript;
    }
    renderProxyScriptPreview();

    $('#proxy-launchers-dir').textContent = data.launchersDir
      ? `本地脚本输出目录: ${data.launchersDir}`
      : '';
  }

  function bindEvents() {
    $$('#tab-nav button').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab, true));
    });

    on('#topbar-proxy-pill', 'click', () => switchTab('proxy', true));
    on('#kpi-monitor-card', 'click', () => switchTab('monitor', true));
    on('#kpi-monitor-card', 'keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        switchTab('monitor', true);
      }
    });

    on('#conv-select', 'change', (ev) => {
      state.conversationId = ev.target.value;
      state.etag = '';
      fetchTelemetry(true);
    });

    $$('#scope-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scope = btn.dataset.scope;
        state.etag = '';
        syncControls();
        fetchTelemetry(true);
      });
    });

    $$('#range-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.range = btn.dataset.range;
        state.etag = '';
        syncControls();
        fetchTelemetry(true);
      });
    });

    $$('#heatmap-metric-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.heatmapMetric = btn.dataset.metric;
        syncControls();
        if (state.snapshot) {
          renderOverviewHeatmap(state.snapshot);
          renderHeatmaps(state.snapshot);
        }
      });
    });

    on('#overview-heatmap-metric', 'change', (ev) => {
      state.heatmapMetric = ev.target.value || 'requests';
      syncControls();
      if (state.snapshot) {
        renderOverviewHeatmap(state.snapshot);
        renderHeatmaps(state.snapshot);
      }
    });

    on('#call-search', 'input', (ev) => {
      state.callSearch = ev.target.value;
      if (state.snapshot) renderMonitorTab(state.snapshot);
    });

    on('#call-model-filter', 'change', (ev) => {
      state.callModel = ev.target.value;
      if (state.snapshot) renderMonitorTab(state.snapshot);
    });

    on('#currency-btn', 'click', async () => {
      const cur = state.currency || state.snapshot?.config?.currency || 'USD';
      const nextCurrency = cur === 'USD' ? 'CNY' : 'USD';
      state.currency = nextCurrency;
      syncControls();
      if (state.snapshot) renderSnapshot(state.snapshot);
      try {
        await sidecarFetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currency: nextCurrency }),
        });
      } catch {
        // Keep UI state even if background persistence fails
      }
    });

    on('#poll-btn', 'click', () => {
      state.polling = !state.polling;
      syncControls();
    });

    on('#refresh-btn', 'click', () => fetchTelemetry(true));

    on('#export-btn', 'click', async () => {
      const qs = new URLSearchParams({
        format: 'csv',
        scope: state.scope,
        range: state.range,
      });
      if (state.conversationId) qs.set('conversationId', state.conversationId);
      const resp = await sidecarFetch(`/api/export?${qs.toString()}`);
      if (!resp.ok) return;
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `agy-telemetry-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    async function applyProxyToggle(desired) {
      const toggle = $('#proxy-master-toggle');
      const reapplyBtn = $('#proxy-reapply-btn');
      const form = $('#proxy-form');
      if (toggle) toggle.disabled = true;
      if (reapplyBtn) reapplyBtn.disabled = true;

      let scheme = form?.scheme?.value || 'http';
      let host = form?.host?.value || '127.0.0.1';
      let port = Number(form?.port?.value || 7890);

      const detected = state.proxyStatus?.detectedPorts || [];
      const currentReachable = state.proxyStatus?.reachability?.ok;
      if (desired && !currentReachable && detected.length > 0 && Number(port) === 7890 && !detected.some((p) => p.port === 7890)) {
        scheme = detected[0].scheme;
        host = detected[0].host;
        port = detected[0].port;
        if (form) {
          form.scheme.value = scheme;
          form.host.value = host;
          form.port.value = port;
        }
      }

      $('#proxy-switch-desc').textContent = desired ? '正在写入并校验免 TUN 代理环境变量...' : '正在关闭免 TUN 代理并清理环境变量...';

      try {
        const resp = await sidecarFetch('/api/proxy/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: desired,
            scheme,
            host,
            port,
            bypassList: form?.bypassList?.value,
            agyExecutablePath: form?.agyExecutablePath?.value,
          }),
        });
        if (!resp.ok) {
          if (toggle) toggle.checked = !desired;
          $('#proxy-switch-desc').textContent = `切换失败 (${resp.status})`;
          return;
        }
        let res = await resp.json();
        let tries = 0;
        while (res.pending && res.jobId && tries < 60) {
          tries += 1;
          await new Promise((r) => setTimeout(r, 150));
          const pollResp = await sidecarFetch(`/api/proxy/toggle?jobId=${encodeURIComponent(res.jobId)}`);
          if (!pollResp.ok) break;
          res = await pollResp.json();
        }
        $('#proxy-switch-desc').textContent = res.message || (desired ? '免 TUN 代理已开启' : '免 TUN 代理已关闭');
        $('#proxy-action-status').textContent = res.message || '';
        if (!res.ok) {
          if (toggle) toggle.checked = Boolean(res.enabled);
          const banner = $('#proxy-restart-banner');
          if (banner) {
            banner.hidden = false;
            banner.classList.add('error');
            banner.innerHTML = `${iconSvg('x-circle', 'ui-icon status-icon-bad')}<div><strong>免 TUN 操作失败：</strong>${esc(res.message || '环境变量写入失败')}</div>`;
          }
        }
        await fetchProxyStatus(true, true);
        setTimeout(() => fetchProxyStatus(false, false), 600);
      } catch {
        if (toggle) toggle.checked = !desired;
        $('#proxy-switch-desc').textContent = '切换失败，请重试';
      } finally {
        if (toggle) toggle.disabled = false;
        if (reapplyBtn) reapplyBtn.disabled = false;
      }
    }

    on('#proxy-master-toggle', 'change', (ev) => {
      void applyProxyToggle(Boolean(ev.target.checked));
    });

    on('#proxy-reapply-btn', 'click', () => {
      const toggle = $('#proxy-master-toggle');
      if (toggle) toggle.checked = true;
      void applyProxyToggle(true);
    });

    on('#proxy-launch-btn', 'click', async () => {
      const form = $('#proxy-form');
      $('#proxy-action-status').textContent = '正在通过外部合规启动器拉起 Antigravity...';
      const resp = await sidecarFetch('/api/proxy/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheme: form?.scheme?.value || 'http',
          host: form?.host?.value || '127.0.0.1',
          port: Number(form?.port?.value || 7890),
          bypassList: form?.bypassList?.value,
          agyExecutablePath: form?.agyExecutablePath?.value,
        }),
      });
      if (resp.ok) {
        const res = await resp.json();
        $('#proxy-action-status').textContent = res.message || '已拉起代理会话';
      }
    });

    on('#proxy-rescan-btn', 'click', () => {
      fetchProxyStatus(false, true);
      setTimeout(() => fetchProxyStatus(false, false), 650);
    });

    on('#proxy-script-select', 'change', (ev) => {
      state.selectedScript = ev.target.value;
      renderProxyScriptPreview();
    });

    on('#proxy-test-btn', 'click', async () => {
      const form = $('#proxy-form');
      $('#proxy-test-result').textContent = '正在测试代理端口与 Google API CONNECT 隧道...';
      const resp = await sidecarFetch('/api/proxy/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheme: form.scheme.value,
          host: form.host.value,
          port: Number(form.port.value),
          verifyTunnel: true,
        }),
      });
      if (!resp.ok) {
        $('#proxy-test-result').textContent = `测试请求失败 (${resp.status})`;
        return;
      }
      let res = await resp.json();
      let tries = 0;
      while (res.pending && res.testId && tries < 35) {
        tries += 1;
        await new Promise((r) => setTimeout(r, 150));
        const pollResp = await sidecarFetch(`/api/proxy/test?testId=${encodeURIComponent(res.testId)}`);
        if (!pollResp.ok) break;
        res = await pollResp.json();
      }
      const testResultEl = $('#proxy-test-result');
      testResultEl.style.display = 'flex';
      testResultEl.style.alignItems = 'center';
      testResultEl.style.gap = '6px';
      if (res.ok && res.tunnelOk === true) {
        testResultEl.innerHTML = `${iconSvg('check-circle', 'ui-icon-xs status-icon-good')}<span>TCP ${res.latencyMs}ms · Google API CONNECT 隧道 200 OK (${esc(res.target)})</span>`;
      } else if (res.ok) {
        testResultEl.innerHTML = `${iconSvg('check-circle', 'ui-icon-xs status-icon-good')}<span>${esc(res.tunnelStatus || `${res.proxyUrl} 可达`)} (${res.latencyMs}ms)</span>`;
      } else {
        testResultEl.innerHTML = `${iconSvg('x-circle', 'ui-icon-xs status-icon-bad')}<span>连接失败：${esc(res.proxyUrl)} (${esc(res.error || '不可达')})</span>`;
      }
    });

    on('#proxy-form', 'submit', async (ev) => {
      ev.preventDefault();
      const form = ev.target;
      const payload = {
        scheme: form.scheme.value,
        host: form.host.value,
        port: Number(form.port.value),
        bypassList: form.bypassList.value,
        agyExecutablePath: form.agyExecutablePath.value,
      };
      const resp = await sidecarFetch('/api/proxy/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = await resp.json();
        $('#proxy-action-status').textContent = `已保存配置并在 ${data.dir} 生成 ${data.files.length} 个启动器脚本`;
        await fetchProxyStatus(true, true);
        setTimeout(() => fetchProxyStatus(false, false), 500);
      }
    });

    on('#proxy-copy-btn', 'click', async () => {
      const text = $('#proxy-script-preview').textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        $('#proxy-action-status').textContent = `已复制 ${state.selectedScript} 到剪贴板`;
      } catch {
        $('#proxy-action-status').textContent = '当前环境不支持剪贴板写入，请使用“下载脚本”或手动框选复制';
      }
    });

    on('#proxy-download-btn', 'click', async () => {
      const file = state.selectedScript || 'launch-agy-proxy.bat';
      const resp = await sidecarFetch(`/api/proxy/download?file=${encodeURIComponent(file)}`);
      if (!resp.ok) return;
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    $$('#theme-mode-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.themeMode || 'auto';
        runSmoothThemeTransition(() => applyThemeMode(mode, true));
        void persistThemeMode(mode);
      });
    });

    $$('#accent-picker .accent-dot').forEach((btn) => {
      btn.addEventListener('click', () => {
        const color = btn.dataset.accent || '#635bff';
        runSmoothThemeTransition(() => applyThemeColor(color));
        void persistThemeColor(color);
      });
    });

    on('#theme-pack-refresh-btn', 'click', () => {
      void fetchThemePacks();
    });

    on('#theme-pack-dialog-close', 'click', () => {
      $('#theme-pack-dialog')?.close();
    });

    on('#theme-pack-dialog-copy', 'click', async () => {
      const cmd = $('#theme-pack-dialog-cmd')?.textContent || '';
      if (!cmd) return;
      try {
        await navigator.clipboard.writeText(cmd);
        $('#theme-pack-dialog-status').textContent = '已复制安装命令到剪贴板，请在终端执行后点击“我已安装，立即检测”。';
      } catch {
        $('#theme-pack-dialog-status').textContent = '当前环境不支持剪贴板写入，请手动复制上方命令。';
      }
    });

    on('#theme-pack-dialog-rescan', 'click', async () => {
      await fetchThemePacks();
      if (activeDialogPack) {
        const updated = (themePacksState.packs || []).find((p) => p.id === activeDialogPack.id);
        if (updated?.installed) {
          $('#theme-pack-dialog')?.close();
          void switchThemePack(updated);
          return;
        }
      }
      $('#theme-pack-dialog-status').textContent = '暂未检测到完整主题包文件（需包含 theme.json、index.html、styles.css、app.js）。';
    });

    on('#accent-color-input', 'input', (ev) => {
      applyThemeColor(ev.target.value);
    });

    on('#accent-color-input', 'change', (ev) => {
      const color = ev.target.value;
      applyThemeColor(color);
      void persistThemeColor(color);
    });

    // Subtle pointer-reactive specular glint on floating Liquid Glass bars (rAF-throttled)
    if (window.matchMedia?.('(pointer: fine)').matches) {
      for (const sel of ['.bento-sidebar', '.bento-topbar']) {
        const el = $(sel);
        if (!el) continue;
        let rafId = 0;
        el.addEventListener('pointermove', (ev) => {
          if (state.themeMode !== 'glass' || prefersReducedMotion() || rafId) return;
          const clientX = ev.clientX;
          const clientY = ev.clientY;
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            const rect = el.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const xPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
            const yPct = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
            el.style.setProperty('--glint-x', `${xPct.toFixed(1)}%`);
            el.style.setProperty('--glint-y', `${yPct.toFixed(1)}%`);
          });
        }, { passive: true });
      }
    }
  }

  playIncomingSkinReveal();
  bindEvents();
  hydrateCachedSnapshot();
  fetchTelemetry(true);
  fetchThemePacks();
  fetchProxyStatus(true, false);
  setInterval(() => {
    if (state.polling) fetchTelemetry(false);
  }, 2000);
})();
