import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { ghostChannel } from "../src/lib/ghost-events.mjs";
import { escapeHtml, timingSafeEqualStr } from "../src/lib/http.mjs";
import {
  buildAiAccessEmail,
  buildComebackEmail,
  buildMarketingComebackTemplate,
  buildRoleChangeEmail,
  buildSubscriptionEmail,
} from "../src/lib/admin-emails.mjs";
import { computeSegmentDiff } from "../src/lib/resend-contacts.mjs";
import { AI_CONFIG, AIProvider } from "../src/lib/ai-config.mjs";
import { callAI } from "../src/lib/ai-service.mjs";
import { aiGate } from "../src/lib/ai-gate.mjs";

const makeEnv = (overrides = {}) => ({
  URL: "https://algotracker.xyz",
  ALLOWED_ORIGIN: "https://algotracker.xyz",
  ALLOW_ALL_USERS: "true",
  CLERK_PUBLISHABLE_KEY: "pk_test_123",
  MIN_CLIENT_VERSION: "0.0.0",
  ASSETS: {
    fetch: async (req) => new Response("asset:" + new URL(req.url).pathname, { status: 200 }),
  },
  ...overrides,
});

const makeCtx = () => {
  const pending = [];
  return {
    pending,
    waitUntil(p) {
      pending.push(p);
    },
  };
};

test("worker: clerk-config returns pk, allowAllUsers, CORS, and no-store headers", async () => {
  const res = await worker.fetch(
    new Request("https://algotracker.xyz/api/clerk-config"),
    makeEnv(),
    makeCtx()
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.pk, "pk_test_123");
  assert.equal(body.allowAllUsers, true);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://algotracker.xyz");
  assert.match(res.headers.get("Cache-Control") || "", /no-store/);
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
});

test("worker: OPTIONS preflight succeeds even when version gate is enabled", async () => {
  const res = await worker.fetch(
    new Request("https://algotracker.xyz/api/get-questions", { method: "OPTIONS" }),
    makeEnv({ MIN_CLIENT_VERSION: "9.9.9" }),
    makeCtx()
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://algotracker.xyz");
});

test("worker: version-gate blocks outdated clients with 426 and allows current + excluded paths", async () => {
  const env = makeEnv({ MIN_CLIENT_VERSION: "1.2.0" });

  const old = await worker.fetch(
    new Request("https://algotracker.xyz/api/get-questions", {
      headers: { "X-Client-Version": "1.1.9" },
    }),
    env,
    makeCtx()
  );
  assert.equal(old.status, 426);

  const missing = await worker.fetch(
    new Request("https://algotracker.xyz/api/get-questions"),
    env,
    makeCtx()
  );
  assert.equal(missing.status, 426);

  const excluded = await worker.fetch(
    new Request("https://algotracker.xyz/api/clerk-config"),
    env,
    makeCtx()
  );
  assert.equal(excluded.status, 200);

  const current = await worker.fetch(
    new Request("https://algotracker.xyz/api/get-questions", {
      headers: { "X-Client-Version": "1.2.0" },
    }),
    env,
    makeCtx()
  );
  // Passes version gate and fails auth (401)
  assert.equal(current.status, 401);
});

test("worker: unknown API route returns 404 JSON", async () => {
  const res = await worker.fetch(
    new Request("https://algotracker.xyz/api/does-not-exist"),
    makeEnv(),
    makeCtx()
  );
  assert.equal(res.status, 404);
});

test("worker: cp-proxy rejects non-cp-algorithms URLs with 403 and SAMEORIGIN", async () => {
  const res = await worker.fetch(
    new Request("https://algotracker.xyz/api/cp-proxy?url=https://evil.example/"),
    makeEnv(),
    makeCtx()
  );
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("X-Frame-Options"), "SAMEORIGIN");
});

test("worker: reminder endpoints are removed (404) and broadcast requires secret (401)", async () => {
  const env = makeEnv({ REMINDER_SECRET: "super-secret" });
  for (const path of ["morning-reminder", "night-reminder"]) {
    const r = await worker.fetch(
      new Request(`https://algotracker.xyz/api/${path}`),
      env,
      makeCtx()
    );
    assert.equal(r.status, 404, path);
  }
  const b1 = await worker.fetch(
    new Request("https://algotracker.xyz/api/broadcast"),
    env,
    makeCtx()
  );
  assert.equal(b1.status, 401);
  const b2 = await worker.fetch(
    new Request("https://algotracker.xyz/api/broadcast?secret=wrong"),
    env,
    makeCtx()
  );
  assert.equal(b2.status, 401);
});

test("worker: non-API paths fall through to ASSETS binding", async () => {
  const res = await worker.fetch(
    new Request("https://algotracker.xyz/welcome.html"),
    makeEnv(),
    makeCtx()
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "asset:/welcome.html");
});

