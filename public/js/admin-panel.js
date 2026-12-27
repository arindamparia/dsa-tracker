/**
 * Upgraded AdminPanel — live stats, full user manager (Role, Pro, AI, Daily Limit,
 * single-user comeback email, email notification toggle), and Broadcast Composer
 * (audience targeting, live count preview, test-send to self, confirmation).
 */
import { lockScroll, unlockScroll } from './utils.js';
import { showToast } from './toast.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timeAgo(date) {
  const s = Math.floor((Date.now() - date) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 2592000) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / 2592000)}mo ago`;
}

export const AdminPanel = {
  _id: 'admin-panel-modal',
  _searchTimer: null,
  _userCache: [],
  _filter: 'all',
  _search: '',
  _callerEmail: '',
  _ownerEmail: '',
  _audience: 'inactive',
  _mode: 'marketing',
  _cssLoaded: false,
  _delegated: false,

  _loadCSS() {
    if (this._cssLoaded) return;
    this._cssLoaded = true;
    const href = 'css/admin-panel.css';
    if (document.querySelector(`link[href="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  },

  _bindEvents() {
    if (this._delegated) return;
    this._delegated = true;

    const modal = document.getElementById(this._id);
    if (!modal) return;

    modal.addEventListener('click', (e) => {
      const filterBtn = e.target.closest('[data-ap-filter]');
      if (filterBtn) {
        this.setFilter(filterBtn.dataset.apFilter);
        return;
      }
      const audBtn = e.target.closest('[data-ap-aud]');
      if (audBtn) {
        this.setAudience(audBtn.dataset.apAud);
        return;
      }
      const modeBtn = e.target.closest('[data-ap-mode]');
      if (modeBtn) {
        this.setMode(modeBtn.dataset.apMode);
        return;
      }
      const actBtn = e.target.closest('[data-ap-action]');
      if (actBtn) {
        const { apAction, apEmail, apValue } = actBtn.dataset;
        if (apAction === 'sub') this.setSubscribed(apEmail, apValue === 'true');
        else if (apAction === 'ai') this.setAiAccess(apEmail, apValue === 'true');
        else if (apAction === 'role') this.setRole(apEmail, apValue);
        else if (apAction === 'comeback') this.sendComebackToUser(apEmail, actBtn);
      }
    });

    modal.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-ap-limit]');
      if (sel) {
        this.setDailyLimit(sel.dataset.apLimit, Number(sel.value));
      }
    });
  },

  _shouldNotify() {
    const el = document.getElementById('ap-notify-email');
    return el ? el.checked : true;
  },

  open() {
    this._loadCSS();
    this._bindEvents();
    this.showHome();
    lockScroll();
    document.getElementById(this._id)?.classList.add('open');
    this.loadStats();
  },

  close() {
    this.showHome();
    document.getElementById(this._id)?.classList.remove('open');
    unlockScroll();
  },

  handleOverlayClick(e) {
    if (e.target === document.getElementById(this._id)) this.close();
  },

  showHome() {
    const home = document.getElementById('ap-home-view');
    const users = document.getElementById('ap-user-manager');
    const bc = document.getElementById('ap-broadcast-view');
    if (home) home.style.display = '';
    if (users) users.style.display = 'none';
    if (bc) bc.style.display = 'none';
  },

  openUserManager() {
    const home = document.getElementById('ap-home-view');
    const users = document.getElementById('ap-user-manager');
    const bc = document.getElementById('ap-broadcast-view');
    if (home) home.style.display = 'none';
    if (bc) bc.style.display = 'none';
    if (users) users.style.display = 'block';
    this._filter = 'all';
    this._search = '';
    const searchEl = document.getElementById('ap-user-search');
    if (searchEl) searchEl.value = '';
    this._syncFilterPills();
    this.fetchUsers();
  },

  closeUserManager() {
    this.showHome();
    this.loadStats();
  },

  openBroadcast() {
    const home = document.getElementById('ap-home-view');
    const users = document.getElementById('ap-user-manager');
    const bc = document.getElementById('ap-broadcast-view');
    if (home) home.style.display = 'none';
    if (users) users.style.display = 'none';
    if (bc) bc.style.display = 'block';
    const status = document.getElementById('ap-bc-status');
    if (status) { status.style.display = 'none'; status.textContent = ''; }
    this.setMode(this._mode || 'marketing');
    this.setAudience(this._audience || 'inactive');
  },

  async loadStats() {
    const grid = document.getElementById('ap-stats-grid');
    if (!grid) return;
    try {
      const res = await fetch('/api/admin-users?stats=1');
      const data = await res.json();
      if (!data.ok || !data.stats) return;
      const s = data.stats;
      grid.innerHTML = `
        <div class="ap-stat-card"><div class="ap-stat-val">${s.total_users ?? 0}</div><div class="ap-stat-lbl">Total Users</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val ap-stat-val--easy">${s.active_7d ?? 0}</div><div class="ap-stat-lbl">Active (7d)</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val ap-stat-val--medium">${s.inactive_7d ?? 0}</div><div class="ap-stat-lbl">Inactive 7d+</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val ap-stat-val--accent">${s.subscribed ?? 0}</div><div class="ap-stat-lbl">Pro Users</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val ap-stat-val--hard">${s.admins ?? 0}</div><div class="ap-stat-lbl">Admins</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val">${s.total_solves ?? 0}</div><div class="ap-stat-lbl">Total Solves</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val">${s.total_questions ?? 0}</div><div class="ap-stat-lbl">Questions</div></div>
        <div class="ap-stat-card"><div class="ap-stat-val">${s.total_feedback ?? 0}</div><div class="ap-stat-lbl">Feedback</div></div>
      `;
    } catch {}
  },

  _syncFilterPills() {
    document.querySelectorAll('[data-ap-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.apFilter === this._filter);
    });
  },

  setFilter(filter) {
    this._filter = filter || 'all';
    this._syncFilterPills();
    this.fetchUsers();
  },

  onSearchInput(val) {
    clearTimeout(this._searchTimer);
    this._search = (val || '').trim();
    this._searchTimer = setTimeout(() => this.fetchUsers(), 280);
  },

  async fetchUsers() {
    const list = document.getElementById('ap-user-list');
    if (!list) return;
    list.innerHTML = `<div style="text-align:center;padding:28px;color:var(--text-muted);font-size:13px;">Loading users…</div>`;

    try {
      const params = new URLSearchParams();
      if (this._search) params.set('q', this._search);
      if (this._filter && this._filter !== 'all') params.set('filter', this._filter);
      const res = await fetch(`/api/admin-users?${params.toString()}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Failed to load users');
      this._userCache = data.users || [];
      this._callerEmail = (data.caller_email || '').toLowerCase();
      this._ownerEmail = (data.owner_email || '').toLowerCase();
      this.renderUsers(this._userCache);
    } catch (err) {
      list.innerHTML = `<div style="text-align:center;padding:28px;color:var(--hard);font-size:13px;">⚠ ${esc(err.message)}</div>`;
    }
  },

  renderUsers(users) {
    const list = document.getElementById('ap-user-list');
    const total = document.getElementById('ap-user-total');
    if (!list) return;
    if (total) total.textContent = `${users.length} user${users.length !== 1 ? 's' : ''}`;

    if (!users.length) {
      list.innerHTML = `<div style="text-align:center;padding:28px;color:var(--text-muted);font-size:13px;">No matching users found.</div>`;
      return;
    }

    list.innerHTML = users.map((u) => {
      const email = String(u.email || '').toLowerCase();
      const name = u.name || '—';
      const initial = esc((u.name || email || '?')[0].toUpperCase());
      const lastSeen = u.last_active ? timeAgo(new Date(u.last_active)) : 'never';
      const solved = u.solved_count ?? 0;
      const isAdmin = u.role === 'ADMIN';
      const isPro = !!u.is_subscribed;
      const aiOn = u.ai_access !== false;
      const dailyLim = u.ai_daily_limit ?? 4;
      const isOwner = email === this._ownerEmail;
      const isSelf = email === this._callerEmail;
      const lockDemote = isAdmin && (isOwner || isSelf);

      const avatarInner = u.image_url
        ? `<img src="${esc(u.image_url)}" alt="" />`
        : initial;

      const chips = [
        isAdmin ? `<span class="ap-chip ap-chip--admin">Admin</span>` : '',
        isPro ? `<span class="ap-chip ap-chip--pro">Pro</span>` : '',
        !aiOn ? `<span class="ap-chip ap-chip--aioff">AI Off</span>` : '',
        u.broadcast_unsubscribed ? `<span class="ap-chip ap-chip--unsub">Unsub</span>` : '',
      ].join('');

      const limitOptions = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50];
      if (!limitOptions.includes(dailyLim)) limitOptions.push(dailyLim);
      limitOptions.sort((a, b) => a - b);

      return `
        <div class="ap-user-card">
          <div class="ap-user-top">
            <div class="ap-avatar">${avatarInner}</div>
            <div class="ap-user-info">
              <div class="ap-user-name-row">
                <span class="ap-user-name" title="${esc(name)}">${esc(name)}</span>
                ${chips}
              </div>
              <div class="ap-user-email" title="${esc(email)}">${esc(email)}</div>
              <div class="ap-user-meta">Active ${esc(lastSeen)} &middot; <strong style="color:var(--text-dim);">${solved} solved</strong> &middot; ${u.reminders_enabled ? '🔔 Reminders on' : 'Reminders off'}</div>
            </div>
          </div>
          <div class="ap-user-controls">
            <button class="ap-ctrl-btn ${isPro ? 'is-pro' : ''}" data-ap-action="sub" data-ap-email="${esc(email)}" data-ap-value="${!isPro}">
              ${isPro ? '✨ Pro' : '☆ Make Pro'}
            </button>
            <button class="ap-ctrl-btn ${aiOn ? 'is-on' : ''}" data-ap-action="ai" data-ap-email="${esc(email)}" data-ap-value="${!aiOn}">
              ${aiOn ? '⚡ AI On' : '⏸ AI Off'}
            </button>
            <button class="ap-ctrl-btn ${isAdmin ? 'is-admin' : ''}" data-ap-action="role" data-ap-email="${esc(email)}" data-ap-value="${isAdmin ? 'USER' : 'ADMIN'}" ${lockDemote ? `disabled title="${isOwner ? 'Owner cannot be demoted' : 'Cannot demote yourself'}"` : ''}>
              ${isAdmin ? '🛡 Demote' : '🛡 Promote'}
            </button>
            <select class="ap-limit-select" data-ap-limit="${esc(email)}" title="Daily AI analysis limit">
              ${limitOptions.map((n) => `<option value="${n}"${n === dailyLim ? ' selected' : ''}>${n}/day</option>`).join('')}
            </select>
            <button class="ap-ctrl-btn ap-mail-btn" data-ap-action="comeback" data-ap-email="${esc(email)}" title="Send personalized comeback email">
              ✉ Comeback Mail
            </button>
          </div>
        </div>`;
    }).join('');
  },

  async _mutateUser(payload, successMsg) {
    const res = await fetch('/api/admin-users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, send_email: this._shouldNotify() }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Action failed');

    const idx = this._userCache.findIndex((u) => u.email.toLowerCase() === payload.target_email.toLowerCase());
    if (idx !== -1 && data.user) {
      this._userCache[idx] = { ...this._userCache[idx], ...data.user };
    }
    this.renderUsers(this._userCache);
    const mailNote = data.email_queued ? ' (email sent)' : '';
    showToast(`${successMsg}${mailNote}`, 'success');
  },

  async setSubscribed(email, value) {
    try {
      await this._mutateUser(
        { action: 'set_subscribed', target_email: email, value },
        value ? `Upgraded to Pro — ${email}` : `Moved to Free — ${email}`
      );
    } catch (err) {
      showToast(`Failed: ${err.message}`, 'error');
    }
  },

  async setAiAccess(email, value) {
    try {
      await this._mutateUser(
        { action: 'set_ai_access', target_email: email, value },
        value ? `AI enabled — ${email}` : `AI paused — ${email}`
      );
    } catch (err) {
      showToast(`Failed: ${err.message}`, 'error');
    }
  },

  async setRole(email, newRole) {
    const msg = newRole === 'ADMIN'
      ? `Promote ${email} to ADMIN? They will also get Pro status, Unlimited AI, and full Admin Panel access.`
      : `Remove ADMIN access from ${email}? (Pro status is unchanged.)`;
    if (!confirm(msg)) return;
    try {
      await this._mutateUser(
        { action: 'set_role', target_email: email, value: newRole },
        newRole === 'ADMIN' ? `Promoted to Admin — ${email}` : `Demoted to User — ${email}`
      );
    } catch (err) {
      showToast(`Failed: ${err.message}`, 'error');
    }
  },

  async setDailyLimit(email, limit) {
    try {
      await this._mutateUser(
        { action: 'set_daily_limit', target_email: email, value: limit },
        `Daily limit → ${limit}/day — ${email}`
      );
    } catch (err) {
      showToast(`Failed: ${err.message}`, 'error');
    }
  },

  async sendComebackToUser(email, btn) {
    if (!confirm(`Send the personalized "5× Faster / Comeback" email to ${email}?`)) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    try {
      const res = await fetch('/api/admin-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send_comeback', target_email: email }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Email failed');
      showToast(`Comeback email sent to ${email} ✓`, 'success');
    } catch (err) {
      showToast(`Failed: ${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✉ Comeback Mail'; }
    }
  },

  // ── Broadcast Campaign Composer ─────────────────────────────────
  setMode(mode) {
    this._mode = mode === 'transactional' ? 'transactional' : 'marketing';
    document.querySelectorAll('[data-ap-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.apMode === this._mode);
    });
    const draftBtn = document.getElementById('ap-bc-draft-btn');
    const sendBtn = document.getElementById('ap-bc-send-btn');
    if (draftBtn) draftBtn.style.display = this._mode === 'marketing' ? '' : 'none';
    if (sendBtn) {
      sendBtn.textContent = this._mode === 'marketing' ? 'Sync & Send Campaign' : 'Sync & Send Direct';
    }
    this._renderBroadcastPreview();
  },

  _renderBroadcastPreview() {
    const preview = document.getElementById('ap-bc-preview');
    if (!preview || typeof this._recipientCount !== 'number') return;
    const labels = {
      all: 'subscribed users',
      inactive: 'inactive users (7d+)',
      subscribed: 'Pro users',
      admins: 'admins',
    };
    const isMarketing = this._mode === 'marketing';
    if (isMarketing && this._audience === 'admins') {
      preview.innerHTML = `Will target <strong>${this._recipientCount}</strong> admins. Admins doesn't have a Marketing segment — switch to <strong>Personalized Direct</strong> above.`;
      return;
    }
    const modeNote = isMarketing
      ? '<br><span style="color:var(--easy);">✓ Live-syncs <strong>General</strong>, <strong>Inactive 7d+</strong>, <strong>Pro Users</strong> &amp; unsubscribes from DB right before sending. Uses <strong>0 transactional quota</strong>.</span>'
      : '<br><span style="color:var(--medium);">Personalized with each user\'s solved count &amp; direct <code>/?q=</code> link via <code>batch.send()</code> (counts toward 100/day free cap). Also syncs segments before send.</span>';
    preview.innerHTML = `Will email <strong>${this._recipientCount}</strong> ${labels[this._audience] || 'users'} (excludes unsubscribed).${modeNote}`;
  },

  async syncResendContacts(btn) {
    const status = document.getElementById('ap-bc-status');
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing…'; }
    if (status) {
      status.className = 'ap-bc-status';
      status.style.display = 'block';
      status.textContent = 'Computing live segments (General, Inactive 7d+, Pro Users) from DB & syncing to Resend…';
    }
    try {
      const res = await fetch('/api/sync-resend-contacts', { method: 'POST' });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Sync failed');
      const t = data.totals || {};
      const c = data.changes || {};
      const addedTotal = (c.added?.general || 0) + (c.added?.inactive_7d || 0) + (c.added?.pro || 0);
      const removedTotal = (c.removed?.general || 0) + (c.removed?.inactive_7d || 0) + (c.removed?.pro || 0);
      const msg = `✓ Synced with Resend: ${t.general ?? 0} General · ${t.inactive_7d ?? 0} Inactive 7d+ · ${t.pro ?? 0} Pro · ${t.unsubscribed ?? 0} Unsub (+${c.contacts_created ?? 0} created, ${addedTotal} added, ${removedTotal} removed${data.failed ? `, ${data.failed} failed` : ''})`;
      if (status) {
        status.className = 'ap-bc-status ok';
        status.textContent = msg;
      }
      showToast('Resend segments synced ✓', 'success');
    } catch (err) {
      if (status) {
        status.className = 'ap-bc-status err';
        status.textContent = `⚠ ${err.message}`;
      }
      showToast(`Sync failed: ${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '↻ Sync Resend'; }
    }
  },

  async setAudience(audience) {
    this._audience = audience;
    document.querySelectorAll('[data-ap-aud]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.apAud === audience);
    });
    const preview = document.getElementById('ap-bc-preview');
    if (preview) preview.textContent = 'Counting recipients…';
    try {
      const res = await fetch(`/api/trigger-broadcast?audience=${encodeURIComponent(audience)}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Count failed');
      this._recipientCount = data.count ?? 0;
      this._renderBroadcastPreview();
    } catch (err) {
      if (preview) preview.textContent = `Could not count recipients: ${err.message}`;
    }
  },

  async sendBroadcast({ testOnly = false, draftOnly = false } = {}) {
    const status = document.getElementById('ap-bc-status');
    const sendBtn = document.getElementById('ap-bc-send-btn');
    const draftBtn = document.getElementById('ap-bc-draft-btn');
    const testBtn = document.getElementById('ap-bc-test-btn');
    const customSubject = (document.getElementById('ap-bc-subject')?.value || '').trim();
    const customNote = (document.getElementById('ap-bc-note')?.value || '').trim();
    const mode = draftOnly ? 'marketing_draft' : (testOnly ? 'transactional' : (this._mode || 'marketing'));

    if (mode.startsWith('marketing') && this._audience === 'admins') {
      showToast('Switch to Personalized Direct to email Admins.', 'error');
      return;
    }

    if (!testOnly && !draftOnly) {
      const countText = typeof this._recipientCount === 'number' ? this._recipientCount : '?';
      const kind = mode === 'marketing' ? 'Marketing Broadcast' : 'Direct Batch Email';
      if (!confirm(`Sync all Resend segments from DB and send ${kind} to ${countText} recipient(s) in "${this._audience}"?`)) return;
    }

    if (sendBtn) sendBtn.disabled = true;
    if (draftBtn) draftBtn.disabled = true;
    if (testBtn) testBtn.disabled = true;
    if (status) {
      status.className = 'ap-bc-status';
      status.style.display = 'block';
      status.textContent = testOnly
        ? 'Sending test email to your inbox…'
        : draftOnly
          ? 'Syncing live segments & creating draft in Resend…'
          : 'Syncing live segments & sending campaign…';
    }

    try {
      const res = await fetch('/api/trigger-broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audience: this._audience,
          mode,
          custom_subject: customSubject,
          custom_note: customNote,
          test_only: testOnly,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Broadcast failed');

      if (draftOnly && data.broadcast_url) {
        if (status) {
          status.className = 'ap-bc-status ok';
          status.innerHTML = `✓ Segments synced &amp; draft saved (${data.total ?? 0} recipients) — <a href="${esc(data.broadcast_url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;font-weight:700;">Open in Resend →</a>`;
        }
        showToast('Draft created in Resend ✓', 'success');
      } else if (mode === 'marketing' && data.broadcast_url) {
        const msg = `✓ Segments synced & Marketing Broadcast sent (${data.total ?? 0} recipients)`;
        if (status) {
          status.className = 'ap-bc-status ok';
          status.innerHTML = `${esc(msg)} — <a href="${esc(data.broadcast_url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;font-weight:700;">View stats →</a>`;
        }
        showToast(msg, 'success');
      } else {
        const msg = testOnly
          ? `✓ Test email sent (${data.sent}/${data.total}) — check your inbox!`
          : `✓ Campaign complete: ${data.sent}/${data.total} sent${data.failed ? `, ${data.failed} failed` : ''}.`;
        if (status) {
          status.className = 'ap-bc-status ok';
          status.textContent = msg;
        }
        showToast(msg, 'success');
      }
    } catch (err) {
      if (status) {
        status.className = 'ap-bc-status err';
        status.textContent = `⚠ ${err.message}`;
      }
      showToast(err.message || 'Broadcast failed', 'error');
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      if (draftBtn) draftBtn.disabled = false;
      if (testBtn) testBtn.disabled = false;
    }
  },
};

window.AdminPanel = AdminPanel;
