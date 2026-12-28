import { state } from './state.js';
import { saveComplexity, saveAIAnalysis, toggleCheck } from './progress.js';
import { HintCache, Cache } from './cache.js';
import { handleError } from './errors.js';
import { animate } from './motion.js';
import { refreshUserSettings } from './data.js';
import { lockScroll, unlockScroll } from './utils.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeCodeForHash(code) {
  return String(code ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
}

export function computeCodeHash(code) {
  const norm = normalizeCodeForHash(code);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}_${norm.length}`;
}

const MISMATCH_STORE_KEY = 'dsa_ai_mismatch_cache_v1';

function _getCachedMismatch(lc, codeHash) {
  try {
    const map = JSON.parse(sessionStorage.getItem(MISMATCH_STORE_KEY) || '{}');
    const entry = map[String(lc)];
    return entry && entry.code_hash === codeHash ? entry.reason : null;
  } catch {
    return null;
  }
}

function _setCachedMismatch(lc, codeHash, reason) {
  try {
    const map = JSON.parse(sessionStorage.getItem(MISMATCH_STORE_KEY) || '{}');
    map[String(lc)] = { code_hash: codeHash, reason: reason || 'This code does not appear to solve this problem.' };
    sessionStorage.setItem(MISMATCH_STORE_KEY, JSON.stringify(map));
  } catch {}
}

const QUOTA_STORE_KEY = 'dsa_ai_quota_v1';

function _getTodayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function _saveQuota(quota) {
  if (!quota || typeof quota !== 'object') return;
  try {
    localStorage.setItem(QUOTA_STORE_KEY, JSON.stringify({ day: _getTodayUtc(), ...quota }));
  } catch {}
  if (state) state.aiQuota = quota;
}

function _getQuota() {
  if (state?.aiQuota && typeof state.aiQuota === 'object') return state.aiQuota;
  try {
    const raw = JSON.parse(localStorage.getItem(QUOTA_STORE_KEY) || 'null');
    if (raw && raw.day === _getTodayUtc()) return raw;
  } catch {}
  return null;
}

function _formatQuotaBadge(quota) {
  if (!quota) return '';
  if (quota.unlimited) {
    return '<span class="air-chip air-chip--quota-inf">∞ Unlimited</span>';
  }
  const rem = Math.max(0, Number(quota.remaining ?? 0));
  const lim = Number(quota.limit ?? 0);
  if (!lim) return '';
  const cls = rem === 0 ? 'air-chip--quota-zero' : rem <= 1 ? 'air-chip--quota-low' : 'air-chip--quota';
  return `<span class="air-chip ${cls}" title="Daily AI code reviews remaining (resets midnight UTC)">${rem}/${lim} left today</span>`;
}

function _formatQuotaToast(quota) {
  if (!quota) return '';
  if (quota.unlimited) return ' (Unlimited)';
  const rem = Math.max(0, Number(quota.remaining ?? 0));
  const lim = Number(quota.limit ?? 0);
  return lim ? ` · ${rem}/${lim} left today` : '';
}

function _clearCachedMismatch(lc) {
  try {
    const map = JSON.parse(sessionStorage.getItem(MISMATCH_STORE_KEY) || '{}');
    if (String(lc) in map) {
      delete map[String(lc)];
      sessionStorage.setItem(MISMATCH_STORE_KEY, JSON.stringify(map));
    }
  } catch {}
}

/**
 * Normalizes AI-returned complexity strings to exactly match our accepted option values:
 * 'O(1)', 'O(log n)', 'O(log(m+n))', 'O(n)', 'O(n log n)',
 * 'O(n+m)', 'O(V+E)', 'O(n²)', 'O(n³)', 'O(2^n)', 'O(n!)'
 */
export function normalizeComplexity(raw) {
  if (!raw) return '';
  let s = raw.trim();

  // Strip markdown bold/italic and backticks, lowercase for matching
  s = s.replace(/[*_`]/g, '').trim();

  // Map common textual variants to canonical form
  const aliases = [
    // O(1)
    [/^O\s*\(\s*1\s*\)$/i, 'O(1)'],
    // O(log n)
    [/^O\s*\(\s*log\s*2?\s*n\s*\)$/i, 'O(log n)'],
    [/^O\s*\(\s*log\s*n\s*\)$/i, 'O(log n)'],
    // O(log(m+n))
    [/^O\s*\(\s*log\s*\(?\s*m\s*\+\s*n\s*\)?\s*\)$/i, 'O(log(m+n))'],
    // O(n)
    [/^O\s*\(\s*n\s*\)$/i, 'O(n)'],
    // O(n log n)
    [/^O\s*\(\s*n\s*log\s*2?\s*n\s*\)$/i, 'O(n log n)'],
    [/^O\s*\(\s*n\s*\*\s*log\s*n\s*\)$/i, 'O(n log n)'],
    [/^O\s*\(\s*nlogn\s*\)$/i, 'O(n log n)'],
    // O(n+m)
    [/^O\s*\(\s*n\s*\+\s*m\s*\)$/i, 'O(n+m)'],
    [/^O\s*\(\s*m\s*\+\s*n\s*\)$/i, 'O(n+m)'],
    // O(V+E)
    [/^O\s*\(\s*V\s*\+\s*E\s*\)$/i, 'O(V+E)'],
    // O(n²)  ← accepts n^2, n**2, n*n, n2, n²
    [/^O\s*\(\s*n\s*[\^\*]{1,2}\s*2\s*\)$/i, 'O(n²)'],
    [/^O\s*\(\s*n\s*\*\s*n\s*\)$/i, 'O(n²)'],
    [/^O\s*\(\s*n\s*2\s*\)$/i, 'O(n²)'],
    [/^O\s*\(\s*n²\s*\)$/i, 'O(n²)'],
    // O(n³)
    [/^O\s*\(\s*n\s*[\^\*]{1,2}\s*3\s*\)$/i, 'O(n³)'],
    [/^O\s*\(\s*n³\s*\)$/i, 'O(n³)'],
    // O(2^n)
    [/^O\s*\(\s*2\s*\^\s*n\s*\)$/i, 'O(2^n)'],
    [/^O\s*\(\s*n\s*!\s*\)$/i, 'O(n!)'],
    // O(n^n)
    [/^O\s*\(\s*n\s*\^\s*n\s*\)$/i, 'O(n^n)'],
    // O(sqrt(n))
    [/^O\s*\(\s*sqrt\s*\(?\s*n\s*\)?\s*\)$/i, 'O(sqrt(n))'],
    // O(2^n * n^2) (e.g. TSP DP)
    [/^O\s*\(\s*2\s*\^\s*n\s*\*?\s*n\s*\^\s*2\s*\)$/i, 'O(2^n * n²)'],
    // O(n * log(m))
    [/^O\s*\(\s*n\s*\*?\s*log\s*\(?\s*m\s*\)?\s*\)$/i, 'O(n log m)'],
    // O(m * n)
    [/^O\s*\(\s*m\s*\*?\s*n\s*\)$/i, 'O(m * n)'],
    [/^O\s*\(\s*n\s*\*?\s*m\s*\)$/i, 'O(m * n)'],
  ];

  for (const [pattern, canonical] of aliases) {
    if (pattern.test(s)) return canonical;
  }

  // If it already exactly matches one of our options, return as-is
  const accepted = [
    'O(1)', 'O(log n)', 'O(sqrt(n))', 'O(log(m+n))', 'O(n)', 
    'O(n log n)', 'O(n log m)', 'O(n+m)', 'O(m * n)', 'O(V+E)', 
    'O(n²)', 'O(n³)', 'O(2^n)', 'O(2^n * n²)', 'O(n!)', 'O(n^n)'
  ];
  if (accepted.includes(s)) return s;

  // New behaviour: If AI generated a highly custom complexity, preserve it but clean it
  let custom = raw.trim().replace(/[*_`]/g, '').toUpperCase();
  // Ensure it starts with O(...) if missing
  if (!custom.startsWith('O(')) custom = `O(${custom})`;
  return custom;
}

// shared html builder (also imported by render.js for page-load rendering)
function renderStars(n) {
  n = Math.max(0, Math.min(3, n || 0));
  return `<span class="air-stars">${'★'.repeat(n)}<span class="air-stars-empty">${'☆'.repeat(3 - n)}</span></span>`;
}

// Map a complexity string to one of 5 curve indices (0=fastest … 4=slowest)
function complexityIndex(label) {
  if (!label) return -1;
  const l = label.toLowerCase().replace(/\s+/g, '');
  if (l === 'o(1)')                                          return 0;
  if (/o\(log/.test(l) && !/nlog/.test(l))                  return 1; // O(log n), O(log(m+n))
  if (/o\(sqrt/.test(l))                                     return 1; // O(sqrt(n)) ≈ O(log n)
  if (/^o\(n\)$|^o\(n\+m\)$|^o\(v\+e\)$/.test(l))         return 2; // O(n), O(n+m), O(V+E)
  if (/nlog/.test(l))                                        return 3; // O(n log n), O(n log m)
  if (/n[²2³3]|n\^[23]|[a-z]\*[a-z]|n(?!log)[a-z]/.test(l)) return 4; // O(n²), O(n³), O(m*n), O(n*k), O(nk), O(nm)…
  if (/2\^n|n!|n\^n/.test(l))                               return 5; // O(2^n), O(n!), O(n^n)
  return -1; // custom — no highlight
}

function complexityGraph(label) {
  const safe = (label || '?').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const hi   = complexityIndex(label);

  // Each entry: [SVG path from origin (10,60), r, g, b]
  // Origin = bottom-left (10,60). SVG y is inverted — smaller y = higher on chart.
  // Colors: green (fast) → yellow → red (slow), matching standard Big-O reference charts.
  const curves = [
    ['M10,60 L94,60',                              6, 214, 160],  // O(1)      — flat
    ['M10,60 C12,40 26,33 94,28',                  6, 214, 160],  // O(log n)  — rises fast then levels off
    ['M10,60 L94,10',                            136, 208,   0],  // O(n)      — linear diagonal
    ['M10,60 Q28,50 55,24 Q76,11 94,6',          248, 181,   0],  // O(n log n)— slightly above linear
    ['M10,60 Q13,59 28,50 Q55,26 94,4',          255,  71,  87],  // O(n²)     — steep parabola
    ['M10,60 Q12,59 18,52 Q26,30 38,4',          180,   0,  50],  // O(2^n)    — nearly vertical (exponential)
  ];

  const paths = curves.map(([d, r, g, b], i) => {
    const active = hi === i;
    return `<path d="${d}" stroke="rgba(${r},${g},${b},${active ? '1' : '0.2'})" stroke-width="${active ? '2.5' : '1.2'}" fill="none" stroke-linecap="round"/>`;
  }).join('');

  return `<div class="air-graph-wrap">
    <div class="air-graph-label">${safe}</div>
    <svg viewBox="0 0 102 66" class="air-graph-svg" xmlns="http://www.w3.org/2000/svg">
      <line x1="10" y1="4"  x2="10" y2="62" stroke="rgba(255,255,255,0.14)" stroke-width="0.8"/>
      <line x1="10" y1="62" x2="98" y2="62" stroke="rgba(255,255,255,0.14)" stroke-width="0.8"/>
      ${paths}
    </svg>
  </div>`;
}

// Tab switcher for Time / Space panels inside the efficiency section
window.airSwitchTab = function(btn, tab) {
  const section = btn.closest('.air-eff-section');
  section.querySelectorAll('.air-tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  section.querySelectorAll('.air-tab-panel').forEach(p => { p.style.display = 'none'; });
  section.querySelector(`.air-${tab}-panel`).style.display = '';
};

export function buildAIReviewHTML(lc, data, { isCached = false, quota = null } = {}) {
  if (!data) return '';

  const qInfo = quota || _getQuota();
  const ap  = data.approach   || {};
  const eff = data.efficiency || {};
  const sty = data.code_style && typeof data.code_style.readability === 'number' ? data.code_style : null;

  const hasSummary = !!data.summary;

  const tc  = eff.current_time_complexity   || eff.current_complexity   || '—';
  const stc = eff.suggested_time_complexity || eff.suggested_complexity || '—';
  const sc  = eff.current_space_complexity  || '—';
  const ssc = eff.suggested_space_complexity || '—';

  // Backward-compat: old saves have a single `suggestions`; new ones have split fields
  const timeSugg  = eff.time_suggestions  || eff.suggestions || '';
  const spaceSugg = eff.space_suggestions || '';

  return `
    <div class="air-card">
      <div class="air-header">
        <div class="air-chips">
          <span class="air-chip">✓ Approach</span>
          <span class="air-chip">✓ Efficiency</span>
          ${sty ? '<span class="air-chip">✓ Code Style</span>' : ''}
          ${isCached ? '<span class="air-chip air-chip--cached" title="Reused because your code has not changed">⚡ Cached</span>' : ''}
          ${_formatQuotaBadge(qInfo)}
        </div>
        ${lc ? `<button class="air-reanalyze-btn" type="button" onclick="AI.analyze(${Number(lc)}, { force: true })" title="Run a fresh AI analysis even if code is unchanged (uses 1 daily review)">↻ Re-analyze</button>` : ''}
      </div>

      ${hasSummary ? `<div class="air-summary">${esc(data.summary)}</div>` : ''}
      <div class="air-divider"></div>

      <div class="air-section">
        <div class="air-stitle air-stitle-approach">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" fill="currentColor"/></svg>
          Approach
        </div>
        ${ap.current   ? `<div class="air-row"><span class="air-key">Current:</span><span class="air-val">${esc(ap.current)}</span></div>` : ''}
        ${ap.suggested ? `<div class="air-row"><span class="air-key">Suggested:</span><span class="air-val air-green">${esc(ap.suggested)}</span></div>` : ''}
        ${ap.key_idea  ? `<div class="air-row air-row-wrap"><span class="air-key">Key Idea:</span><span class="air-val">${esc(ap.key_idea)}</span></div>` : ''}
        ${ap.consider  ? `<div class="air-row air-row-wrap"><span class="air-key">Consider:</span><span class="air-val air-dim">${esc(ap.consider)}</span></div>` : ''}
      </div>
      <div class="air-divider"></div>

      <div class="air-section air-eff-section">
        <div class="air-stitle air-stitle-eff">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M13 3L4 14h7v7l9-11h-7z" fill="currentColor"/></svg>
          Efficiency
        </div>
        <div class="air-eff-tabs">
          <button class="air-tab active" onclick="airSwitchTab(this,'time')">⏱ Time</button>
          <button class="air-tab" onclick="airSwitchTab(this,'space')">📦 Space</button>
        </div>

        <div class="air-tab-panel air-time-panel">
          <div class="air-eff-inner">
            <div class="air-eff-left">
              <div class="air-row"><span class="air-key">Current:</span><span class="air-cplx">${esc(tc)}</span></div>
              <div class="air-row"><span class="air-key">Optimal:</span><span class="air-cplx air-green">${esc(stc)}</span></div>
              ${timeSugg ? `<div class="air-row air-row-wrap"><span class="air-key">Notes:</span><span class="air-val">${esc(timeSugg)}</span></div>` : ''}
            </div>
            ${complexityGraph(stc)}
          </div>
        </div>

        <div class="air-tab-panel air-space-panel" style="display:none">
          <div class="air-eff-inner">
            <div class="air-eff-left">
              <div class="air-row"><span class="air-key">Current:</span><span class="air-cplx">${esc(sc)}</span></div>
              <div class="air-row"><span class="air-key">Optimal:</span><span class="air-cplx air-green">${esc(ssc)}</span></div>
              ${spaceSugg ? `<div class="air-row air-row-wrap"><span class="air-key">Notes:</span><span class="air-val">${esc(spaceSugg)}</span></div>` : ''}
            </div>
            ${complexityGraph(ssc)}
          </div>
        </div>
      </div>

      ${sty ? `
      <div class="air-divider"></div>
      <div class="air-section">
        <div class="air-stitle air-stitle-style">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z" fill="currentColor"/></svg>
          Code Style
        </div>
        <div class="air-row"><span class="air-key">Readability:</span>${renderStars(sty.readability)}</div>
        <div class="air-row"><span class="air-key">Structure:</span>${renderStars(sty.structure)}</div>
        ${sty.suggestions ? `<div class="air-row air-row-wrap"><span class="air-key">Suggestions:</span><span class="air-val air-dim">${esc(sty.suggestions)}</span></div>` : ''}
      </div>` : ''}
    </div>`;
}

export const AI = {
  _notSubscribedToast() {
    if (window.showToast) window.showToast('🔒 AI features require a subscription.', 'error');
  },

  _showMismatchWarning(lc, reason, { cached = false, quota = null } = {}) {
    const solWrap = document.querySelector(`#row-${lc} .sol-cell-wrap`);
    if (!solWrap) return;

    // Remove previous warning if any
    document.getElementById(`ai-mismatch-${lc}`)?.remove();

    const quotaNote = cached
      ? `Cached — code hasn’t changed (0 extra daily uses spent)${_formatQuotaToast(quota || _getQuota())}.`
      : `1 daily analysis used${_formatQuotaToast(quota || _getQuota())}.`;

    const el = document.createElement('div');
    el.id = `ai-mismatch-${lc}`;
    el.style.cssText = 'margin-top:8px;padding:12px 14px;background:rgba(255,71,87,0.08);border:1px solid rgba(255,71,87,0.28);border-radius:8px;display:flex;align-items:flex-start;gap:10px;';
    el.innerHTML = `
      <span style="font-size:18px;flex-shrink:0;line-height:1.2;">⚠️</span>
      <div style="flex:1;min-width:0;">
        <div style="font-size:12px;font-weight:700;color:#ff4757;margin-bottom:3px;letter-spacing:0.02em;">Wrong Solution Detected</div>
        <div style="font-size:12px;color:var(--text-muted);line-height:1.5;">${esc(reason || 'This code does not appear to solve this problem.')} Please paste your actual solution and try again.</div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:6px;opacity:0.75;">${esc(quotaNote)}</div>
      </div>
      <button onclick="this.closest('[id^=ai-mismatch]').remove()" style="background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:16px;padding:0;line-height:1;flex-shrink:0;" title="Dismiss">×</button>
    `;
    solWrap.appendChild(el);
    if (window.animate) animate(el, { opacity: [0, 1], y: [-6, 0] }, { duration: 0.25 });
  },

  _showLoadingSkeleton(lc) {
    const solWrap = document.querySelector(`#row-${lc} .sol-cell-wrap`);
    if (!solWrap) return;
    document.getElementById(`ai-fb-loading-${lc}`)?.remove();
    const el = document.createElement('div');
    el.id = `ai-fb-loading-${lc}`;
    el.className = 'ai-fb-loading';
    el.innerHTML = `
      <div class="ai-fb-loading-label">✨ Analyzing approach, complexity &amp; code quality…</div>
      <div class="ai-fb-shimmer" style="width:88%"></div>
      <div class="ai-fb-shimmer" style="width:68%"></div>
      <div class="ai-fb-shimmer" style="width:78%"></div>
    `;
    solWrap.appendChild(el);
    if (window.animate) animate(el, { opacity: [0, 1], y: [-4, 0] }, { duration: 0.2 });
  },

  _hideLoadingSkeleton(lc) {
    document.getElementById(`ai-fb-loading-${lc}`)?.remove();
  },

  async fetchAI(action, lc_number, code = '') {
    // Allow free users up to their server-enforced hard daily limit; only hard-block if AI access is disabled.
    if (state.aiAccess === false && state.userRole !== 'ADMIN') {
      await refreshUserSettings(true);
      if (state.aiAccess === false && state.userRole !== 'ADMIN') {
        if (window.showToast) window.showToast('🔒 AI access is currently disabled on your account.', 'error');
        return null;
      }
    }

    const q = state.questions.find(x => String(x.lc_number) === String(lc_number));
    if (!q) {
      handleError(new Error('not found'), 'Question not found. Try refreshing the page.');
      return null;
    }

    try {
      if (window.showToast) window.showToast(action === 'analyze' ? '🤖 Checking solution…' : '🤖 Asking AI…', 'info');

      // Derive platform name from the question URL (mirrors render.js logic)
      const _u = (q.url || '').toLowerCase();
      let platform = 'LeetCode';
      if (_u.includes('codeforces'))      platform = 'Codeforces';
      else if (_u.includes('atcoder'))    platform = 'AtCoder';
      else if (_u.includes('cses'))       platform = 'CSES';
      else if (_u.includes('geeksforgeeks')) platform = 'GeeksforGeeks';
      else if (_u.includes('spoj'))       platform = 'SPOJ';
      else if (_u.includes('hackerrank')) platform = 'HackerRank';
      else if (_u.includes('hackerearth')) platform = 'HackerEarth';
      else if (_u.includes('codewars'))   platform = 'Codewars';
      else if (_u.includes('exercism'))   platform = 'Exercism';
      else if (_u.includes('codingame'))  platform = 'CodinGame';
      else if (_u.includes('projecteuler')) platform = 'Project Euler';
      else if (_u.includes('codechef'))   platform = 'CodeChef';
      else if (_u.includes('codingninjas') || _u.includes('naukri.com/code360')) platform = 'CodingNinjas';

      const res = await fetch('/api/analyze-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, title: q.name, code, platform })
      });

      // A platform timeout (504) returns an HTML body — don't let the parse error mask the status.
      const data = await res.json().catch(() => ({}));
      if (data?.quota) _saveQuota(data.quota);

      // AI doesn't have knowledge of this specific problem
      if (data?.error === 'NO_SOLUTION') {
        if (window.showToast) window.showToast(data.message || "We can't analyze this question right now, sorry! Try a different problem.", 'info');
        return null;
      }

      if (!res.ok) {
        if (res.status === 403 || data.error === 'ai_access_denied' || data.error === 'subscription_required') {
          if (window.showToast) window.showToast(data.message || '🔒 AI access is not enabled for your account.', 'error');
          return null;
        }
        if (res.status === 429) {
          const msg = data.error === 'daily_limit_reached'
            ? (data.message || `Daily AI limit reached${_formatQuotaToast(data.quota)}. Resets at midnight UTC.`)
            : 'Too many requests. Please wait a moment.';
          if (window.showToast) window.showToast(msg, 'error');
          return null;
        }
        throw new Error(data.error || 'Failed to fetch AI response');
      }

      // Return quota alongside data for analyze() so UI always shows exact remaining count
      if (action === 'analyze') {
        return { payload: data.data, quota: data.quota || null };
      }
      return data.data;

    } catch (err) {
      handleError(err, 'AI is unavailable right now. Please try again.');
      return null;
    }
  },

  _showHintBox(lc, hintStr) {
    const existing = document.getElementById(`ai-hint-box-${lc}`);
    if (existing) existing.remove();
    const probTd = document.querySelector(`#row-${lc} .prob-name`);
    if (!probTd) return;
    const hintDiv = document.createElement('div');
    hintDiv.id = `ai-hint-box-${lc}`;
    hintDiv.className = 'ai-hint-box';
    hintDiv.innerHTML = `<strong>💡 AI Hint:</strong> ${esc(hintStr)}`;
    probTd.appendChild(hintDiv);
    animate(hintDiv, { opacity: [0, 1], y: [-8, 0] }, { duration: 0.3 });
  },

  async getHint(lc) {
    // Toggle off if already visible
    const existingBox = document.getElementById(`ai-hint-box-${lc}`);
    if (existingBox) { existingBox.remove(); return; }

    const q = state.questions.find(q => String(q.lc_number) === String(lc));

    // Layer 1: localStorage
    const cached = HintCache.get(lc);
    if (cached) { this._showHintBox(lc, cached); return; }

    // Layer 2: DB (via state, loaded from DB on fresh fetch)
    if (q?.hint) {
      HintCache.set(lc, q.hint); // backfill localStorage for next time
      this._showHintBox(lc, q.hint);
      return;
    }

    // Layer 3: LLM
    const hintBtn = document.getElementById(`ai-hint-btn-${lc}`);
    let originalText = '';
    if (hintBtn) {
      originalText = hintBtn.innerHTML;
      hintBtn.disabled = true;
      hintBtn.innerHTML = '⏳ Thinking...';
      hintBtn.classList.add('loading');
    }

    const hintStr = await this.fetchAI('hint', lc);

    if (hintBtn) {
      hintBtn.disabled = false;
      hintBtn.innerHTML = originalText;
      hintBtn.classList.remove('loading');
    }

    if (!hintStr) return;

    this._showHintBox(lc, hintStr);

    // Save to all layers
    HintCache.set(lc, hintStr);                    // localStorage
    Cache.updateEntry(Number(lc), { hint: hintStr }); // main questions cache
    if (q) q.hint = hintStr;                        // in-memory state
    fetch('/api/update-question', {   // DB (shared)
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lc_number: lc, hint: hintStr }),
    }).catch(() => {});
  },

  async analyze(lc, { force = false } = {}) {
    const textarea = document.querySelector(`textarea.sol-box[data-lc="${lc}"]`);
    const code = textarea ? textarea.value.trim() : '';

    if (!code) {
      if (window.showToast) window.showToast('Please paste a solution to analyze.', 'error');
      return;
    }

    // Quick heuristic to check if the string actually looks like code (Java, C++, Python, JS etc)
    // Matches common syntax characters, brackets, or keywords
    const codeHeuristicBase = /[{}[\]();=><+\-*/]/;
    const codeKeywords = /\b(class|public|private|def|return|int|std|vector|string|void|if|for|while|const|let|var|function)\b/;
    
    if (!(codeHeuristicBase.test(code) && codeKeywords.test(code))) {
      if (window.showToast) window.showToast('⚠ This does not look like code. Please paste valid C++, Java, JS, or Python code to analyze.', 'error');
      return;
    }

    const q = state.questions.find(x => String(x.lc_number) === String(lc));
    const codeHash = computeCodeHash(code);

    // ── Unchanged-code smart cache (skips AI call & saves daily quota) ──
    if (!force && q) {
      let saved = null;
      if (q.ai_analysis) {
        try {
          const parsed = JSON.parse(q.ai_analysis);
          if (parsed && parsed.approach && parsed.efficiency) saved = parsed;
        } catch {}
      }

      if (saved) {
        const hashMatches = saved.code_hash && saved.code_hash === codeHash;
        const legacyUnchanged = !saved.code_hash && textarea?.defaultValue !== undefined &&
          normalizeCodeForHash(textarea.value) === normalizeCodeForHash(textarea.defaultValue);

        if (hashMatches || legacyUnchanged) {
          document.getElementById(`ai-mismatch-${lc}`)?.remove();
          // Backfill code_hash on legacy reviews so future edits/reverts are tracked precisely.
          if (legacyUnchanged) {
            const stamped = JSON.stringify({ ...saved, code_hash: codeHash });
            q.ai_analysis = stamped;
            saveAIAnalysis(q.lc_number, stamped).catch(() => {});
          }
          AI.renderFeedback(q.lc_number, q.ai_analysis, { isCached: true, scrollIntoView: true, quota: _getQuota() });
          if (window.showToast) {
            window.showToast(`⚡ Code unchanged — saved review shown (0 spent${_formatQuotaToast(_getQuota())})`, 'info');
          }
          return;
        }
      }

      const cachedMismatchReason = _getCachedMismatch(lc, codeHash);
      if (cachedMismatchReason) {
        this._showMismatchWarning(lc, cachedMismatchReason, { cached: true, quota: _getQuota() });
        if (window.showToast) {
          window.showToast(`⚠️ Same code as last check (0 extra spent${_formatQuotaToast(_getQuota())})`, 'info');
        }
        return;
      }
    }

    document.getElementById(`ai-mismatch-${lc}`)?.remove();

    const analyzeBtn = document.getElementById(`ai-analyze-btn-${lc}`);
    let originalText = '';
    if (analyzeBtn) {
      originalText = analyzeBtn.innerHTML;
      analyzeBtn.disabled = true;
      analyzeBtn.innerHTML = '⏳ Analyzing...';
      analyzeBtn.classList.add('loading');
    }
    this._showLoadingSkeleton(lc);

    const result = await this.fetchAI('analyze', lc, code);

    this._hideLoadingSkeleton(lc);
    if (analyzeBtn) {
      analyzeBtn.disabled = false;
      analyzeBtn.innerHTML = originalText;
      analyzeBtn.classList.remove('loading');
    }

    if (!result?.payload) return;
    const analysis = result.payload;
    const quota = result.quota || _getQuota();

    // Mismatch: wrong solution pasted — cache hash so clicking twice won't waste another daily use
    if (analysis.mismatch) {
      _setCachedMismatch(lc, codeHash, analysis.reason);
      this._showMismatchWarning(lc, analysis.reason, { cached: false, quota });
      if (window.showToast) {
        window.showToast(`⚠️ Wrong solution detected — 1 review used${_formatQuotaToast(quota)}`, 'error');
      }
      return;
    }

    _clearCachedMismatch(lc);

    // Normalize AI complexity output to our accepted option values before applying
    const timeNorm  = normalizeComplexity(analysis.time_complexity);
    const spaceNorm = normalizeComplexity(analysis.space_complexity);

    // Update UI selects safely
    const timeSelect = document.querySelector(`select.complexity-select[data-lc="${lc}"][data-type="time"]`);
    const spaceSelect = document.querySelector(`select.complexity-select[data-lc="${lc}"][data-type="space"]`);

    let tVal = '', sVal = '';

    if (timeSelect && timeNorm !== undefined) {
      if (timeNorm && !Array.from(timeSelect.options).some(o => o.value === timeNorm)) {
        timeSelect.appendChild(new Option(timeNorm, timeNorm));
      }
      timeSelect.value = timeNorm;
      tVal = timeSelect.value;
    }

    if (spaceSelect && spaceNorm !== undefined) {
      if (spaceNorm && !Array.from(spaceSelect.options).some(o => o.value === spaceNorm)) {
        spaceSelect.appendChild(new Option(spaceNorm, spaceNorm));
      }
      spaceSelect.value = spaceNorm;
      sVal = spaceSelect.value;
    }

    // Store code_hash right inside the JSON payload so caching works across reloads & devices
    const richPayload = JSON.stringify({
      code_hash:  codeHash,
      summary:    analysis.summary,
      approach:   analysis.approach,
      efficiency: analysis.efficiency,
      code_style: analysis.code_style,
    });

    if (q) {
      // Cancel any pending debounced solution save and sync solution + complexity + analysis together
      if (state.saveTimers[q.lc_number]) {
        clearTimeout(state.saveTimers[q.lc_number]);
        delete state.saveTimers[q.lc_number];
      }
      q.solution = textarea ? textarea.value : (q.solution || '');
      if (tVal) q.time_complexity = tVal;
      if (sVal) q.space_complexity = sVal;

      // Render immediately for snappy post-generation UX, then persist cleanly in the background
      q.ai_analysis = richPayload;
      AI.renderFeedback(q.lc_number, richPayload, { isCached: false, scrollIntoView: true, quota });

      saveAIAnalysis(q.lc_number, richPayload).then(() => {
        Cache.updateEntry(q.lc_number, {
          solution: q.solution,
          time_complexity: q.time_complexity,
          space_complexity: q.space_complexity,
          ai_analysis: richPayload,
        });
      }).catch(() => {});
    } else {
      AI.renderFeedback(lc, richPayload, { isCached: false, scrollIntoView: true, quota });
    }

    // Always inform user how many reviews remain after every fresh generation
    if (window.showToast) {
      const doneNote = analysis.is_correct_solution === true && q && !q.is_done
        ? '✅ Solution verified & marked done'
        : '✨ Code review ready';
      window.showToast(`${doneNote}${_formatQuotaToast(quota)}`, 'success');
    }

    // Auto-mark done if AI confirmed the solution is correct and not already marked
    if (analysis.is_correct_solution === true && q && !q.is_done) {
      const chkDiv = document.getElementById(`chk-${q.lc_number}`);
      if (chkDiv && !chkDiv.classList.contains('checked')) {
        await toggleCheck(q.lc_number, 0);
      }
    }
  },

  renderFeedback(lc, feedbackPayload, { isCached = false, scrollIntoView = false, quota = null } = {}) {
    if (!feedbackPayload) return;

    let data = null;
    let isRich = false;
    try {
      data = JSON.parse(feedbackPayload);
      if (data && data.approach && data.efficiency) isRich = true;
    } catch {}

    const solWrap = document.querySelector(`#row-${lc} .sol-cell-wrap`);
    if (!solWrap) return;

    let fbDiv = document.getElementById(`ai-fb-container-${lc}`);
    if (!fbDiv) {
      fbDiv = document.createElement('div');
      fbDiv.id = `ai-fb-container-${lc}`;
      fbDiv.className = 'ai-fb-container';
      fbDiv.style.marginTop = '8px';
      fbDiv.innerHTML = `
        <button class="ai-fb-toggle" onclick="AI.toggleFeedback(${lc})">
          <span class="fb-icon">🤖</span> Code Review
        </button>
        <div class="ai-fb-content" id="ai-fb-content-${lc}" style="display:none;"></div>
      `;
      solWrap.appendChild(fbDiv);
    }

    const contentDiv = document.getElementById(`ai-fb-content-${lc}`);
    if (contentDiv) {
      contentDiv.innerHTML = isRich
        ? buildAIReviewHTML(lc, data, { isCached, quota })
        : `<div class="ai-fb-box"><strong>🤖 Approach & Edge Cases:</strong> ${esc(feedbackPayload)}</div>`;

      // If screen is smaller than 1400px and we are actively rendering feedback, pop the modal
      if (window.innerWidth < 1400) {
        AI.openReviewModal(contentDiv.innerHTML);
      } else {
        contentDiv.style.display = 'block';
        const animTarget = contentDiv.querySelector('.ai-rich-fb, .ai-fb-box, .air-card');
        if (animTarget) animate(animTarget, { opacity: [0, 1], y: [-8, 0] }, { duration: 0.28, easing: [0.22, 1, 0.36, 1] });
        document.querySelector(`#ai-fb-container-${lc} .ai-fb-toggle`)?.classList.add('open');

        if (scrollIntoView) {
          requestAnimationFrame(() => {
            const rect = contentDiv.getBoundingClientRect();
            const outOfView = rect.bottom > window.innerHeight - 24 || rect.top < 120;
            if (outOfView) {
              contentDiv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          });
        }
      }
    }
  },

  toggleFeedback(lc) {
    const contentDiv = document.getElementById(`ai-fb-content-${lc}`);
    const toggleBtn  = document.querySelector(`#ai-fb-container-${lc} .ai-fb-toggle`);
    
    if (window.innerWidth < 1400) {
      if (!contentDiv) return;
      AI.openReviewModal(contentDiv.innerHTML);
      return;
    }

    if (!contentDiv) return;
    const open = contentDiv.style.display === 'none';
    contentDiv.style.display = open ? 'block' : 'none';
    toggleBtn?.classList.toggle('open', open);
    if (open) {
      const card = contentDiv.querySelector('.air-card, .ai-fb-box');
      if (card) animate(card, { opacity: [0, 1], y: [-6, 0] }, { duration: 0.22 });
    }
  },

  openReviewModal(htmlContent) {
    const modal = document.getElementById('ai-review-modal');
    const body = document.getElementById('ai-review-modal-body');
    if (modal && body) {
      lockScroll();
      body.innerHTML = htmlContent;
      modal.classList.add('open');
    }
  },

  closeReviewModal() {
    const modal = document.getElementById('ai-review-modal');
    if (modal?.classList.contains('open')) {
      modal.classList.remove('open');
      unlockScroll();
    }
  },

};

window.AI = AI;




