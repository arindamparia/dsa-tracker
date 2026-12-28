/**
 * QuestionSpotlight — shareable deep-link modal for `/?q=<lc_number>`.
 * Reuses every existing row handler (toggleCheck, toggleReview, SolutionModal,
 * AI.getHint, AI.analyze, SocraticChat, GhostEngine, SimilarProblems).
 */
import { state } from './state.js';
import { groupBySections, lockScroll, unlockScroll, smoothTransition } from './utils.js';
import { showToast } from './toast.js';
import { toggleCheck, toggleReview } from './progress.js';
import { applyFilters } from './filters.js';
import { renderSection } from './render.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function detectPlatform(url) {
  if (!url) return 'LeetCode';
  const u = url.toLowerCase();
  if (u.includes('codeforces')) return 'Codeforces';
  if (u.includes('atcoder')) return 'AtCoder';
  if (u.includes('cses')) return 'CSES';
  if (u.includes('geeksforgeeks')) return 'GeeksforGeeks';
  if (u.includes('spoj')) return 'SPOJ';
  if (u.includes('hackerrank')) return 'HackerRank';
  if (u.includes('hackerearth')) return 'HackerEarth';
  if (u.includes('codewars')) return 'Codewars';
  if (u.includes('exercism')) return 'Exercism';
  if (u.includes('codingame')) return 'CodinGame';
  if (u.includes('projecteuler')) return 'Project Euler';
  if (u.includes('codechef')) return 'CodeChef';
  if (u.includes('codingninjas') || u.includes('naukri.com/code360')) return 'CodingNinjas';
  return 'LeetCode';
}

function sectionIndexFor(lc) {
  const sections = groupBySections(state.questions);
  return sections.findIndex((s) => s.questions.some((q) => q.lc_number === lc));
}

function resetFiltersForJump() {
  const searchEl = document.getElementById('search');
  if (searchEl) searchEl.value = '';
  document.getElementById('search-clear-btn')?.classList.add('hidden');
  state.diffFilter = 'all';
  state.statusFilter = 'all';
  state.sheetFilter = 'all';
  state.companyFilter = null;
  if (window.updateSheetUI) window.updateSheetUI('all');
  const diffSelect = document.getElementById('diff-select');
  if (diffSelect) {
    diffSelect.value = 'all';
    diffSelect.className = 'filter-btn filter-select active';
  }
  const statusSelect = document.getElementById('status-select');
  if (statusSelect) {
    statusSelect.value = 'all';
    statusSelect.className = 'filter-btn filter-select active';
  }
  if (window.updateDiffUI) window.updateDiffUI('all');
  if (window.updateStatusUI) window.updateStatusUI('all');
  const cfLabel = document.getElementById('company-filter-label');
  if (cfLabel) cfLabel.textContent = '🏢 Company';
  document.getElementById('company-filter-btn')?.classList.remove('active');
  document.getElementById('company-clear-btn')?.classList.add('hidden');
}

function ensureSectionRendered(si) {
  if (si < 0) return;
  renderSection(si, true);
}