test("helpers: escapeHtml, timingSafeEqualStr, ghostChannel", () => {
  assert.equal(escapeHtml('<script>"x"&\'y\'</script>'), "&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;");
  assert.equal(timingSafeEqualStr("abc", "abc"), true);
  assert.equal(timingSafeEqualStr("abc", "abd"), false);
  assert.equal(timingSafeEqualStr("", ""), false);
  assert.equal(ghostChannel(25, "C++"), "ghost-25-cpp");
  assert.equal(ghostChannel(25, "C#"), "ghost-25-cs");
});

test("admin emails: role, subscription, ai access, and comeback templates escape HTML and include deep links", () => {
  const siteUrl = "https://algotracker.xyz";

  const promo = buildRoleChangeEmail({
    name: '<img src=x onerror=alert(1)>',
    email: "alice@example.com",
    newRole: "ADMIN",
    promotedBy: "owner@example.com",
    siteUrl,
  });
  assert.match(promo.subject, /promoted to Admin/i);
  assert.ok(!promo.html.includes("<img src=x"), "name must be escaped");
  assert.ok(promo.html.includes("Admin Panel"));

  const demo = buildRoleChangeEmail({ name: "Alice", email: "alice@example.com", newRole: "USER", siteUrl });
  assert.match(demo.subject, /role has been updated/i);

  const pro = buildSubscriptionEmail({ name: "Bob", email: "bob@example.com", isSubscribed: true, dailyLimit: 4, siteUrl });
  assert.match(pro.subject, /Pro/i);
  assert.ok(pro.html.includes("10 AI Code Analyses"));

  const aiOff = buildAiAccessEmail({ name: "Bob", email: "bob@example.com", enabled: false, siteUrl });
  assert.match(aiOff.subject, /AI Access/i);

  const comeback = buildComebackEmail({
    user: { email: "bob@example.com", send_to: "bob@example.com", name: "Bob <b>" },
    problem: { lc_number: 42, name: "Trapping Rain Water", difficulty: "Hard", topic: "Stack", url: "https://leetcode.com/problems/trapping-rain-water/" },
    done: 25,
    total: 100,
    siteUrl,
    customNote: "Welcome back <script>x</script>",
    isTest: true,
  });
  assert.ok(comeback.subject.startsWith("[TEST] "));
  assert.ok(comeback.html.includes("https://algotracker.xyz/?q=42"));
  assert.ok(comeback.html.includes("25 / 100 solved"));
  assert.ok(!comeback.html.includes("<script>x</script>"));
  assert.ok(!/cloudflare|hyperdrive|workers/i.test(comeback.html), "must not leak infra details");
  assert.ok(!/cloudflare|hyperdrive|workers/i.test(comeback.text), "must not leak infra details");
  assert.ok(comeback.headers["List-Unsubscribe"].includes("unsubscribe?email="));
});

test("resend sync: computeSegmentDiff computes minimal adds/removes across all 3 segments", () => {
  const dbUsers = [
    { email: "new@example.com", name: "New User", is_subscribed: true, broadcast_unsubscribed: false, is_inactive_7d: true },
    { email: "Active@example.com", name: "Active Person", is_subscribed: false, broadcast_unsubscribed: false, is_inactive_7d: false },
    { email: "unsub@example.com", name: "Bye", is_subscribed: false, broadcast_unsubscribed: true, is_inactive_7d: true },
  ];
  const resendState = {
    contacts: [
      { email: "active@example.com", first_name: "Active", last_name: "Person", unsubscribed: false },
      { email: "unsub@example.com", first_name: "", last_name: "", unsubscribed: false },
    ],
    segments: {
      general: [{ email: "active@example.com" }, { email: "unsub@example.com" }],
      inactive_7d: [{ email: "active@example.com" }, { email: "unsub@example.com" }],
      pro: [{ email: "active@example.com" }],
    },
  };

  const diff = computeSegmentDiff(dbUsers, resendState);
  assert.deepEqual(diff.totals, { users: 3, general: 3, inactive_7d: 2, pro: 1, unsubscribed: 1 });
  assert.deepEqual(diff.toCreate, [{ email: "new@example.com", first_name: "New", last_name: "User", unsubscribed: false }]);
  assert.deepEqual(diff.toUpdate, [{ email: "unsub@example.com", patch: { unsubscribed: true, first_name: "Bye" } }]);
  assert.deepEqual(diff.segments.general, { toAdd: ["new@example.com"], toRemove: [] });
  assert.deepEqual(diff.segments.inactive_7d, { toAdd: ["new@example.com"], toRemove: ["active@example.com"] });
  assert.deepEqual(diff.segments.pro, { toAdd: ["new@example.com"], toRemove: ["active@example.com"] });
});

test("marketing template uses Resend merge tags and leaks no infra details", () => {
  const tpl = buildMarketingComebackTemplate({
    customNote: "Big update <script>bad</script>",
    siteUrl: "https://algotracker.xyz",
  });
  assert.ok(tpl.html.includes("{{{FIRST_NAME|there}}}"));
  assert.ok(tpl.html.includes("{{{RESEND_UNSUBSCRIBE_URL}}}"));
  assert.ok(tpl.text.includes("{{{RESEND_UNSUBSCRIBE_URL}}}"));
  assert.ok(!tpl.html.includes("<script>bad</script>"));
  assert.ok(!/cloudflare|hyperdrive|workers/i.test(tpl.html));
  assert.ok(!/cloudflare|hyperdrive|workers/i.test(tpl.text));
});

