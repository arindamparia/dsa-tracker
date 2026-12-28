import { state } from './state.js';
import { Cache, UserCache } from './cache.js';
import { render, renderSkeletonSections } from './render.js';
import { showToast } from './toast.js';
import { buildSearchIndex } from './filters.js';
import { smoothTransition, lockScroll, unlockScroll } from './utils.js';

const PROGRESS_FIELDS = ['is_done','solution','notes','needs_review','time_complexity',
  'space_complexity','ai_analysis','srs_interval_index','srs_last_reviewed_at','updated_at','solved_at'];

async function revalidateProgress() {
  if (!window._clerk?.user) return;
  try {
    const res = await fetch('/api/get-progress', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok || !Array.isArray(data.progress)) return;

    const map = Object.fromEntries(data.progress.map(p => [p.lc_number, p]));

    let changed = false;
    for (const q of state.questions) {
      const p = map[q.lc_number];
      if (!p) continue;
      for (const f of PROGRESS_FIELDS) {
        if (q[f] !== p[f]) { q[f] = p[f]; changed = true; }
      }
    }

    Cache.touchProgress();
    if (changed) {
      Cache.set(state.questions);
      smoothTransition(() => render());
    }
  } catch {}
}

function applyUserProfile(data) {
  state.isSubscribed     = data.is_subscribed     ?? false;
  state.remindersEnabled = data.reminders_enabled ?? false;
  state.reminderEmail    = data.reminder_email    ?? null;
  state.userName         = data.user_name         ?? null;
  state.userPhone        = data.user_phone        ?? null;
  state.userRole         = data.user_role         ?? 'USER';
  state.clerkName        = data.clerk_name        ?? null;
  state.imageUrl         = data.image_url         ?? null;
  state.aiAccess         = data.ai_access         ?? true;
  state.aiDailyLimit     = data.ai_daily_limit    ?? 4;

  // Keep cached daily quota badge in sync when a user is upgraded/downgraded live
  try {
    const day = new Date().toISOString().slice(0, 10);
    const saved = JSON.parse(localStorage.getItem('dsa_ai_quota_v1') || 'null');
    if (saved && saved.day === day) {
      if (state.userRole === 'ADMIN') {
        const next = { day, unlimited: true, used: saved.used || 0, limit: null, remaining: null };
        state.aiQuota = next;
        localStorage.setItem('dsa_ai_quota_v1', JSON.stringify(next));
      } else {
        const base = Number(state.aiDailyLimit) || 4;
        const limit = state.isSubscribed && base < 10 ? 10 : base;
        const used = Math.max(0, Number(saved.used || 0));
        const next = { day, unlimited: false, used, limit, remaining: Math.max(0, limit - used) };
        state.aiQuota = next;
        localStorage.setItem('dsa_ai_quota_v1', JSON.stringify(next));
      }
    }
  } catch {}
}

let _lastUserSyncMs = 0;
let _hasSyncedOnce = false;
const USER_SYNC_MIN_GAP_MS = 10 * 1000; // debounce rapid focus/visibility switches
const USER_POLL_INTERVAL_MS = 30 * 1000; // near-instant plan/role sync while tab is visible

function _syncRoleUI() {
  const isAdmin = state.userRole === 'ADMIN';
  const adminBtn = document.getElementById('btn-admin-panel');
  if (adminBtn) adminBtn.style.display = isAdmin ? '' : 'none';
  const fbHeader = document.getElementById('btn-feedback-header');
  if (fbHeader) fbHeader.style.display = isAdmin ? 'none' : '';
}

function _syncProfileModalUI() {
  const planBadge = document.getElementById('up-plan-badge');
  if (planBadge) planBadge.style.display = state.isSubscribed ? 'inline-flex' : 'none';
  const strip = document.getElementById('up-status-strip');
  if (!strip) return;
  const isAdmin = state.userRole === 'ADMIN';
  const aiOn = state.aiAccess !== false;
  const baseLim = state.aiDailyLimit ?? 4;
  const effectiveLim = state.isSubscribed && baseLim < 10 ? 10 : baseLim;
  const chips = [];
  if (isAdmin) {
    chips.push('<span class="up-status-chip up-status-chip--admin">🛡 ADMIN</span>');
    chips.push('<span class="up-status-chip up-status-chip--ai">⚡ AI: Unlimited</span>');
  } else {
    if (!state.isSubscribed) chips.push('<span class="up-status-chip">Free Plan</span>');
    chips.push(
      aiOn
        ? `<span class="up-status-chip up-status-chip--ai">⚡ AI: ${effectiveLim}/day</span>`
        : '<span class="up-status-chip up-status-chip--off">⏸ AI Paused</span>'
    );
  }
  strip.innerHTML = chips.join('');
}