export const QuestionSpotlight = {
  _overlay: null,
  _currentLc: null,
  _isOpen: false,

  _ensureDom() {
    if (this._overlay) return this._overlay;
    const el = document.createElement('div');
    el.id = 'qspot-overlay';
    el.className = 'qspot-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.addEventListener('click', (e) => {
      if (e.target === el) this.close();
    });
    document.body.appendChild(el);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this._isOpen) {
        // Don't swallow Esc if another modal opened on top of us
        const topOpen = document.querySelector('.modal-overlay.open, #ghost-overlay.open, #socratic-overlay.open');
        if (!topOpen) this.close();
      }
    });
    this._overlay = el;
    return el;
  },

  _loadCSS() {
    const href = 'css/question-spotlight.css';
    const existing = document.querySelector(`link[href="${href}"]`);
    if (existing) {
      return existing.sheet
        ? Promise.resolve()
        : new Promise((r) => existing.addEventListener('load', r, { once: true }));
    }
    return new Promise((resolve) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.onload = () => resolve();
      link.onerror = () => resolve();
      document.head.appendChild(link);
    });
  },

  _renderContent(q, si) {
    const safeName = escapeHtml(q.name);
    const safeTopic = escapeHtml(q.topic || '');
    const safeSection = escapeHtml(q.section || '');
    const safeDiff = escapeHtml(q.difficulty || 'Medium');
    const diffClass = (q.difficulty || 'medium').toLowerCase();
    const safeUrl = (q.url || '').match(/^https?:\/\//) ? escapeHtml(q.url) : '#';
    const platform = detectPlatform(q.url);
    const platformSlug = platform.toLowerCase().replace(/\s+/g, '');

    const tags = Array.isArray(q.tags) ? q.tags : [];
    const companies = Array.isArray(q.companies_asked) ? q.companies_asked.slice(0, 6) : [];
    const isToday = q.solved_at && new Date(q.solved_at).toDateString() === new Date().toDateString();
    const hasSolution = Boolean((q.solution || '').trim());
    const hasNotes = Boolean((q.notes || '').trim());

    const solSub = hasSolution && hasNotes
      ? 'Saved code & notes'
      : hasSolution
        ? 'Saved code ready'
        : hasNotes
          ? 'Notes saved'
          : 'Write code or notes';

    const complexityHtml =
      q.time_complexity || q.space_complexity
        ? `<div class="qspot-complexity">
             ${q.time_complexity ? `<span>T: ${escapeHtml(q.time_complexity)}</span>` : ''}
             ${q.space_complexity ? `<span>S: ${escapeHtml(q.space_complexity)}</span>` : ''}
           </div>`
        : '';

    const pillsHtml =
      tags.length || companies.length
        ? `<div class="qspot-pills">
             ${tags.map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('')}
             ${companies.map((c) => `<span class="company-pill">${escapeHtml(c)}</span>`).join('')}
           </div>`
        : '';

    const ghostBtn =
      q.difficulty === 'Hard'
        ? `<button class="qspot-action qspot-action--ghost" onclick="QuestionSpotlight.runAction('ghost')">
             <span class="qspot-action-ico">👻</span>
             <span class="qspot-action-text">
               <span>Summon Ghost</span>
               <span class="qspot-action-sub">Watch optimal AI replay</span>
             </span>
           </button>`
        : '';

    return `
      <div class="qspot-card">
        <div class="qspot-accent-bar"></div>
        <div class="qspot-head">
          <div style="min-width:0">
            <div class="qspot-eyebrow">
              <span class="qspot-lc-num">#${q.lc_number}</span>
              ${safeSection ? `<span class="qspot-section-pill">${safeSection}</span>` : ''}
              ${isToday ? '<span class="today-badge">TODAY</span>' : ''}
            </div>
            <h2 class="qspot-title">
              <a href="${safeUrl}" target="_blank" rel="noopener">${safeName}</a>
            </h2>
          </div>
          <div class="qspot-head-actions">
            <button class="qspot-icon-btn" id="qspot-copy-btn" onclick="QuestionSpotlight.copyLink(${q.lc_number})" title="Copy shareable link">
              🔗 Share
            </button>
            <button class="qspot-icon-btn qspot-close" onclick="QuestionSpotlight.close()" aria-label="Close">✕</button>
          </div>
        </div>

        <div class="qspot-meta">
          <span class="diff-badge ${escapeHtml(diffClass)}">${safeDiff}</span>
          ${safeTopic ? `<span class="topic-tag">${safeTopic}</span>` : ''}
          <span class="platform-tag ${escapeHtml(platformSlug)}">${escapeHtml(platform)}</span>
        </div>

        <div class="qspot-status-bar">
          <button class="qspot-toggle-btn ${q.is_done ? 'is-done' : ''}" id="qspot-done-btn" onclick="QuestionSpotlight.toggleDone(${q.lc_number}, ${si})">
            <span>${q.is_done ? '✓' : '○'}</span>
            <span>${q.is_done ? 'Solved' : 'Mark Solved'}</span>
          </button>
          <button class="qspot-toggle-btn ${q.needs_review ? 'is-review' : ''}" id="qspot-review-btn" onclick="QuestionSpotlight.toggleStar(${q.lc_number})">
            <span>${q.needs_review ? '★' : '☆'}</span>
            <span>${q.needs_review ? 'In Review' : 'Needs Review'}</span>
          </button>
          ${complexityHtml}
        </div>

        ${pillsHtml}

        <div class="qspot-actions-label">Quick Actions</div>
        <div class="qspot-actions-grid">
          <a class="qspot-action qspot-action--primary" href="${safeUrl}" target="_blank" rel="noopener">
            <span class="qspot-action-ico">↗</span>
            <span class="qspot-action-text">
              <span>Solve on ${escapeHtml(platform)}</span>
              <span class="qspot-action-sub">${safeUrl.replace(/^https?:\/\//, '')}</span>
            </span>
          </a>

          <button class="qspot-action" onclick="QuestionSpotlight.runAction('solution')">
            <span class="qspot-action-ico">⤢</span>
            <span class="qspot-action-text">
              <span>Solution &amp; Notes</span>
              <span class="qspot-action-sub">${escapeHtml(solSub)}</span>
            </span>
          </button>

          <button class="qspot-action" onclick="QuestionSpotlight.runAction('hint')">
            <span class="qspot-action-ico">💡</span>
            <span class="qspot-action-text">
              <span>AI Hint</span>
              <span class="qspot-action-sub">Gentle nudge, no spoilers</span>
            </span>
          </button>

          <button class="qspot-action" onclick="QuestionSpotlight.runAction('analyze')">
            <span class="qspot-action-ico">🤖</span>
            <span class="qspot-action-text">
              <span>Analyze Code</span>
              <span class="qspot-action-sub">Complexity &amp; review</span>
            </span>
          </button>

          <button class="qspot-action" onclick="QuestionSpotlight.runAction('mock')">
            <span class="qspot-action-ico">💬</span>
            <span class="qspot-action-text">
              <span>Mock Interview</span>
              <span class="qspot-action-sub">Socratic chat with Snowy</span>
            </span>
          </button>

          <button class="qspot-action" onclick="QuestionSpotlight.runAction('similar')">
            <span class="qspot-action-ico">🧭</span>
            <span class="qspot-action-text">
              <span>Similar Problems</span>
              <span class="qspot-action-sub">Find related patterns</span>
            </span>
          </button>

          ${ghostBtn}
        </div>

        <div class="qspot-foot">
          <button class="qspot-jump-btn" onclick="QuestionSpotlight.jumpToRow(${q.lc_number})">
            Jump to row in table →
          </button>
          <span class="qspot-hint-key">Press Esc to close</span>
        </div>
      </div>
    `;
  },

  open(lcNumber, { syncUrl = true } = {}) {
    const lc = Number(lcNumber);
    const q = state.questions.find((x) => Number(x.lc_number) === lc);
    if (!q) {
      showToast(`Problem #${lcNumber} isn't in the tracker yet.`, 'error');
      this._clearUrlQ();
      return false;
    }

    const cssReady = this._loadCSS();
    const overlay = this._ensureDom();
    const si = sectionIndexFor(q.lc_number);

    this._currentLc = q.lc_number;
    overlay.innerHTML = this._renderContent(q, si);

    if (syncUrl) {
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('q', String(q.lc_number));
        history.replaceState(null, '', u.pathname + u.search + u.hash);
      } catch {}
    }

    lockScroll();
    this._isOpen = true;
    Promise.race([cssReady, new Promise((r) => setTimeout(r, 180))]).then(() => {
      if (this._isOpen) requestAnimationFrame(() => overlay.classList.add('open'));
    });
    return true;
  },

  close({ clearUrl = true } = {}) {
    if (!this._overlay || !this._isOpen) return;
    this._isOpen = false;
    this._overlay.classList.remove('open');
    unlockScroll();
    if (clearUrl) this._clearUrlQ();
  },

  _clearUrlQ() {
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.has('q')) {
        u.searchParams.delete('q');
        history.replaceState(null, '', u.pathname + u.search + u.hash);
      }
    } catch {}
  },

  async toggleDone(lc, si) {
    ensureSectionRendered(si);
    await toggleCheck(lc, si);
    const q = state.questions.find((x) => x.lc_number === lc);
    const btn = document.getElementById('qspot-done-btn');
    if (btn && q) {
      btn.classList.toggle('is-done', !!q.is_done);
      btn.innerHTML = `<span>${q.is_done ? '✓' : '○'}</span><span>${q.is_done ? 'Solved' : 'Mark Solved'}</span>`;
    }
  },

  async toggleStar(lc) {
    const q = state.questions.find((x) => x.lc_number === lc);
    if (!q) return;
    const rowStar = document.querySelector(`#row-${lc} .review-star`);
    const dummy = document.createElement('span');
    await toggleReview(lc, rowStar || dummy);
    const btn = document.getElementById('qspot-review-btn');
    if (btn) {
      btn.classList.toggle('is-review', !!q.needs_review);
      btn.innerHTML = `<span>${q.needs_review ? '★' : '☆'}</span><span>${q.needs_review ? 'In Review' : 'Needs Review'}</span>`;
    }
  },

  async copyLink(lc) {
    const shareUrl = `${window.location.origin}/?q=${encodeURIComponent(lc)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      const btn = document.getElementById('qspot-copy-btn');
      if (btn) {
        btn.classList.add('copied');
        btn.textContent = '✓ Copied';
        setTimeout(() => {
          btn.classList.remove('copied');
          btn.textContent = '🔗 Share';
        }, 1800);
      }
      showToast('Link copied ✓', 'success');
    } catch {
      showToast(shareUrl, 'info');
    }
  },

  jumpToRow(lc, afterJump) {
    const si = sectionIndexFor(lc);
    this.close();
    if (si === -1) return;

    resetFiltersForJump();
    smoothTransition(() => {
      // Collapse other sections so layout height is predictable and matches toggleSection behavior
      document.querySelectorAll('.section').forEach((s) => s.classList.add('collapsed'));
      const secEl = document.getElementById(`sec-${si}`);
      if (!secEl) return;
      secEl.classList.remove('collapsed');

      // Synchronously render real rows (never skeleton rows) before measuring/scrolling
      ensureSectionRendered(si);
      applyFilters({ preserveOpen: true });

      const scrollToTarget = () => {
        const tr = document.getElementById(`row-${lc}`);
        if (!tr) return;
        const targetY = Math.max(
          0,
          tr.getBoundingClientRect().top + window.scrollY - Math.min(window.innerHeight * 0.35, 280)
        );
        if (window.__lenis) {
          window.__lenis.resize?.();
          window.__lenis.scrollTo(targetY, { duration: 0.35 });
        } else {
          window.scrollTo({ top: targetY, behavior: 'smooth' });
        }
        tr.style.transition = 'background-color 0.35s ease, box-shadow 0.35s ease';
        tr.style.backgroundColor = 'rgba(124,106,247,0.22)';
        tr.style.boxShadow = 'inset 3px 0 0 var(--accent)';
        setTimeout(() => {
          tr.style.backgroundColor = '';
          tr.style.boxShadow = '';
        }, 3500);
        if (afterJump) setTimeout(afterJump, 380);
      };

      // Wait for the 0.38s CSS grid expand/collapse transition before measuring final Y
      const settleMs = window.__perfTier === 'lite' ? 30 : 420;
      setTimeout(scrollToTarget, settleMs);
    });
  },

  runAction(type) {
    const lc = this._currentLc;
    const q = state.questions.find((x) => x.lc_number === lc);
    if (!q) return;

    const platform = detectPlatform(q.url);
    const safeUrl = (q.url || '').match(/^https?:\/\//) ? q.url : '#';

    switch (type) {
      case 'solution':
        window.SolutionModal?.open(lc);
        break;
      case 'mock':
        this.close();
        window.SocraticChat?.open(lc, q.name || '', q.difficulty, safeUrl, platform);
        break;
      case 'ghost':
        this.close();
        window.GhostEngine?.summon(lc, q.name || '', null, platform, q.difficulty);
        break;
      case 'hint':
        this.jumpToRow(lc, () => window.AI?.getHint(lc));
        break;
      case 'analyze':
        this.jumpToRow(lc, () => window.AI?.analyze(lc));
        break;
      case 'similar':
        this.jumpToRow(lc, () => window.SimilarProblems?.toggle(lc));
        break;
    }
  },

  /**
   * Checks URL `?q=` or `sessionStorage.pending_q` once after boot and opens
   * the Question Spotlight modal if present.
   */
  consumeDeepLink() {
    let q = '';
    try {
      const fromUrl = new URLSearchParams(window.location.search).get('q') || '';
      if (/^\d+$/.test(fromUrl)) q = fromUrl;
      if (!q) {
        const fromStore = sessionStorage.getItem('pending_q') || '';
        if (/^\d+$/.test(fromStore)) q = fromStore;
      }
      sessionStorage.removeItem('pending_q');
    } catch {}
    if (!q) return false;
    return this.open(q, { syncUrl: true });
  },
};

window.QuestionSpotlight = QuestionSpotlight;