test("worker: sync-resend-contacts rejects GET (405) and unauthenticated POST (401)", async () => {
  const getRes = await worker.fetch(
    new Request("https://algotracker.xyz/api/sync-resend-contacts"),
    makeEnv(),
    makeCtx()
  );
  assert.equal(getRes.status, 405);

  const postRes = await worker.fetch(
    new Request("https://algotracker.xyz/api/sync-resend-contacts", { method: "POST" }),
    makeEnv(),
    makeCtx()
  );
  assert.equal(postRes.status, 401);
});

test("ai-config: uses GPT-6 luna & sol tiers with Gemini fallback", () => {
  assert.equal(AI_CONFIG.submit_feedback.model, "gpt-6-luna");
  assert.equal(AI_CONFIG.rank_similar_problems.model, "gpt-6-luna");
  assert.equal(AI_CONFIG.analyze_code_hint.model, "gpt-6-luna");
  assert.equal(AI_CONFIG.mock_interview.model, "gpt-6-luna");
  assert.equal(AI_CONFIG.ghost_chat.model, "gpt-6-luna");
  assert.equal(AI_CONFIG.generate_ghost_easy.model, "gpt-6-luna");
  assert.equal(AI_CONFIG.analyze_code_full.model, "gpt-6.2-sol");
  assert.equal(AI_CONFIG.generate_ghost_hard.model, "gpt-6.2-sol");

  for (const [k, cfg] of Object.entries(AI_CONFIG)) {
    assert.ok(Array.isArray(cfg.fallbackChain) && cfg.fallbackChain.length >= 2, k);
    assert.ok(cfg.fallbackChain.some((c) => c.provider === AIProvider.GEMINI), `${k} needs Gemini fallback`);
  }
});

test("callAI: falls back automatically when primary provider returns 401", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, model: body.model });
    if (calls.length === 1) {
      return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  try {
    const res = await callAI(
      { OPENAI_API_KEY: "bad", GEMINI_API_KEY: "good" },
      "analyze_code_full",
      [{ role: "user", content: "hi" }],
      { maxAttempts: 1, timeoutMs: 5000 }
    );
    assert.equal(res.status, 200);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("aiGate: enforces hard daily limit across repeated single-question reviews, returns remaining, and fails closed", async () => {
  let count = 0;
  let shouldThrow = false;
  const fakeSql = async (strings, ...vals) => {
    const q = strings.join("?").replace(/\s+/g, " ").trim();
    if (shouldThrow && q.startsWith("INSERT INTO ai_daily_usage")) {
      throw new Error("db down");
    }
    if (q.startsWith("SELECT ai_access")) {
      return [{ ai_access: true, ai_daily_limit: 4, is_subscribed: false, role: "USER" }];
    }
    if (q.startsWith("INSERT INTO ai_daily_usage")) {
      const limit = vals[2];
      if (count >= limit) return [];
      count++;
      return [{ count }];
    }
    return [{ count: 1 }];
  };

  for (let i = 1; i <= 4; i++) {
    const quota = {};
    const blocked = await aiGate({}, fakeSql, "free@example.com", {}, { fnName: "analyze_code", quotaOut: quota });
    assert.equal(blocked, null, `call ${i} should pass`);
    assert.deepEqual(quota, { unlimited: false, used: i, limit: 4, remaining: 4 - i });
  }

  // 5th attempt (even on the exact same question) MUST be strictly rejected with 429 and 0 remaining
  const quota5 = {};
  const blocked5 = await aiGate({}, fakeSql, "free@example.com", {}, { fnName: "analyze_code", quotaOut: quota5 });
  assert.equal(blocked5.status, 429);
  const body5 = await blocked5.json();
  assert.equal(body5.error, "daily_limit_reached");
  assert.deepEqual(body5.quota, { unlimited: false, used: 4, limit: 4, remaining: 0 });

  // DB error during quota check MUST fail closed (503), never bypass limit
  shouldThrow = true;
  const blockedErr = await aiGate({}, fakeSql, "free@example.com", {}, { fnName: "analyze_code" });
  assert.equal(blockedErr.status, 503);

  // Promoted ADMIN gets unlimited
  shouldThrow = false;
  const adminSql = async (strings) => {
    const q = strings.join("?").replace(/\s+/g, " ").trim();
    if (q.startsWith("SELECT ai_access")) {
      return [{ ai_access: true, ai_daily_limit: 4, is_subscribed: true, role: "ADMIN" }];
    }
    return [{ count: 1 }];
  };
  const adminQuota = {};
  const adminBlocked = await aiGate({}, adminSql, "mod@example.com", {}, { fnName: "analyze_code", quotaOut: adminQuota });
  assert.equal(adminBlocked, null);
  assert.equal(adminQuota.unlimited, true);
});
