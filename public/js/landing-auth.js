/* Lightweight Clerk loader for public SEO & landing pages.
   Never blocks first paint or hides content from visitors/crawlers. */
(function () {
  const PK_TTL = 5 * 60 * 1000;
  const _pkPromise = (() => {
    try {
      const cached = JSON.parse(sessionStorage.getItem('_cpk') || 'null');
      if (cached?.pk && Date.now() - cached.t < PK_TTL) return Promise.resolve(cached.pk);
    } catch {}
    return fetch('/api/clerk-config')
      .then((r) => r.json())
      .then(({ pk }) => {
        if (pk) sessionStorage.setItem('_cpk', JSON.stringify({ pk, t: Date.now() }));
        return pk || '';
      })
      .catch(() => '');
  })();

  const _pendingQ = (() => {
    try {
      const fromUrl = new URLSearchParams(window.location.search).get('q') || '';
      if (/^\d+$/.test(fromUrl)) {
        sessionStorage.setItem('pending_q', fromUrl);
        return fromUrl;
      }
      const fromStore = sessionStorage.getItem('pending_q') || '';
      return /^\d+$/.test(fromStore) ? fromStore : '';
    } catch {
      return '';
    }
  })();

  const _returnPath = _pendingQ ? `/?q=${encodeURIComponent(_pendingQ)}` : '/';

  if (_pendingQ) {
    const slot = document.getElementById('pending-q-slot');
    if (slot) {
      const pill = document.createElement('div');
      pill.className = 'pending-pill';
      pill.textContent = `🔗 Problem #${_pendingQ} — sign in to open`;
      slot.appendChild(pill);
    }
  }

  let _clerkPromise = null;
  function loadClerk() {
    if (_clerkPromise) return _clerkPromise;
    _clerkPromise = _pkPromise.then((PK) => new Promise((resolve, reject) => {
      if (!PK || PK.startsWith('REPLACE')) {
        resolve(null);
        return;
      }
      if (window.Clerk) {
        resolve(window.Clerk);
        return;
      }
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@clerk/clerk-js@5/dist/clerk.browser.js';
      s.setAttribute('data-clerk-publishable-key', PK);
      s.crossOrigin = 'anonymous';
      s.onload = async () => {
        try {
          const clerk = window.Clerk;
          await clerk.load({ standardBrowser: true });
          // Auto-redirect already-signed-in users straight to the app from /welcome
          if (clerk.user && window.location.pathname === '/welcome') {
            window.location.replace(_returnPath);
            return;
          }
          resolve(clerk);
        } catch (err) {
          reject(err);
        }
      };
      s.onerror = () => reject(new Error('Failed to load Clerk'));
      document.head.appendChild(s);
    }));
    return _clerkPromise;
  }

  // Only auto-load Clerk on /welcome so SEO content pages stay ultra-light until a CTA click.
  if (window.location.pathname === '/welcome' || window.location.pathname === '/welcome.html') {
    loadClerk().catch(() => {});
  }

  async function _authRedirect(mode, btn) {
    const orig = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Loading…';
    }
    try {
      const clerk = await loadClerk();
      if (!clerk) {
        window.location.href = _returnPath;
        return;
      }
      if (clerk.user) {
        window.location.href = _returnPath;
        return;
      }
      const target = { fallbackRedirectUrl: window.location.origin + _returnPath };
      if (mode === 'signup') clerk.redirectToSignUp(target);
      else clerk.redirectToSignIn(target);
    } catch {
      if (btn) {
        btn.disabled = false;
        btn.textContent = orig;
      }
    }
  }

  window.handleSignIn = (e) => _authRedirect('signin', e?.currentTarget || document.getElementById('btn-signin'));
  window.handleSignUp = (e) => _authRedirect('signup', e?.currentTarget || document.getElementById('btn-signup'));
})();
