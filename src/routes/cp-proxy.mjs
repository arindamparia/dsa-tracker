import { htmlResponse, textResponse } from "../lib/http.mjs";

const ALLOWED_ORIGIN = "https://cp-algorithms.com";
const CACHE_SECONDS = 3600;

const CP_PROXY_HEADERS = {
  "X-Frame-Options": "SAMEORIGIN",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy":
    "default-src 'self' https://cp-algorithms.com; script-src 'self' 'unsafe-inline' https://cp-algorithms.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://www.googletagmanager.com https://www.google-analytics.com; style-src 'self' 'unsafe-inline' https://cp-algorithms.com https://fonts.googleapis.com https://cdnjs.cloudflare.com; font-src 'self' https:; img-src 'self' data: https:; connect-src 'self' https://cp-algorithms.com https://www.google-analytics.com; frame-ancestors 'self';",
};

export async function handleCpProxy(request, url) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  const targetUrl = url.searchParams.get("url") || "";
  const themeParam = url.searchParams.get("theme") || "";

  if (!targetUrl.startsWith(ALLOWED_ORIGIN + "/")) {
    return textResponse("Forbidden: only cp-algorithms.com URLs are allowed.", 403, CP_PROXY_HEADERS);
  }

  try {
    const upstream = await fetch(targetUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; AlgoTracker/1.0)",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
      cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true },
    });

    let html = await upstream.text();

    if (themeParam === "dark") {
      html = html.replace('data-md-color-scheme="cpalgo"', 'data-md-color-scheme="slate"');
    }

    html = html
      .replace(/(href|src|action)="\/(?!\/)/g, `$1="${ALLOWED_ORIGIN}/`)
      .replace(/url\(\/(?!\/)/g, `url(${ALLOWED_ORIGIN}/`)
      .replace(/(href|src)='\/(?!\/)/g, `$1='${ALLOWED_ORIGIN}/`);

    html = html.replace(
      /<script\b[^>]*\bsrc="[^"]*assets\/javascripts\/(?:bundle|main)[^"]*"[^>]*>\s*<\/script>/gi,
      ""
    );

    const safeTargetJs = JSON.stringify(targetUrl);
    const safeTargetAttr = targetUrl.replace(/"/g, "&quot;");
    html = html.replace(
      "<head>",
      `<head>\n  <base href="${safeTargetAttr}">\n  <script>window.__TARGET_URL__=${safeTargetJs};window.document$={subscribe:()=>({unsubscribe:()=>{}})};window.location$={subscribe:()=>({unsubscribe:()=>{}})};</script>`
    );
    html = html.replace(
      "</head>",
      `<style>
        .md-search, [data-md-component="announce"] { display: none !important; }
        .md-sidebar--secondary { display: none !important; }
        .md-header { display: none !important; }
        .md-main { padding-top: 24px !important; }
        @media screen and (min-width: 1220px) {
          label.md-header__button.md-icon[for="__drawer"] { display: none !important; }
        }
        @media screen and (max-width: 1219px) {
          .mkdocs-toggle-sidebar-button { display: none !important; }
        }
        #__drawer:checked ~ .md-container label.md-header__button.md-icon[for="__drawer"] {
          opacity: 0 !important;
          pointer-events: none !important;
        }
        ::-webkit-scrollbar { display: none !important; }
        * { -ms-overflow-style: none !important; scrollbar-width: none !important; }
        html, body { -webkit-overflow-scrolling: touch; scroll-behavior: smooth; overscroll-behavior-y: contain; }
      </style>
      <script>
        function restructureUI() {
          try {
            var container = document.querySelector('.md-container');
            if (!container) return;
            var styleBtn = function(btn) {
              if (!btn || btn.dataset.moved) return;
              btn.dataset.moved = 'true';
              container.appendChild(btn);
              btn.style.position = 'absolute';
              btn.style.top = '16px';
              btn.style.left = '16px';
              btn.style.zIndex = '99';
              btn.style.cursor = 'pointer';
              btn.style.color = 'var(--md-default-fg-color)';
            };
            styleBtn(document.querySelector('label.md-header__button.md-icon[for="__drawer"]'));
            styleBtn(document.querySelector('.mkdocs-toggle-sidebar-button'));
          } catch(e) {}
        }
        function syncTheme() {
          try {
            if (window.parent && window.parent !== window && window.parent.document) {
              var root = window.parent.document.documentElement;
              var updateTheme = function() {
                var isLight = root.getAttribute('data-theme') === 'light';
                document.body.setAttribute('data-md-color-scheme', isLight ? 'cpalgo' : 'slate');
              };
              updateTheme();
              if (!window.__themeObserver) {
                window.__themeObserver = new MutationObserver(updateTheme);
                window.__themeObserver.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
              }
            }
          } catch(e) {}
        }
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', function() { syncTheme(); restructureUI(); });
        } else {
          syncTheme();
          restructureUI();
        }
        document.addEventListener('click', function(e) {
          var a = e.target.closest('a');
          if (!a || !a.href) return;
          try {
            var url = new URL(a.href);
            if (url.hostname === 'cp-algorithms.com' || url.hostname.endsWith('.cp-algorithms.com')) {
              var baseUrl = window.__TARGET_URL__ || window.location.href;
              if (url.href.split('#')[0] === baseUrl.split('#')[0]) {
                e.preventDefault();
                if (url.hash) {
                  var targetId = url.hash.substring(1);
                  var el = document.getElementById(targetId) || document.getElementsByName(targetId)[0];
                  if (el) el.scrollIntoView();
                }
                return;
              }
              e.preventDefault();
              if (window.parent !== window) {
                if (window.parent.cpaNavigate && window.parent.document.getElementById('cpa-viewer') && window.parent.document.getElementById('cpa-viewer').classList.contains('open')) {
                  window.parent.cpaNavigate(url.href);
                } else if (window.parent.lmNavigate && window.parent.document.getElementById('lm-viewer-overlay') && window.parent.document.getElementById('lm-viewer-overlay').classList.contains('open')) {
                  window.parent.lmNavigate(url.href);
                } else {
                  window.location.replace(
                    window.location.origin + '/.netlify/functions/cp-proxy?url=' + encodeURIComponent(url.href)
                  );
                }
              } else {
                window.location.replace(
                  window.location.origin + '/.netlify/functions/cp-proxy?url=' + encodeURIComponent(url.href)
                );
              }
            } else if (url.protocol === 'https:' || url.protocol === 'http:') {
              e.preventDefault();
              window.open(a.href, '_blank', 'noopener,noreferrer');
            }
          } catch(_) {}
        }, true);
      </script></head>`
    );

    return htmlResponse(html, upstream.status, {
      ...CP_PROXY_HEADERS,
      "Cache-Control": `public, max-age=${CACHE_SECONDS}, s-maxage=${CACHE_SECONDS}`,
    });
  } catch {
    const escaped = targetUrl.replace(/"/g, "&quot;");
    return htmlResponse(
      `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:32px;text-align:center">
        <p style="color:#888">Could not load article preview.</p>
        <a href="${escaped}" target="_blank" rel="noopener"
           style="display:inline-block;margin-top:12px;padding:10px 20px;background:#4f8ef7;color:#fff;border-radius:8px;text-decoration:none">
          Open on cp-algorithms.com ↗
        </a>
      </body></html>`,
      200,
      CP_PROXY_HEADERS
    );
  }
}