export async function refreshUserSettings(force = false) {
  if (!window._clerk?.user) return;

  const now = Date.now();
  // Respect TTL unless forced; even forced calls debounce rapid bursts (e.g. tab flicker)
  if (!force && UserCache.get()) return;
  if (force && _hasSyncedOnce && now - _lastUserSyncMs < USER_SYNC_MIN_GAP_MS) return;
  _lastUserSyncMs = now;

  try {
    const prev = {
      loaded: _hasSyncedOnce,
      isSubscribed: !!state.isSubscribed,
      userRole: state.userRole || 'USER',
      aiAccess: state.aiAccess !== false,
      aiDailyLimit: state.aiDailyLimit ?? 4,
    };

    const url = _hasSyncedOnce
      ? '/api/get-user-settings?check=1'
      : '/api/get-user-settings';
    const res  = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok) return;
    applyUserProfile(data);
    _hasSyncedOnce = true;

    UserCache.set({
      is_subscribed:     data.is_subscribed,   // gates AI analysis — must survive a reload from cache
      reminders_enabled: data.reminders_enabled,
      reminder_email:    data.reminder_email,
      user_name:         data.user_name,
      user_phone:        data.user_phone,
      clerk_name:        data.clerk_name,
      user_role:         data.user_role,
      image_url:         data.image_url ?? null,
      ai_access:         data.ai_access ?? true,
      ai_daily_limit:    data.ai_daily_limit ?? 4,
    });
    if (state.userName) {
      const nameSpan = document.querySelector('#hdr-user-meta .hdr-chip-name');
      if (nameSpan) nameSpan.textContent = state.userName;
    }
    if (state.imageUrl) {
      const existingAvatar = document.querySelector('#hdr-user-meta .hdr-avatar');
      if (existingAvatar && existingAvatar.tagName !== 'IMG') {
        const img = document.createElement('img');
        img.className = 'hdr-avatar';
        img.src = state.imageUrl;
        img.alt = '';
        existingAvatar.replaceWith(img);
      } else if (existingAvatar && existingAvatar.src !== state.imageUrl) {
        existingAvatar.src = state.imageUrl;
      }
    }

    _syncRoleUI();
    _syncProfileModalUI();

    // Live upgrade / role-change notifications when already using the app
    if (prev.loaded) {
      if (prev.userRole !== 'ADMIN' && state.userRole === 'ADMIN') {
        showToast('🛡 You have been promoted to Admin! Admin Panel unlocked.', 'success');
      } else if (!prev.isSubscribed && state.isSubscribed) {
        showToast('✨ Welcome to AlgoTracker Pro! Your new AI limits are active.', 'success');
      } else if (!prev.aiAccess && state.aiAccess) {
        showToast('⚡ AI features are now unlocked on your account!', 'success');
      } else if (state.aiDailyLimit > prev.aiDailyLimit) {
        showToast(`⚡ Your daily AI limit is now ${state.aiDailyLimit}/day.`, 'success');
      }
    }
  } catch {}
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshUserSettings(true);
  }
});
window.addEventListener('focus', () => {
  if (document.visibilityState === 'visible') {
    refreshUserSettings(true);
  }
});
setInterval(() => {
  if (document.visibilityState === 'visible' && window._clerk?.user) {
    refreshUserSettings(false);
  }
}, USER_POLL_INTERVAL_MS);

export async function boot(onReady) {
  const cachedProfile = UserCache.getStale();
  if (cachedProfile) applyUserProfile(cachedProfile);

  const cached = Cache.get();
  if (cached) {
    state.questions = cached;
    buildSearchIndex();
    smoothTransition(() => {
      renderSkeletonSections();
      onReady?.();
    });
    // Render immediately from cache — don't block on user settings
    if (state.questions.length) {
      smoothTransition(() => render());
    }
    // Background progress revalidation if stale (>15 min)
    if (Cache.isProgressStale()) {
      revalidateProgress();
    }
    // Always revalidate profile in background (stale-while-revalidate) so upgrades apply fast
    refreshUserSettings(true);
  } else {
    await bootFresh(onReady);
  }
}

export async function bootFresh(onReady) {
  if (!window._clerk?.user) return;
  smoothTransition(() => {
    renderSkeletonSections();
    onReady?.();
  });
  try {
    const res = await fetch('/api/get-questions', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    state.questions = data.questions;
    buildSearchIndex();
    Cache.set(state.questions);
    Cache.touchProgress(); // fresh load counts as progress revalidation
    smoothTransition(() => render());
    // Always revalidate profile in background (stale-while-revalidate) so upgrades apply fast
    refreshUserSettings(true);
  } catch (err) {
    document.getElementById('sections').innerHTML =
      `<div class="error-msg">⚠ Something went wrong. Please check your connection and try again.<br><br>
       <button class="btn-secondary" onclick="bootFresh()" style="margin:auto;display:block">Try Again</button></div>`;
  }
}

export const RefreshModal = {
  open() {
    lockScroll();
    document.getElementById('refresh-modal').classList.add('open');
  },
  close() {
    document.getElementById('refresh-modal').classList.remove('open');
    unlockScroll();
  },
  handleOverlayClick(e) {
    if (e.target === document.getElementById('refresh-modal')) this.close();
  },
  confirm() {
    this.close();
    Cache.clear();
    setTimeout(async () => {
      await bootFresh();
      showToast('Questions updated ✓', 'success');
    }, 250);
  }
};
