import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { ghostChannel } from "../src/lib/ghost-events.mjs";
import { escapeHtml, timingSafeEqualStr } from "../src/lib/http.mjs";
import {
  buildAiAccessEmail,
  buildComebackEmail,
  buildRoleChangeEmail,
  buildSubscriptionEmail,
} from "../src/lib/admin-emails.mjs";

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
    new Request("https://algotracker.xyz/.netlify/functions/clerk-config"),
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
    new Request("https://algotracker.xyz/.netlify/functions/get-questions", { method: "OPTIONS" }),
    makeEnv({ MIN_CLIENT_VERSION: "9.9.9" }),
    makeCtx()
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://algotracker.xyz");
});

test("worker: version-gate blocks outdated clients with 426 and allows current + excluded paths", async () => {
  const env = makeEnv({ MIN_CLIENT_VERSION: "1.2.0" });

  const old = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/get-questions", {
      headers: { "X-Client-Version": "1.1.9" },
    }),
    env,
    makeCtx()
  );
  assert.equal(old.status, 426);

  const missing = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/get-questions"),
    env,
    makeCtx()
  );
  assert.equal(missing.status, 426);

  const excluded = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/clerk-config"),
    env,
    makeCtx()
  );
  assert.equal(excluded.status, 200);

  const current = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/get-questions", {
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
    new Request("https://algotracker.xyz/.netlify/functions/does-not-exist"),
    makeEnv(),
    makeCtx()
  );
  assert.equal(res.status, 404);
});

test("worker: cp-proxy rejects non-cp-algorithms URLs with 403 and SAMEORIGIN", async () => {
  const res = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/cp-proxy?url=https://evil.example/"),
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
      new Request(`https://algotracker.xyz/.netlify/functions/${path}`),
      env,
      makeCtx()
    );
    assert.equal(r.status, 404, path);
  }
  const b1 = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/broadcast"),
    env,
    makeCtx()
  );
  assert.equal(b1.status, 401);
  const b2 = await worker.fetch(
    new Request("https://algotracker.xyz/.netlify/functions/broadcast?secret=wrong"),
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
